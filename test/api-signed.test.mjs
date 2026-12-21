/**
 * HTTP API tests for requester-signed receipts (`test/api-signed.test.mjs`)
 * Covers `POST /v1/request-typed-data`, the signed path of `POST /v1/verify`, and `GET /v1/stats`.
 *
 * No network and no real models: the server's chain clients are replaced by thin adapters over an
 * in-memory EVM (`@ethereumjs/vm`) running the compiled `VerificationRegistryV2`, so a signed
 * request really goes HTTP -> offchain signature check -> contract signature check -> stored receipt.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createVM, runTx } from "@ethereumjs/vm";
import { createBlock } from "@ethereumjs/block";
import { createCustomCommon, Mainnet, Hardfork } from "@ethereumjs/common";
import { createLegacyTx } from "@ethereumjs/tx";
import { createAddressFromPrivateKey, createAddressFromString, hexToBytes, bytesToHex, Account } from "@ethereumjs/util";
import {
  encodeDeployData,
  encodeFunctionData,
  decodeFunctionResult,
  decodeErrorResult,
  getAddress,
  hashTypedData,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celoSepolia } from "viem/chains";
import { createApp, CELO_ATTRIBUTION_SUFFIX } from "../src/server.mjs";
import { evaluateClaimMultiModel } from "../src/verifier-engine.mjs";

const loadArtifact = (name) =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), "artifacts", `${name}.json`), "utf8"));
const v2 = loadArtifact("VerificationRegistryV2");
const mockRegistry = loadArtifact("MockIdentityRegistry");

// Deterministic test keys (ONLY for the in-memory EVM)
const key = (digit) => `0x${String(digit).repeat(64)}`;
const OWNER = key(1);
const ATTESTER = key(2);
const alice = privateKeyToAccount(key(5)); // owns ERC-8004 agent 77 in the mock registry
const bob = privateKeyToAccount(key(6));

const ENV_KEYS = [
  "AGENT_PRIVATE_KEY",
  "SEPOLIA_VERIFICATION_REGISTRY_V2",
  "SEPOLIA_ERC8004_AGENT_ID",
  "VERIFY_RATE_PER_MIN",
  "VERIFY_DAILY_CAP",
];
const savedEnv = {};

let server;
let baseUrl;
let chain; // in-memory EVM helpers
let modelCalls = 0;
let modelGate = null;

async function startChain() {
  const common = createCustomCommon({ chainId: celoSepolia.id }, Mainnet, { hardfork: Hardfork.Cancun });
  const vm = await createVM({ common });
  const block = createBlock(
    {
      header: {
        timestamp: BigInt(Math.floor(Date.now() / 1000)),
        gasLimit: 30_000_000n,
        baseFeePerGas: 7n,
        number: 1n,
      },
    },
    { common, skipConsensusFormatValidation: true }
  );
  for (const priv of [OWNER, ATTESTER]) {
    await vm.stateManager.putAccount(createAddressFromPrivateKey(hexToBytes(priv)), new Account(0n, 10n ** 20n));
  }
  const receipts = new Map();

  async function send(priv, { to, data }) {
    const privBytes = hexToBytes(priv);
    const acct = await vm.stateManager.getAccount(createAddressFromPrivateKey(privBytes));
    const tx = createLegacyTx(
      {
        nonce: acct.nonce,
        ...(to ? { to } : {}),
        gasLimit: 3_000_000n,
        gasPrice: 1_000_000_000n,
        data: hexToBytes(data),
      },
      { common }
    ).sign(privBytes);
    const res = await runTx(vm, { tx, block, skipBalance: true, skipBlockGasLimitValidation: true });
    if (res.execResult.exceptionError) {
      throw new Error(`transaction reverted: ${revertName(res.execResult.returnValue)}`);
    }
    const hash = bytesToHex(tx.hash());
    receipts.set(hash, {
      status: "success",
      blockNumber: 1n,
      transactionHash: hash,
      logs: (res.receipt.logs || []).map(([address, topics, data], logIndex) => ({
        address: bytesToHex(address),
        topics: topics.map((t) => bytesToHex(t)),
        data: bytesToHex(data),
        blockNumber: 1n,
        transactionHash: hash,
        logIndex,
      })),
    });
    return { hash, createdAddress: res.createdAddress?.toString() };
  }

  function revertName(returnValue) {
    try {
      return decodeErrorResult({ abi: v2.abi, data: bytesToHex(returnValue) }).errorName;
    } catch {
      return "unknown";
    }
  }

  // eth_call semantics: run, then throw the state changes away.
  async function call({ address, abi, functionName, args = [], from = zeroAddress }) {
    await vm.evm.journal.checkpoint();
    let res;
    try {
      res = await vm.evm.runCall({
        to: createAddressFromString(address),
        caller: createAddressFromString(from),
        origin: createAddressFromString(from),
        data: hexToBytes(encodeFunctionData({ abi, functionName, args })),
        gasLimit: 5_000_000n,
        block,
        skipBalance: true,
      });
    } finally {
      await vm.evm.journal.revert();
    }
    if (res.execResult.exceptionError) {
      throw new Error(`execution reverted: ${revertName(res.execResult.returnValue)}`);
    }
    return decodeFunctionResult({ abi, functionName, data: bytesToHex(res.execResult.returnValue) });
  }

  const deploy = async (artifact, args = []) =>
    (await send(OWNER, { data: encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args }) }))
      .createdAddress;

  const identity = await deploy(mockRegistry);
  await send(OWNER, {
    to: identity,
    data: encodeFunctionData({
      abi: mockRegistry.abi,
      functionName: "setAgent",
      args: [77n, alice.address, alice.address],
    }),
  });
  const registry = await deploy(v2, [
    privateKeyToAccount(OWNER).address,
    privateKeyToAccount(ATTESTER).address,
    8004n,
    identity,
  ]);

  // The slice of viem's public/wallet client that src/server.mjs uses.
  const publicClient = {
    readContract: (p) => call(p),
    simulateContract: async (p) => ({ result: await call({ ...p, from: p.account.address }) }),
    getCode: async ({ address }) => bytesToHex(await vm.stateManager.getCode(createAddressFromString(address))),
    verifyTypedData: async () => false,
    waitForTransactionReceipt: async ({ hash }) => receipts.get(hash),
  };
  const sent = [];
  const walletClient = {
    sendTransaction: async ({ to, data, gas }) => {
      sent.push({ to, data, gas });
      return (await send(ATTESTER, { to, data })).hash;
    },
  };
  const read = (functionName, args) => call({ address: registry, abi: v2.abi, functionName, args });
  return { registry, publicClient, walletClient, read, sent };
}

const post = (route, body) =>
  fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));

const future = (seconds = 600) => Math.floor(Date.now() / 1000) + seconds;

/** What an outside caller does: fetch the typed data, sign it, POST /v1/verify. */
async function signedVerify(account, { claim, context, requesterAgentId, nonce, deadline, mutate } = {}) {
  const td = await post("/v1/request-typed-data", {
    network: "sepolia",
    claim,
    context,
    requester: account.address,
    requesterAgentId,
    nonce,
    deadline,
  });
  assert.equal(td.status, 200, JSON.stringify(td.body));
  const { domain, types, primaryType, message } = td.body.typedData;
  const signature = await account.signTypedData({
    domain,
    types: { VerificationRequest: types.VerificationRequest },
    primaryType,
    message,
  });
  const body = { network: "sepolia", claim, context, ...td.body.verifyRequestFields, signature };
  return post("/v1/verify", mutate ? mutate(body) : body);
}

describe("Requester-signed receipts over HTTP (VerificationRegistryV2)", () => {
  before(async () => {
    chain = await startChain();
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    process.env.AGENT_PRIVATE_KEY = ATTESTER;
    process.env.SEPOLIA_VERIFICATION_REGISTRY_V2 = chain.registry;
    process.env.SEPOLIA_ERC8004_AGENT_ID = "8004";
    process.env.VERIFY_RATE_PER_MIN = "1000";
    process.env.VERIFY_DAILY_CAP = "1000";

    const app = createApp({
      createPublicClient: () => chain.publicClient,
      createWalletClient: () => chain.walletClient,
      evaluateClaim: async (params) => {
        modelCalls++;
        if (modelGate) await modelGate;
        return evaluateClaimMultiModel({
          ...params,
          precomputedEvaluations: [
            { model: "model-a", stance: "SUPPORT", confidenceBps: 9000 },
            { model: "model-b", stance: "SUPPORT", confidenceBps: 9000 },
            { model: "model-c", stance: "SUPPORT", confidenceBps: 8000 },
          ],
        });
      },
    });
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it("POST /v1/request-typed-data returns the exact EIP-712 payload the contract checks", async () => {
    const deadline = future();
    const { status, body } = await post("/v1/request-typed-data", {
      network: "sepolia",
      claim: "Celo Mainnet chain ID is 42220",
      requester: alice.address,
      requesterAgentId: 77,
      nonce: "5",
      deadline,
    });
    assert.equal(status, 200);
    assert.deepEqual(body.typedData.domain, {
      name: "Alle-AI Verify",
      version: "2",
      chainId: celoSepolia.id,
      verifyingContract: getAddress(chain.registry),
    });
    assert.equal(body.registryAddress, getAddress(chain.registry));
    assert.equal(body.typedData.primaryType, "VerificationRequest");
    assert.deepEqual(body.typedData.types.VerificationRequest, [
      { name: "claimHash", type: "bytes32" },
      { name: "requester", type: "address" },
      { name: "requesterAgentId", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ]);
    assert.deepEqual(body.typedData.message, {
      claimHash: body.claimHash,
      requester: alice.address,
      requesterAgentId: "77",
      nonce: "5",
      deadline: String(deadline),
    });

    // Same claimHash as POST /v1/hash, and same digest as the contract computes onchain.
    const hashed = await post("/v1/hash", { claim: "Celo Mainnet chain ID is 42220" });
    assert.equal(body.claimHash, hashed.body.claimHash);
    const request = {
      claimHash: body.claimHash,
      requester: alice.address,
      requesterAgentId: 77n,
      nonce: 5n,
      deadline: BigInt(deadline),
    };
    const { domain, types } = body.typedData;
    assert.equal(
      await chain.read("hashVerificationRequest", [request]),
      hashTypedData({
        domain,
        types: { VerificationRequest: types.VerificationRequest },
        primaryType: "VerificationRequest",
        message: request,
      })
    );
  });

  it("POST /v1/request-typed-data fills in a random nonce and a deadline, and validates its input", async () => {
    const a = await post("/v1/request-typed-data", { network: "sepolia", claim: "x", requester: alice.address });
    const b = await post("/v1/request-typed-data", { network: "sepolia", claim: "x", requester: alice.address });
    assert.equal(a.status, 200);
    assert.notEqual(a.body.typedData.message.nonce, b.body.typedData.message.nonce);
    assert.equal(a.body.typedData.message.requesterAgentId, "0");
    assert.ok(Number(a.body.typedData.message.deadline) > future(60));

    for (const bad of [
      { claim: "x" },
      { claim: "x", requester: "0x1234" },
      { claim: "x", requester: zeroAddress },
      { claim: "x", requester: alice.address, nonce: "-1" },
      { claim: "x", requester: alice.address, requesterAgentId: "abc" },
      { requester: alice.address },
    ]) {
      const res = await post("/v1/request-typed-data", { network: "sepolia", ...bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
  });

  it("anchors a signed request through V2 and records who asked", async () => {
    const callsBefore = modelCalls;
    const { status, body } = await signedVerify(alice, {
      claim: "Celo Mainnet chain ID is 42220",
      context: { source: "test" },
      requesterAgentId: 77,
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(modelCalls, callsBefore + 1);
    assert.equal(body.verdict, "AGREE");
    assert.equal(body.onchain.anchored, true);
    assert.equal(body.onchain.registryVersion, 2);
    assert.equal(body.onchain.registryAddress.toLowerCase(), chain.registry);
    assert.equal(body.onchain.requesterSigned, true);
    assert.equal(body.onchain.requester, alice.address);
    assert.equal(body.onchain.requesterAgentId, "77");
    assert.equal(body.onchain.attesterAgentId, 8004);

    // The receipt in the contract names the requester, and the tx carries the attribution tag.
    const receipt = await chain.read("getVerification", [BigInt(body.onchain.attestationId)]);
    assert.equal(receipt.requester, alice.address);
    assert.equal(receipt.requesterAgentId, 77n);
    assert.equal(receipt.claimHash, body.claimHash);
    assert.equal(receipt.resultHash, body.resultHash);
    assert.ok(chain.sent.at(-1).data.endsWith(CELO_ATTRIBUTION_SUFFIX.slice(2)));
    // The attester pays, so the transaction carries a fixed gas ceiling.
    assert.equal(chain.sent.at(-1).gas, 1_000_000n);
  });

  it("rejects a second request with the same nonce while the first is in flight, before any model call", async () => {
    let release;
    modelGate = new Promise((resolve) => (release = resolve));
    const callsBefore = modelCalls;
    const opts = { claim: "in-flight nonce", context: {}, nonce: "424242", deadline: future() };
    try {
      const first = signedVerify(alice, opts);
      while (modelCalls === callsBefore) await new Promise((r) => setTimeout(r, 10));
      const second = await signedVerify(alice, opts);
      assert.equal(second.status, 409, JSON.stringify(second.body));
      assert.equal(second.body.code, "NONCE_IN_FLIGHT");
      assert.equal(modelCalls, callsBefore + 1);
      release();
      const done = await first;
      assert.equal(done.status, 200, JSON.stringify(done.body));
      // Once it is onchain, the same nonce is refused as used.
      const third = await signedVerify(alice, opts);
      assert.equal(third.status, 400);
    } finally {
      release();
      modelGate = null;
    }
  });

  it("rejects a bad signature with 400 before any model call, and writes nothing", async () => {
    const callsBefore = modelCalls;
    const totalBefore = await chain.read("totalVerifications");

    // Signed by BOB but naming ALICE as the requester.
    const forged = await signedVerify(bob, {
      claim: "forged",
      mutate: (b) => ({ ...b, requester: alice.address }),
    });
    assert.equal(forged.status, 400);
    assert.equal(forged.body.code, "INVALID_SIGNED_REQUEST");
    assert.match(forged.body.error, /not a valid signature/);

    // Signed for one claim, submitted with another.
    const swapped = await signedVerify(alice, { claim: "claim A", mutate: (b) => ({ ...b, claim: "claim B" }) });
    assert.equal(swapped.status, 400);
    // Any signed field changed after signing.
    const bumped = await signedVerify(alice, { claim: "claim A", mutate: (b) => ({ ...b, requesterAgentId: "77" }) });
    assert.equal(bumped.status, 400);
    // Garbage and missing fields.
    for (const mutate of [
      (b) => ({ ...b, signature: "0x1234" }),
      (b) => ({ ...b, signature: "not-hex" }),
      (b) => ({ ...b, nonce: undefined }),
      (b) => ({ ...b, requester: undefined }),
      (b) => ({ ...b, deadline: "soon" }),
    ]) {
      const res = await signedVerify(alice, { claim: "claim A", mutate });
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(res.body.code, "INVALID_SIGNED_REQUEST");
    }

    assert.equal(modelCalls, callsBefore);
    assert.equal(await chain.read("totalVerifications"), totalBefore);
  });

  it("rejects a replayed nonce, an expired deadline and an agent ID the requester does not control", async () => {
    const first = await signedVerify(alice, { claim: "replay me", nonce: "1001" });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const callsBefore = modelCalls;

    const replay = await signedVerify(alice, { claim: "replay me", nonce: "1001" });
    assert.equal(replay.status, 400);
    assert.match(replay.body.error, /nonce/);

    const expired = await signedVerify(alice, { claim: "late", deadline: future(-10) });
    assert.equal(expired.status, 400);
    assert.match(expired.body.error, /deadline/);
    const tooSoon = await signedVerify(alice, { claim: "late", deadline: future(5) });
    assert.equal(tooSoon.status, 400);

    const notHisAgent = await signedVerify(bob, { claim: "bob as 77", requesterAgentId: 77 });
    assert.equal(notHisAgent.status, 400);
    assert.match(notHisAgent.body.error, /ERC-8004 agent 77/);

    const unsignedOff = await signedVerify(alice, {
      claim: "no anchor",
      mutate: (b) => ({ ...b, anchorOnchain: false }),
    });
    assert.equal(unsignedOff.status, 400);

    const asAttester = await signedVerify(privateKeyToAccount(ATTESTER), { claim: "self" });
    assert.equal(asAttester.status, 400);
    assert.match(asAttester.body.error, /attester wallet/);

    assert.equal(modelCalls, callsBefore);
  });

  it("GET /v1/stats reports requester-signed counters straight from the contract", async () => {
    const before = await fetch(`${baseUrl}/v1/stats?network=sepolia`).then((r) => r.json());
    const res = await signedVerify(bob, { claim: "bob asks" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const stats = await fetch(`${baseUrl}/v1/stats?network=sepolia`).then((r) => r.json());

    assert.equal(stats.registryAddress.toLowerCase(), chain.registry);
    assert.equal(stats.chainId, celoSepolia.id);
    assert.equal(stats.totalVerifications, before.totalVerifications + 1);
    assert.equal(stats.requesterSignedVerifications, before.requesterSignedVerifications + 1);
    assert.equal(stats.unsignedVerifications, 0);
    assert.equal(stats.distinctRequesters, 2);
    assert.equal(stats.distinctRequesterAgentIds, 1);
    assert.deepEqual(stats.requesters.map((r) => r.address), [alice.address, bob.address]);
    assert.equal(stats.requesters[1].receipts, 1);
    assert.deepEqual(stats.requesterAgentIds, [{ agentId: "77", receipts: 1 }]);
    assert.equal(stats.attester, privateKeyToAccount(ATTESTER).address);

    const paged = await fetch(`${baseUrl}/v1/stats?network=sepolia&offset=1&limit=1`).then((r) => r.json());
    assert.deepEqual(paged.requesters.map((r) => r.address), [bob.address]);
  });

  it("leaves requests without a signature on the V1 flow", async () => {
    const totalBefore = await chain.read("totalVerifications");
    const { status, body } = await post("/v1/verify", {
      network: "sepolia",
      claim: "plain request",
      anchorOnchain: false,
    });
    assert.equal(status, 200);
    assert.deepEqual(body.onchain, { anchored: false, reason: "anchorOnchain=false requested" });
    assert.equal(await chain.read("totalVerifications"), totalBefore);
  });

  it("refuses a signed request, and reports V2 as off, when V2 is not configured", async () => {
    const saved = process.env.SEPOLIA_VERIFICATION_REGISTRY_V2;
    delete process.env.SEPOLIA_VERIFICATION_REGISTRY_V2;
    try {
      const typed = await post("/v1/request-typed-data", { network: "sepolia", claim: "x", requester: alice.address });
      assert.equal(typed.status, 503);
      assert.equal(typed.body.code, "V2_NOT_CONFIGURED");

      // A signed request fails closed: it never comes back as an unsigned V1 receipt.
      const callsBefore = modelCalls;
      const withSig = await post("/v1/verify", {
        network: "sepolia",
        claim: "plain request",
        anchorOnchain: false,
        requester: alice.address,
        nonce: "1",
        deadline: future(),
        signature: "0x1234",
      });
      assert.equal(withSig.status, 503);
      assert.equal(withSig.body.code, "V2_NOT_CONFIGURED");
      assert.equal(modelCalls, callsBefore);
      const without = await post("/v1/verify", { network: "sepolia", claim: "plain request", anchorOnchain: false });
      assert.equal(without.status, 200);

      const stats = await fetch(`${baseUrl}/v1/stats?network=sepolia`).then((r) => r.json());
      assert.equal(stats.registryAddress, null);
      assert.match(stats.reason, /not configured/);
    } finally {
      process.env.SEPOLIA_VERIFICATION_REGISTRY_V2 = saved;
    }
  });
});
