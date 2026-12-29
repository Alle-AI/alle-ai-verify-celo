/**
 * Unit Tests for `VerificationRegistryV2.sol` (requester-signed receipts)
 * Executes compiled Solidity bytecode inside an in-memory EVM (`@ethereumjs/vm`)
 * using `viem` ABI encoding/decoding and EIP-712 signing.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createVM, runTx } from "@ethereumjs/vm";
import { createBlock } from "@ethereumjs/block";
import { createLegacyTx } from "@ethereumjs/tx";
import { createAddressFromPrivateKey, hexToBytes, bytesToHex, Account } from "@ethereumjs/util";
import {
  encodeDeployData,
  encodeFunctionData,
  decodeFunctionResult,
  decodeErrorResult,
  decodeEventLog,
  hashTypedData,
  keccak256,
  toBytes,
  toHex,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { VERIFICATION_REQUEST_TYPES, EIP712_DOMAIN_NAME, EIP712_DOMAIN_VERSION } from "../src/verifier-engine.mjs";

function loadArtifact(name) {
  return JSON.parse(fs.readFileSync(path.join(process.cwd(), "artifacts", `${name}.json`), "utf8"));
}
const v2 = loadArtifact("VerificationRegistryV2");
const v1 = loadArtifact("VerificationRegistry");
const mockRegistry = loadArtifact("MockIdentityRegistry");
const hostileRegistry = loadArtifact("HostileIdentityRegistry");
const mockWallet = loadArtifact("MockERC1271Wallet");
const escrowArtifact = loadArtifact("ReceiptGatedEscrow");
const abi = v2.abi;

// Deterministic test keys (ONLY for local in-memory EVM testing)
const key = (digit) => `0x${String(digit).repeat(64)}`;
const OWNER = key(1);
const ATTESTER = key(2);
const ALICE = key(5); // outside requester who owns agent 77
const BOB = key(6); // outside requester, agent wallet of agent 88 (owned by CAROL)
const CAROL = key(7);
const STRANGER = key(4);

const addrOf = (priv) => privateKeyToAccount(priv).address;
const NOW = 1_800_000_000n;
const FAR = NOW + 3600n;
const RESULT = keccak256(toBytes("result bundle"));
const claim = (text) => keccak256(toBytes(text));
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

async function setup() {
  const vm = await createVM();
  const block = createBlock(
    { header: { timestamp: NOW, gasLimit: 30_000_000n, baseFeePerGas: 7n, number: 1n } },
    { common: vm.common, skipConsensusFormatValidation: true }
  );
  for (const priv of [OWNER, ATTESTER, ALICE, BOB, CAROL, STRANGER]) {
    await vm.stateManager.putAccount(
      createAddressFromPrivateKey(hexToBytes(priv)),
      new Account(0n, 10n ** 20n)
    );
  }

  async function send(priv, { to, data, gasLimit = 3_000_000n, value = 0n, at }) {
    const privBytes = hexToBytes(priv);
    const acct = await vm.stateManager.getAccount(createAddressFromPrivateKey(privBytes));
    const tx = createLegacyTx({
      nonce: acct.nonce,
      ...(to ? { to } : {}),
      gasLimit,
      gasPrice: 1_000_000_000n,
      value,
      data: hexToBytes(data),
    }).sign(privBytes);
    // `at` runs the transaction in a block with that timestamp.
    const txBlock = at
      ? createBlock(
          { header: { timestamp: at, gasLimit: 30_000_000n, baseFeePerGas: 7n, number: 2n } },
          { common: vm.common, skipConsensusFormatValidation: true }
        )
      : block;
    return runTx(vm, { tx, block: txBlock, skipBalance: true, skipBlockGasLimitValidation: true });
  }

  async function deploy(artifact, args = [], { expectRevert = false } = {}) {
    const res = await send(OWNER, {
      data: encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args }),
    });
    if (expectRevert) return res;
    assert.equal(res.execResult.exceptionError, undefined, `${artifact.contractName} deployment failed`);
    return res.createdAddress.toString();
  }

  function contract(address, contractAbi) {
    async function write(priv, functionName, args = [], opts = {}) {
      const res = await send(priv, {
        to: address,
        data: encodeFunctionData({ abi: contractAbi, functionName, args }),
        ...opts,
      });
      if (res.execResult.exceptionError) {
        const revertHex = bytesToHex(res.execResult.returnValue);
        let decoded;
        try {
          decoded = decodeErrorResult({ abi: contractAbi, data: revertHex });
        } catch {
          decoded = { errorName: "RawRevert", args: [revertHex] };
        }
        const err = new Error(`Reverted with ${decoded.errorName}`);
        err.errorName = decoded.errorName;
        err.args = decoded.args;
        err.gasUsed = res.totalGasSpent;
        throw err;
      }
      const returnValue =
        res.execResult.returnValue.length > 0
          ? decodeFunctionResult({
              abi: contractAbi,
              functionName,
              data: bytesToHex(res.execResult.returnValue),
            })
          : undefined;
      const events = (res.receipt.logs || []).map(([, topics, dataBytes]) =>
        decodeEventLog({
          abi: contractAbi,
          data: bytesToHex(dataBytes),
          topics: topics.map((t) => bytesToHex(t)),
        })
      );
      return { returnValue, events, gasUsed: res.totalGasSpent };
    }

    async function read(functionName, args = []) {
      const res = await vm.evm.runCall({
        data: hexToBytes(encodeFunctionData({ abi: contractAbi, functionName, args })),
        gasLimit: 5_000_000n,
        block,
        ...callTarget(address),
      });
      assert.equal(res.execResult.exceptionError, undefined, `read ${functionName} reverted`);
      return decodeFunctionResult({
        abi: contractAbi,
        functionName,
        data: bytesToHex(res.execResult.returnValue),
      });
    }
    return { address, write, read };
  }

  const strangerAddr = createAddressFromPrivateKey(hexToBytes(STRANGER));
  const AddressClass = strangerAddr.constructor;
  function callTarget(address) {
    return {
      to: new AddressClass(hexToBytes(address)),
      caller: strangerAddr,
      origin: strangerAddr,
    };
  }

  const identityAddress = await deploy(mockRegistry);
  const identity = contract(identityAddress, mockRegistry.abi);
  // Agent 77: owned by ALICE. Agent 88: owned by CAROL, agent wallet BOB.
  await identity.write(OWNER, "setAgent", [77n, addrOf(ALICE), addrOf(ALICE)]);
  await identity.write(OWNER, "setAgent", [88n, addrOf(CAROL), addrOf(BOB)]);

  async function deployRegistry(identityRegistryAddress = identityAddress) {
    const address = await deploy(v2, [addrOf(OWNER), addrOf(ATTESTER), 8004n, identityRegistryAddress]);
    return contract(address, abi);
  }
  const registry = await deployRegistry();
  const chainId = Number(vm.common.chainId());

  function typedData(reg, message) {
    return {
      domain: {
        name: EIP712_DOMAIN_NAME,
        version: EIP712_DOMAIN_VERSION,
        chainId,
        verifyingContract: reg.address,
      },
      types: VERIFICATION_REQUEST_TYPES,
      primaryType: "VerificationRequest",
      message,
    };
  }

  /** Build a request and sign it with `signerPriv` (defaults to the requester's own key). */
  async function signedRequest(requesterPriv, fields = {}, { reg = registry, signerPriv, requester } = {}) {
    const request = {
      claimHash: claim("the sky is blue"),
      requester: requester ?? addrOf(requesterPriv),
      requesterAgentId: 0n,
      nonce: 1n,
      deadline: FAR,
      ...fields,
    };
    const signature = await privateKeyToAccount(signerPriv ?? requesterPriv).signTypedData(
      typedData(reg, request)
    );
    return { request, signature };
  }

  const record = (reg, { request, signature }, priv = ATTESTER, overrides = {}) =>
    reg.write(priv, "recordRequestedVerification", [
      request,
      signature,
      overrides.resultHash ?? RESULT,
      overrides.verdict ?? 0,
      overrides.agreementBps ?? 9500,
      3,
      0n,
    ]);

  return { vm, registry, identity, deploy, deployRegistry, contract, typedData, signedRequest, record, chainId };
}

async function expectRevert(promise, errorName) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.errorName, errorName, err.message);
    return true;
  });
}

describe("VerificationRegistryV2.sol requester-signed receipts", () => {
  it("initializes roles, identity registry, and an EIP-712 domain bound to chain and contract", async () => {
    const { registry, identity, chainId, typedData, signedRequest } = await setup();
    assert.equal(await registry.read("owner"), addrOf(OWNER));
    assert.equal(await registry.read("attester"), addrOf(ATTESTER));
    assert.equal(await registry.read("defaultAttesterAgentId"), 8004n);
    assert.equal((await registry.read("identityRegistry")).toLowerCase(), identity.address);

    const [, name, version, domainChainId, verifyingContract] = await registry.read("eip712Domain");
    assert.equal(name, "Alle-AI Verify");
    assert.equal(version, "2");
    assert.equal(Number(domainChainId), chainId);
    assert.equal(verifyingContract.toLowerCase(), registry.address);

    assert.equal(
      await registry.read("VERIFICATION_REQUEST_TYPEHASH"),
      keccak256(
        toBytes(
          "VerificationRequest(bytes32 claimHash,address requester,uint256 requesterAgentId,uint256 nonce,uint256 deadline)"
        )
      )
    );
    // The digest the contract computes is the digest an offchain EIP-712 signer computes.
    const { request } = await signedRequest(ALICE);
    assert.equal(
      await registry.read("hashVerificationRequest", [request]),
      hashTypedData(typedData(registry, request))
    );
  });

  it("refuses to deploy with an identity registry that is not a contract", async () => {
    const { deploy } = await setup();
    const res = await deploy(v2, [addrOf(OWNER), addrOf(ATTESTER), 0n, addrOf(STRANGER)], {
      expectRevert: true,
    });
    assert.ok(res.execResult.exceptionError);
    assert.equal(
      decodeErrorResult({ abi, data: bytesToHex(res.execResult.returnValue) }).errorName,
      "InvalidAddress"
    );
  });

  it("records a signed receipt for a requester who owns an ERC-8004 agent ID", async () => {
    const { registry, signedRequest, record } = await setup();
    const signed = await signedRequest(ALICE, { requesterAgentId: 77n, nonce: 42n });
    const { returnValue, events } = await record(registry, signed);

    assert.equal(returnValue, 0n);
    assert.deepEqual(events.map((e) => e.eventName), ["Attested", "RequesterAttested"]);
    assert.equal(events[0].args.claimHash, signed.request.claimHash);
    assert.equal(events[0].args.attester, addrOf(ATTESTER));
    assert.equal(events[0].args.attesterAgentId, 8004n);
    assert.equal(events[0].args.timestamp, NOW);
    assert.deepEqual(events[1].args, {
      attestationId: 0n,
      requester: addrOf(ALICE),
      requesterAgentId: 77n,
      claimHash: signed.request.claimHash,
      nonce: 42n,
    });

    const receipt = await registry.read("getVerification", [0n]);
    assert.equal(receipt.requester, addrOf(ALICE));
    assert.equal(receipt.requesterAgentId, 77n);
    assert.equal(receipt.claimHash, signed.request.claimHash);
    assert.equal(receipt.resultHash, RESULT);
    assert.equal(receipt.agreementBps, 9500);
    assert.equal(receipt.modelCount, 3);
    assert.equal(receipt.verdict, 0);

    assert.equal(await registry.read("isNonceUsed", [addrOf(ALICE), 42n]), true);
    assert.equal(await registry.read("receiptsByRequester", [addrOf(ALICE)]), 1n);
    assert.equal(await registry.read("receiptsByRequesterAgentId", [77n]), 1n);
    assert.deepEqual(await registry.read("stats"), {
      totalVerifications: 1n,
      totalRequesterSigned: 1n,
      distinctRequesters: 1n,
      distinctRequesterAgentIds: 1n,
    });
    const [latestId, latest] = await registry.read("getLatestVerificationByClaim", [
      signed.request.claimHash,
    ]);
    assert.equal(latestId, 0n);
    assert.equal(latest.requester, addrOf(ALICE));
  });

  it("accepts the agent wallet of an agent ID, not only its NFT owner", async () => {
    const { registry, signedRequest, record } = await setup();
    assert.equal(await registry.read("controlsAgent", [addrOf(BOB), 88n]), true);
    assert.equal(await registry.read("controlsAgent", [addrOf(CAROL), 88n]), true);
    await record(registry, await signedRequest(BOB, { requesterAgentId: 88n }));
    assert.equal((await registry.read("getVerification", [0n])).requester, addrOf(BOB));
  });

  it("records a signed receipt with requesterAgentId 0 (no agent identity claimed)", async () => {
    const { registry, signedRequest, record } = await setup();
    const { events } = await record(registry, await signedRequest(STRANGER));
    assert.equal(events[1].args.requester, addrOf(STRANGER));
    assert.equal(events[1].args.requesterAgentId, 0n);
    assert.deepEqual(await registry.read("stats"), {
      totalVerifications: 1n,
      totalRequesterSigned: 1n,
      distinctRequesters: 1n,
      distinctRequesterAgentIds: 0n,
    });
  });

  it("rejects a signature made by someone other than the named requester", async () => {
    const { registry, signedRequest, record } = await setup();
    // STRANGER signs a request that names ALICE (and her agent) as the requester.
    const forged = await signedRequest(ALICE, { requesterAgentId: 77n }, { signerPriv: STRANGER });
    await expectRevert(record(registry, forged), "InvalidRequesterSignature");
    // The attester wallet cannot forge one either.
    const byAttester = await signedRequest(ALICE, {}, { signerPriv: ATTESTER });
    await expectRevert(record(registry, byAttester), "InvalidRequesterSignature");
    assert.equal(await registry.read("totalVerifications"), 0n);
  });

  it("rejects a request whose signed fields were changed after signing", async () => {
    const { registry, signedRequest, record } = await setup();
    const signed = await signedRequest(ALICE, { requesterAgentId: 77n });
    for (const change of [
      { claimHash: claim("a different claim") },
      { requesterAgentId: 0n },
      { nonce: 2n },
      { deadline: FAR + 1n },
    ]) {
      await expectRevert(
        record(registry, { request: { ...signed.request, ...change }, signature: signed.signature }),
        "InvalidRequesterSignature"
      );
    }
    for (const bad of ["0x", "0x1234", `0x${"00".repeat(65)}`]) {
      await expectRevert(
        record(registry, { request: signed.request, signature: bad }),
        "InvalidRequesterSignature"
      );
    }
  });

  it("rejects the malleable high-s twin of a valid signature", async () => {
    const { registry, signedRequest, record } = await setup();
    const signed = await signedRequest(ALICE);
    const r = signed.signature.slice(2, 66);
    const s = BigInt(`0x${signed.signature.slice(66, 130)}`);
    const v = parseInt(signed.signature.slice(130, 132), 16);
    const twin = `0x${r}${toHex(SECP256K1_N - s, { size: 32 }).slice(2)}${(v === 27 ? 28 : 27).toString(16)}`;
    await expectRevert(record(registry, { request: signed.request, signature: twin }), "InvalidRequesterSignature");
    await record(registry, signed);
  });

  it("rejects a replayed nonce, while nonces stay independent per requester", async () => {
    const { registry, signedRequest, record } = await setup();
    const signed = await signedRequest(ALICE, { nonce: 7n });
    await record(registry, signed);
    await expectRevert(record(registry, signed), "NonceAlreadyUsed");
    // A fresh signature over a new claim cannot reuse the nonce either.
    await expectRevert(
      record(registry, await signedRequest(ALICE, { nonce: 7n, claimHash: claim("another claim") })),
      "NonceAlreadyUsed"
    );
    // Another requester may use the same nonce value; nonces need not be sequential.
    await record(registry, await signedRequest(BOB, { nonce: 7n }));
    await record(registry, await signedRequest(ALICE, { nonce: 3n }));
    assert.equal(await registry.read("totalRequesterSigned"), 3n);
  });

  it("does not consume the nonce when the receipt itself is rejected", async () => {
    const { registry, signedRequest, record } = await setup();
    const signed = await signedRequest(ALICE);
    await expectRevert(record(registry, signed, ATTESTER, { agreementBps: 10001 }), "AgreementBpsOutOfRange");
    await expectRevert(
      record(registry, signed, ATTESTER, { resultHash: `0x${"00".repeat(32)}` }),
      "EmptyResultHash"
    );
    assert.equal(await registry.read("isNonceUsed", [addrOf(ALICE), 1n]), false);
    await record(registry, signed);
  });

  it("rejects a request after its deadline", async () => {
    const { registry, signedRequest, record } = await setup();
    await expectRevert(record(registry, await signedRequest(ALICE, { deadline: NOW - 1n })), "RequestExpired");
    // The deadline second itself is still valid.
    await record(registry, await signedRequest(ALICE, { deadline: NOW }));
  });

  it("rejects a requester who does not control the claimed agent ID", async () => {
    const { registry, signedRequest, record } = await setup();
    // BOB claims ALICE's agent 77.
    await expectRevert(
      record(registry, await signedRequest(BOB, { requesterAgentId: 77n })),
      "RequesterDoesNotControlAgent"
    );
    // An agent ID that was never registered (the registry's ownerOf reverts).
    await expectRevert(
      record(registry, await signedRequest(ALICE, { requesterAgentId: 999n })),
      "RequesterDoesNotControlAgent"
    );
    assert.equal(await registry.read("controlsAgent", [addrOf(BOB), 77n]), false);
    assert.equal(await registry.read("controlsAgent", [zeroAddress, 999n]), false);
    assert.equal(await registry.read("totalVerifications"), 0n);
  });

  it("rejects further requests under an agent ID once the requester loses control of it", async () => {
    const { registry, identity, signedRequest, record } = await setup();
    await record(registry, await signedRequest(ALICE, { requesterAgentId: 77n, nonce: 1n }));
    await identity.write(OWNER, "setAgent", [77n, addrOf(CAROL), zeroAddress]);
    await expectRevert(
      record(registry, await signedRequest(ALICE, { requesterAgentId: 77n, nonce: 2n })),
      "RequesterDoesNotControlAgent"
    );
  });

  it("only the attester can record, on both the signed and the unsigned path", async () => {
    const { registry, signedRequest, record } = await setup();
    const signed = await signedRequest(ALICE, { requesterAgentId: 77n });
    for (const caller of [STRANGER, OWNER, ALICE]) {
      await expectRevert(record(registry, signed, caller), "UnauthorizedAttester");
      await expectRevert(
        registry.write(caller, "recordVerification", [signed.request.claimHash, RESULT, 0, 9000, 3, 0n]),
        "UnauthorizedAttester"
      );
    }
    assert.equal(await registry.read("totalVerifications"), 0n);
  });

  it("refuses the attester wallet and the zero address as requester", async () => {
    const { registry, signedRequest, record } = await setup();
    await expectRevert(record(registry, await signedRequest(ATTESTER)), "RequesterIsAttester");
    await expectRevert(
      record(registry, await signedRequest(ALICE, {}, { requester: zeroAddress })),
      "InvalidRequester"
    );
  });

  it("keeps unsigned receipts separate: stored with requester 0 and never counted as requester-signed", async () => {
    const { registry, signedRequest, record } = await setup();
    const { events } = await registry.write(ATTESTER, "recordVerification", [
      claim("alle-ai own call 1"),
      RESULT,
      1,
      6000,
      3,
      0n,
    ]);
    await registry.write(ATTESTER, "recordVerification", [claim("alle-ai own call 2"), RESULT, 2, 7000, 2, 5n]);
    assert.deepEqual(events.map((e) => e.eventName), ["Attested"]);

    assert.deepEqual(await registry.read("stats"), {
      totalVerifications: 2n,
      totalRequesterSigned: 0n,
      distinctRequesters: 0n,
      distinctRequesterAgentIds: 0n,
    });
    const receipt = await registry.read("getVerification", [0n]);
    assert.equal(receipt.requester, zeroAddress);
    assert.equal(receipt.requesterAgentId, 0n);
    assert.equal(await registry.read("receiptsByRequester", [zeroAddress]), 0n);
    assert.equal(await registry.read("receiptsByRequester", [addrOf(ATTESTER)]), 0n);
    assert.deepEqual(await registry.read("getRequesters", [0n, 10n]), [[], []]);

    await record(registry, await signedRequest(ALICE));
    assert.deepEqual(await registry.read("stats"), {
      totalVerifications: 3n,
      totalRequesterSigned: 1n,
      distinctRequesters: 1n,
      distinctRequesterAgentIds: 0n,
    });
  });

  it("counts distinct requesters and distinct agent IDs once each, and pages through them", async () => {
    const { registry, signedRequest, record } = await setup();
    await record(registry, await signedRequest(ALICE, { requesterAgentId: 77n, nonce: 1n }));
    await record(registry, await signedRequest(ALICE, { requesterAgentId: 77n, nonce: 2n }));
    await record(registry, await signedRequest(ALICE, { nonce: 3n })); // no agent ID this time
    await record(registry, await signedRequest(BOB, { requesterAgentId: 88n, nonce: 1n }));
    await record(registry, await signedRequest(CAROL, { requesterAgentId: 88n, nonce: 1n })); // same agent, its owner
    await record(registry, await signedRequest(STRANGER, { nonce: 1n }));
    await registry.write(ATTESTER, "recordVerification", [claim("unsigned"), RESULT, 0, 9000, 3, 0n]);

    assert.equal(await registry.read("totalVerifications"), 7n);
    assert.equal(await registry.read("totalRequesterSigned"), 6n);
    assert.equal(await registry.read("distinctRequesters"), 4n);
    assert.equal(await registry.read("distinctRequesterAgentIds"), 2n);
    assert.equal(await registry.read("receiptsByRequester", [addrOf(ALICE)]), 3n);
    assert.equal(await registry.read("receiptsByRequesterAgentId", [77n]), 2n);
    assert.equal(await registry.read("receiptsByRequesterAgentId", [88n]), 2n);
    assert.equal(await registry.read("receiptsByRequesterAgentId", [0n]), 0n);

    assert.deepEqual(await registry.read("getRequesters", [0n, 100n]), [
      [addrOf(ALICE), addrOf(BOB), addrOf(CAROL), addrOf(STRANGER)],
      [3n, 1n, 1n, 1n],
    ]);
    assert.deepEqual(await registry.read("getRequesters", [1n, 2n]), [
      [addrOf(BOB), addrOf(CAROL)],
      [1n, 1n],
    ]);
    assert.deepEqual(await registry.read("getRequesters", [3n, 5n]), [[addrOf(STRANGER)], [1n]]);
    assert.deepEqual(await registry.read("getRequesters", [4n, 5n]), [[], []]);
    assert.deepEqual(await registry.read("getRequesters", [0n, 0n]), [[], []]);
    assert.deepEqual(await registry.read("getRequesterAgentIds", [0n, 10n]), [
      [77n, 88n],
      [2n, 2n],
    ]);
    assert.deepEqual(await registry.read("getRequesterAgentIds", [1n, 10n]), [[88n], [2n]]);

    const [ids, receipts] = await registry.read("getRecentVerifications", [2n]);
    assert.deepEqual(ids, [6n, 5n]);
    assert.equal(receipts[0].requester, zeroAddress);
    assert.equal(receipts[1].requester, addrOf(STRANGER));
  });

  it("does not accept a signature made for another registry deployment", async () => {
    const { registry, deployRegistry, signedRequest, record } = await setup();
    const other = await deployRegistry();
    const signedForOther = await signedRequest(ALICE, {}, { reg: other });
    await expectRevert(record(registry, signedForOther), "InvalidRequesterSignature");
    await record(other, signedForOther);
    assert.notEqual(await registry.read("domainSeparator"), await other.read("domainSeparator"));
  });

  it("accepts an ERC-1271 smart-account requester and rejects a signature its owner did not make", async () => {
    const { registry, identity, deploy, signedRequest, record } = await setup();
    const wallet = await deploy(mockWallet, [addrOf(CAROL)]);
    await identity.write(OWNER, "setAgent", [500n, wallet, zeroAddress]);

    const bad = await signedRequest(STRANGER, { requesterAgentId: 500n }, { requester: wallet });
    await expectRevert(record(registry, bad), "InvalidRequesterSignature");

    const good = await signedRequest(CAROL, { requesterAgentId: 500n }, { requester: wallet });
    const { events } = await record(registry, good);
    assert.equal(events[1].args.requester.toLowerCase(), wallet);
    assert.equal(events[1].args.requesterAgentId, 500n);
    assert.equal(await registry.read("receiptsByRequester", [wallet]), 1n);
  });

  it("a hostile identity registry cannot burn the transaction or grant an agent ID", async () => {
    const { deploy, deployRegistry, signedRequest, record } = await setup();
    const hostile = await deploy(hostileRegistry);
    const registry = await deployRegistry(hostile);

    assert.equal(await registry.read("controlsAgent", [addrOf(ALICE), 77n]), false);
    await assert.rejects(
      record(registry, await signedRequest(ALICE, { requesterAgentId: 77n }, { reg: registry })),
      (err) => {
        assert.equal(err.errorName, "RequesterDoesNotControlAgent");
        // Two gas-capped reads (100k each) plus overhead, far below the 3M gas limit of the tx.
        assert.ok(err.gasUsed < 300_000n, `gas used ${err.gasUsed}`);
        return true;
      }
    );
    // Requests that claim no agent ID never touch the registry.
    await record(registry, await signedRequest(ALICE, {}, { reg: registry }));
  });

  it("lets the owner rotate the attester; requests signed earlier stay valid for the new attester", async () => {
    const { registry, signedRequest, record } = await setup();
    const signed = await signedRequest(ALICE, { requesterAgentId: 77n });
    await expectRevert(registry.write(STRANGER, "setAttester", [addrOf(STRANGER)]), "OwnableUnauthorizedAccount");
    await registry.write(OWNER, "setAttester", [addrOf(STRANGER)]);
    await expectRevert(record(registry, signed, ATTESTER), "UnauthorizedAttester");
    await record(registry, signed, STRANGER);
    await registry.write(OWNER, "setDefaultAttesterAgentId", [9n]);
    assert.equal(await registry.read("defaultAttesterAgentId"), 9n);
  });

  it("reports gas for a signed receipt next to V1 and unsigned receipts", async () => {
    const { registry, deploy, contract, signedRequest, record } = await setup();
    const v1Registry = contract(await deploy(v1, [addrOf(OWNER), addrOf(ATTESTER), 8004n]), v1.abi);

    const gas = { v1: [], v2Unsigned: [], v2SignedAgent: [], v2SignedNoAgent: [] };
    for (let i = 0n; i < 2n; i++) {
      const args = [claim(`gas ${i}`), RESULT, 0, 9500, 3, 0n];
      gas.v1.push((await v1Registry.write(ATTESTER, "recordVerification", args)).gasUsed);
      gas.v2Unsigned.push((await registry.write(ATTESTER, "recordVerification", args)).gasUsed);
      gas.v2SignedAgent.push(
        (await record(registry, await signedRequest(ALICE, { requesterAgentId: 77n, nonce: 10n + i, claimHash: args[0] })))
          .gasUsed
      );
      gas.v2SignedNoAgent.push(
        (await record(registry, await signedRequest(BOB, { nonce: 10n + i, claimHash: args[0] }))).gasUsed
      );
    }
    console.log(
      "      gas (in-memory EVM, first call / repeat call):",
      Object.fromEntries(Object.entries(gas).map(([k, v]) => [k, v.map(Number)]))
    );
    assert.ok(gas.v2SignedAgent[1] < 400_000n);
  });
});

/**
 * How a paying contract should use a receipt (`contracts/examples/ReceiptGatedEscrow.sol`).
 * ALICE (agent 77) pays BOB once her own signed request for `DELIVERED` comes back AGREE.
 */
describe("ReceiptGatedEscrow.sol (reference consumer of VerificationRegistryV2)", () => {
  const DELIVERED = claim("the report was delivered and covers all three sections");
  const PRICE = 10n ** 18n;
  const DEADLINE = NOW + 1000n;

  async function setupDeal({ earlierReceipt = false } = {}) {
    const ctx = await setup();
    const escrow = ctx.contract(await ctx.deploy(escrowArtifact, [ctx.registry.address]), escrowArtifact.abi);
    let nonce = 100n;
    /** Record a receipt that matches the deal unless told otherwise; returns its attestation ID. */
    const receipt = async ({ priv = ALICE, fields = {}, ...overrides } = {}) => {
      const signed = await ctx.signedRequest(priv, {
        claimHash: DELIVERED,
        requesterAgentId: 77n,
        nonce: nonce++,
        ...fields,
      });
      return (await ctx.record(ctx.registry, signed, ATTESTER, overrides)).returnValue;
    };
    if (earlierReceipt) await receipt();
    await escrow.write(ALICE, "open", [addrOf(BOB), DELIVERED, 77n, 8000, 3, DEADLINE], { value: PRICE });
    const balance = async (address) =>
      (await ctx.vm.stateManager.getAccount(
        createAddressFromPrivateKey(hexToBytes([ALICE, BOB].find((k) => addrOf(k) === address)))
      )).balance;
    return { ...ctx, escrow, receipt, balance };
  }

  it("pays the payee on the pinned receipt, once", async () => {
    const { escrow, receipt, balance } = await setupDeal();
    const id = await receipt();
    assert.equal(id, 0n); // attestation 0 is a real receipt and must be pinnable
    await escrow.write(ALICE, "pinReceipt", [0n, id]);
    const before = await balance(addrOf(BOB));
    await escrow.write(STRANGER, "release", [0n]);
    assert.equal((await balance(addrOf(BOB))) - before, PRICE);
    await expectRevert(escrow.write(STRANGER, "release", [0n]), "AlreadySettled");
    await expectRevert(escrow.write(ALICE, "refund", [0n], { at: DEADLINE + 1n }), "AlreadySettled");
  });

  it("refuses to pin a receipt for another claim, requester or agent ID", async () => {
    const { escrow, receipt, registry } = await setupDeal();
    const wrongClaim = await receipt({ fields: { claimHash: claim("something else") } });
    const wrongRequester = await receipt({ priv: BOB, fields: { requesterAgentId: 0n } });
    const wrongAgent = await receipt({ fields: { requesterAgentId: 0n } });
    const { returnValue: unsigned } = await registry.write(ATTESTER, "recordVerification", [
      DELIVERED, RESULT, 0, 9500, 3, 0n,
    ]);
    await expectRevert(escrow.write(BOB, "pinReceipt", [0n, wrongClaim]), "ClaimMismatch");
    await expectRevert(escrow.write(BOB, "pinReceipt", [0n, wrongRequester]), "RequesterMismatch");
    await expectRevert(escrow.write(BOB, "pinReceipt", [0n, wrongAgent]), "AgentIdMismatch");
    await expectRevert(escrow.write(BOB, "pinReceipt", [0n, unsigned]), "RequesterMismatch");
    await expectRevert(escrow.write(BOB, "release", [0n]), "NotPinned");
  });

  it("refuses a receipt written before the deal was opened, even in the same block", async () => {
    const { escrow, receipt } = await setupDeal({ earlierReceipt: true });
    await expectRevert(escrow.write(BOB, "pinReceipt", [0n, 0n]), "ReceiptOlderThanDeal");
    // The old receipt does not use up the deal's one chance either.
    await escrow.write(BOB, "pinReceipt", [0n, await receipt()]);
  });

  it("counts only the first receipt for the deal: DISAGREE then AGREE does not pay", async () => {
    const { escrow, receipt, balance } = await setupDeal();
    const disagree = await receipt({ verdict: 2 });
    const agree = await receipt();
    await expectRevert(escrow.write(BOB, "pinReceipt", [0n, agree]), "NotFirstReceipt");
    await expectRevert(escrow.write(ALICE, "pinReceipt", [0n, agree]), "NotFirstReceipt");
    await escrow.write(ALICE, "pinReceipt", [0n, disagree]);
    await expectRevert(escrow.write(BOB, "release", [0n]), "VerdictNotAccepted");
    const before = await balance(addrOf(ALICE));
    await escrow.write(STRANGER, "refund", [0n], { at: DEADLINE + 1n });
    assert.equal((await balance(addrOf(ALICE))) - before, PRICE);
  });

  it("counts only the first receipt the other way too: AGREE then DISAGREE still pays", async () => {
    const { escrow, receipt } = await setupDeal();
    const agree = await receipt();
    const disagree = await receipt({ verdict: 2 });
    await expectRevert(escrow.write(ALICE, "pinReceipt", [0n, disagree]), "NotFirstReceipt");
    await escrow.write(BOB, "pinReceipt", [0n, agree]);
    await escrow.write(BOB, "release", [0n]);
  });

  it("ignores earlier receipts for the same claim that are not this deal's", async () => {
    const { escrow, receipt } = await setupDeal();
    await receipt({ priv: BOB, fields: { requesterAgentId: 0n }, verdict: 2 });
    await receipt({ fields: { requesterAgentId: 0n }, verdict: 2 });
    await escrow.write(BOB, "pinReceipt", [0n, await receipt()]);
    await escrow.write(BOB, "release", [0n]);
  });

  it("refuses a late refund when the pinned receipt earned the payment", async () => {
    const { escrow, receipt, balance } = await setupDeal();
    await escrow.write(BOB, "pinReceipt", [0n, await receipt()]);
    await expectRevert(escrow.write(ALICE, "refund", [0n], { at: DEADLINE + 1n }), "PaymentOwed");
    const before = await balance(addrOf(BOB));
    await escrow.write(STRANGER, "release", [0n], { at: DEADLINE + 1n });
    assert.equal((await balance(addrOf(BOB))) - before, PRICE);
  });

  it("settles on the pinned receipt even when a newer one exists for the same claim", async () => {
    const { escrow, receipt, registry } = await setupDeal();
    const rejected = await receipt({ verdict: 2 });
    await escrow.write(ALICE, "pinReceipt", [0n, rejected]);
    const newer = await receipt();
    const [latest] = await registry.read("getLatestVerificationByClaim", [DELIVERED]);
    assert.equal(latest, newer); // "latest" now says AGREE; the escrow must not care
    await expectRevert(escrow.write(BOB, "pinReceipt", [0n, newer]), "AlreadyPinned");
    await expectRevert(escrow.write(BOB, "release", [0n]), "VerdictNotAccepted");
  });

  it("does not pay on SPLIT or on agreement below the deal's minimum", async () => {
    for (const weak of [{ verdict: 1 }, { agreementBps: 7999 }]) {
      const { escrow, receipt } = await setupDeal();
      await escrow.write(BOB, "pinReceipt", [0n, await receipt(weak)]);
      await expectRevert(escrow.write(BOB, "release", [0n]), "VerdictNotAccepted");
    }
  });

  it("refunds the payer only after the deadline, and only the parties can pin", async () => {
    const { escrow, receipt, balance } = await setupDeal();
    await expectRevert(escrow.write(STRANGER, "pinReceipt", [0n, await receipt()]), "NotAParty");
    await expectRevert(escrow.write(ALICE, "refund", [0n]), "DeadlineNotReached");
    const before = await balance(addrOf(ALICE));
    await escrow.write(STRANGER, "refund", [0n], { at: DEADLINE + 1n });
    assert.equal((await balance(addrOf(ALICE))) - before, PRICE);
  });
});
