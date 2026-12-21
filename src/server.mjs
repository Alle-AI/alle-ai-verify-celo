#!/usr/bin/env node
/**
 * Alle-AI Verify — HTTP Verification Service, Proof Dashboard & Agent Manifest Server (`src/server.mjs`)
 *
 * Endpoints:
 * - `POST /v1/verify`               : Evaluates a claim or agent/Alle-Quant journal across multiple AI models,
 *                                     computes consensus (`verdict`, `agreementBps`), and anchors the hash-only
 *                                     receipt on Celo (`VerificationRegistry`).
 * - `GET  /v1/receipts`             : Reads recent verification receipts directly from Celo (`VerificationRegistry`)
 *                                     with Celoscan / Blockscout links.
 * - `GET  /v1/verify/:claimHash`    : Looks up the latest onchain verification receipt for a specific `bytes32` claimHash.
 * - `POST /v1/hash`                 : Utility endpoint to compute the canonical `keccak256` hash of any claim locally.
 * - `POST /v1/request-typed-data`   : Returns the exact EIP-712 `VerificationRequest` a caller signs so that
 *                                     `POST /v1/verify` can anchor a requester-signed receipt (`VerificationRegistryV2`).
 * - `GET  /v1/stats`                : Reads the V2 counters from Celo: total receipts, requester-signed receipts,
 *                                     distinct requesters and distinct requester ERC-8004 agent IDs.
 * - `GET  /agent.json`              : Serves the ERC-8004 agent registration manifest.
 * - `GET  /.well-known/agent-card.json` : Serves the A2A machine-readable agent discovery card.
 * - `GET  /health`                  : Health & Celo registry status check.
 * - `GET  /`                        : Public read-only Proof Page Dashboard with interactive receipt verifier & Celoscan links.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import {
  concat,
  createPublicClient as viemCreatePublicClient,
  createWalletClient as viemCreateWalletClient,
  encodeFunctionData,
  http,
  parseEventLogs,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo, celoSepolia } from "viem/chains";
import { toDataSuffix } from "@celo/attribution-tags";
import {
  evaluateClaimMultiModel,
  computeKeccak256Hash,
  computeClaimHash,
  parseVerificationRequestFields,
  buildVerificationRequestTypedData,
  typedDataToJson,
  verifyRequesterSignature,
  InvalidRequestError,
  VERDICT_LABELS,
} from "./verifier-engine.mjs";

dotenv.config();

export const CELO_ATTRIBUTION_CODE = process.env.CELO_ATTRIBUTION_CODE || "alle_ai_verify";
export const CELO_ATTRIBUTION_SUFFIX = toDataSuffix(CELO_ATTRIBUTION_CODE);

const ROOT = process.cwd();
const ARTIFACT_PATH = path.join(ROOT, "artifacts", "VerificationRegistry.json");
const ARTIFACT_V2_PATH = path.join(ROOT, "artifacts", "VerificationRegistryV2.json");
const AGENT_JSON_PATH = path.join(ROOT, "public", "agent.json");
const AGENT_CARD_PATH = path.join(ROOT, "public", ".well-known", "agent-card.json");

// A signed request must still be valid when the receipt is written, after the model calls.
const MIN_DEADLINE_MARGIN_SECONDS = 60;
const DEFAULT_DEADLINE_SECONDS = 900;
const ERC8004_IDENTITY_REGISTRY = {
  mainnet: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
  sepolia: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
};

/**
 * `deps` lets tests replace the chain clients and the model call. Production passes nothing.
 */
export function createApp(deps = {}) {
  const createPublicClient = deps.createPublicClient || viemCreatePublicClient;
  const createWalletClient = deps.createWalletClient || viemCreateWalletClient;
  const evaluateClaim = deps.evaluateClaim || evaluateClaimMultiModel;

  const app = express();
  app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS || 0));
  app.use(cors());
  app.use(express.json({ limit: "256kb" }));

  const artifact = fs.existsSync(ARTIFACT_PATH)
    ? JSON.parse(fs.readFileSync(ARTIFACT_PATH, "utf8"))
    : null;
  const artifactV2 = fs.existsSync(ARTIFACT_V2_PATH)
    ? JSON.parse(fs.readFileSync(ARTIFACT_V2_PATH, "utf8"))
    : null;

  function getNetworkContext(requestedNetwork) {
    const net = (requestedNetwork || process.env.ACTIVE_NETWORK || "mainnet").toLowerCase();
    const isMainnet = net === "mainnet";
    const chain = isMainnet ? celo : celoSepolia;
    const rpcUrl = isMainnet
      ? process.env.CELO_MAINNET_RPC_URL || "https://forno.celo.org"
      : process.env.CELO_SEPOLIA_RPC_URL || "https://forno.celo-sepolia.celo-testnet.org";
    const registryAddress = isMainnet
      ? process.env.MAINNET_VERIFICATION_REGISTRY
      : process.env.SEPOLIA_VERIFICATION_REGISTRY;
    // Requester-signed receipts are on only when the V2 address is set for this network.
    const registryV2Address =
      (artifactV2 &&
        (isMainnet
          ? process.env.MAINNET_VERIFICATION_REGISTRY_V2
          : process.env.SEPOLIA_VERIFICATION_REGISTRY_V2)) ||
      null;
    const explorerBase = isMainnet
      ? "https://celoscan.io"
      : "https://celo-sepolia.blockscout.com";
    const erc8004AgentId = BigInt(
      (isMainnet ? process.env.MAINNET_ERC8004_AGENT_ID : process.env.SEPOLIA_ERC8004_AGENT_ID) ||
        "0"
    );
    const selfAgentId =
      (isMainnet ? process.env.MAINNET_SELF_AGENT_ID : process.env.SEPOLIA_SELF_AGENT_ID) || null;

    const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
    return {
      network: isMainnet ? "mainnet" : "sepolia",
      isMainnet,
      chain,
      rpcUrl,
      registryAddress,
      registryV2Address,
      explorerBase,
      erc8004AgentId,
      selfAgentId,
      publicClient,
    };
  }

  // 1. Machine-readable manifests (ERC-8004 + A2A Agent Card)
  app.get("/agent.json", (_req, res) => {
    res.json(JSON.parse(fs.readFileSync(AGENT_JSON_PATH, "utf8")));
  });

  app.get("/.well-known/agent-card.json", (_req, res) => {
    res.json(JSON.parse(fs.readFileSync(AGENT_CARD_PATH, "utf8")));
  });

  // 2. Service Health & Onchain Identity Metadata
  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "Alle-AI Verify (Celo)",
      organization: "Alle-AI LTD",
      activeNetwork: process.env.ACTIVE_NETWORK || "sepolia",
      contracts: {
        mainnetVerificationRegistry: process.env.MAINNET_VERIFICATION_REGISTRY || null,
        sepoliaVerificationRegistry: process.env.SEPOLIA_VERIFICATION_REGISTRY || null,
        mainnetVerificationRegistryV2: process.env.MAINNET_VERIFICATION_REGISTRY_V2 || null,
        sepoliaVerificationRegistryV2: process.env.SEPOLIA_VERIFICATION_REGISTRY_V2 || null,
        mainnetErc8004Registry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
        mainnetSelfAgentRegistry: "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944",
      },
      agentIdentity: {
        agentAddress: process.env.AGENT_ADDRESS || null,
        mainnetErc8004AgentId: process.env.MAINNET_ERC8004_AGENT_ID || null,
        sepoliaErc8004AgentId: process.env.SEPOLIA_ERC8004_AGENT_ID || null,
        mainnetSelfAgentId: process.env.MAINNET_SELF_AGENT_ID || null,
        sepoliaSelfAgentId: process.env.SEPOLIA_SELF_AGENT_ID || null,
      },
      celopedia: {
        skillInstalled: true,
        erc8021AttributionCode: CELO_ATTRIBUTION_CODE,
        erc8021Suffix: CELO_ATTRIBUTION_SUFFIX,
      },
    });
  });

  // 3. Deterministic Claim Hashing Helper (Privacy-first: verify any claim matches an onchain claimHash)
  app.post("/v1/hash", (req, res) => {
    try {
      const { claim, context = {} } = req.body || {};
      if (!claim) {
        return res.status(400).json({ error: "Missing `claim` in request body." });
      }
      const canonicalClaimPayload =
        typeof claim === "string" ? { claim: claim.trim(), context } : { claim, context };
      const claimHash = computeKeccak256Hash(canonicalClaimPayload);
      return res.json({ claimHash, algorithm: "keccak256", privacyNote: "Hash computed locally; raw text is never stored onchain." });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // 3b. The EIP-712 payload a caller signs to prove it asked for a verification.
  //     Sign `typedData` with the requester key, then POST the same claim/context to /v1/verify with
  //     `requester`, `requesterAgentId`, `nonce`, `deadline` and `signature`.
  app.post("/v1/request-typed-data", (req, res) => {
    try {
      const { claim, context = {}, network, requester, requesterAgentId = 0 } = req.body || {};
      if (!claim) {
        return res.status(400).json({ error: "Missing `claim` in request body." });
      }
      const ctx = getNetworkContext(network);
      if (!ctx.registryV2Address) {
        return res.status(503).json({
          error: `Requester-signed receipts are not enabled on network=${ctx.network} (VerificationRegistryV2 is not configured).`,
          code: "V2_NOT_CONFIGURED",
        });
      }
      const now = Math.floor(Date.now() / 1000);
      const fields = parseVerificationRequestFields({
        requester,
        requesterAgentId,
        // 128 random bits: unique per requester without the caller keeping a counter.
        nonce: req.body.nonce ?? BigInt(`0x${crypto.randomBytes(16).toString("hex")}`).toString(),
        deadline: req.body.deadline ?? now + DEFAULT_DEADLINE_SECONDS,
      });
      const claimHash = computeClaimHash(claim, context);
      const typedData = buildVerificationRequestTypedData({
        chainId: ctx.chain.id,
        verifyingContract: ctx.registryV2Address,
        request: { claimHash, ...fields },
      });
      return res.json({
        network: ctx.network,
        chainId: ctx.chain.id,
        registryAddress: typedData.domain.verifyingContract,
        claimHash,
        typedData: typedDataToJson(typedData),
        verifyRequestFields: {
          requester: fields.requester,
          requesterAgentId: fields.requesterAgentId.toString(),
          nonce: fields.nonce.toString(),
          deadline: fields.deadline.toString(),
        },
        note:
          "Sign typedData (EIP-712) with the requester key, then POST /v1/verify with the same claim and " +
          "context plus verifyRequestFields and `signature`. Only the hash of the claim is signed and stored.",
      });
    } catch (err) {
      if (err instanceof InvalidRequestError) {
        return res.status(400).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * Checks a signed request before any model call is paid for. Returns the request in contract
   * form, or throws `InvalidRequestError` (-> HTTP 400) saying exactly what is wrong.
   */
  async function checkSignedRequest(ctx, body) {
    const fields = parseVerificationRequestFields(body);
    const now = Math.floor(Date.now() / 1000);
    if (fields.deadline < BigInt(now + MIN_DEADLINE_MARGIN_SECONDS)) {
      throw new InvalidRequestError(
        `\`deadline\` must be at least ${MIN_DEADLINE_MARGIN_SECONDS} seconds in the future (unix seconds).`
      );
    }
    const agentAddress = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY).address;
    if (fields.requester.toLowerCase() === agentAddress.toLowerCase()) {
      throw new InvalidRequestError("`requester` cannot be the Alle-AI attester wallet.");
    }

    const request = { claimHash: computeClaimHash(body.claim, body.context ?? {}), ...fields };
    const typedData = buildVerificationRequestTypedData({
      chainId: ctx.chain.id,
      verifyingContract: ctx.registryV2Address,
      request,
    });
    const valid = await verifyRequesterSignature({
      typedData,
      signature: body.signature,
      publicClient: ctx.publicClient,
    });
    if (!valid) {
      throw new InvalidRequestError(
        "`signature` is not a valid signature by `requester` for this claim, context, requesterAgentId, " +
          `nonce and deadline on network=${ctx.network}. Get the payload to sign from POST /v1/request-typed-data.`
      );
    }

    const read = (functionName, args) =>
      ctx.publicClient.readContract({
        address: ctx.registryV2Address,
        abi: artifactV2.abi,
        functionName,
        args,
      });
    if (await read("isNonceUsed", [request.requester, request.nonce])) {
      throw new InvalidRequestError("`nonce` was already used by this requester. Sign a new request.");
    }
    if (
      request.requesterAgentId !== 0n &&
      !(await read("controlsAgent", [request.requester, request.requesterAgentId]))
    ) {
      throw new InvalidRequestError(
        `\`requester\` is neither the owner nor the agent wallet of ERC-8004 agent ${request.requesterAgentId} ` +
          `in the Celo Identity Registry on network=${ctx.network}.`
      );
    }
    return request;
  }

  /** Anchors a requester-signed receipt through VerificationRegistryV2. */
  async function anchorSignedReceipt(ctx, evalResult, request, signature) {
    const agentAccount = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY);
    const walletClient = createWalletClient({
      account: agentAccount,
      chain: ctx.chain,
      transport: http(ctx.rpcUrl),
    });
    const args = [
      request,
      signature,
      evalResult.resultHash,
      evalResult.verdictCode,
      evalResult.agreementBps,
      evalResult.modelCount,
      ctx.erc8004AgentId,
    ];
    const call = { abi: artifactV2.abi, functionName: "recordRequestedVerification", args };

    // The contract calls ERC-1271 `isValidSignature` on a smart-account requester without a gas
    // limit of its own, and the attester pays. Both the dry run and the real transaction are held to
    // a fixed ceiling, so a requester contract that burns gas fails here and costs at most this much.
    await ctx.publicClient.simulateContract({
      account: agentAccount,
      address: ctx.registryV2Address,
      gas: SIGNED_ANCHOR_GAS_LIMIT,
      ...call,
    });
    const txHash = await walletClient.sendTransaction({
      to: ctx.registryV2Address,
      data: concat([encodeFunctionData(call), CELO_ATTRIBUTION_SUFFIX]),
      gas: SIGNED_ANCHOR_GAS_LIMIT,
    });
    const txReceipt = await ctx.publicClient.waitForTransactionReceipt({ hash: txHash });
    const [attestedLog] = parseEventLogs({
      abi: artifactV2.abi,
      eventName: "Attested",
      logs: txReceipt.logs,
    });
    const [requesterLog] = parseEventLogs({
      abi: artifactV2.abi,
      eventName: "RequesterAttested",
      logs: txReceipt.logs,
    });

    return {
      anchored: true,
      network: ctx.network,
      chainId: ctx.chain.id,
      registryAddress: ctx.registryV2Address,
      registryVersion: 2,
      attestationId: Number(attestedLog.args.attestationId),
      attesterAddress: agentAccount.address,
      attesterAgentId: Number(attestedLog.args.attesterAgentId),
      requesterSigned: true,
      requester: requesterLog.args.requester,
      requesterAgentId: requesterLog.args.requesterAgentId.toString(),
      nonce: requesterLog.args.nonce.toString(),
      timestamp: Number(attestedLog.args.timestamp),
      blockNumber: Number(txReceipt.blockNumber),
      txHash,
      explorerUrl: `${ctx.explorerBase}/tx/${txHash}`,
      erc8021Attribution: {
        code: CELO_ATTRIBUTION_CODE,
        suffix: CELO_ATTRIBUTION_SUFFIX,
      },
    };
  }

  // A plain signed receipt uses about 300,000 gas; the ceiling leaves room for a smart-account check.
  const SIGNED_ANCHOR_GAS_LIMIT = BigInt(process.env.SIGNED_ANCHOR_GAS_LIMIT || 1_000_000);
  // Signed requests being worked on right now, keyed by chain, requester and nonce. The onchain nonce
  // is only marked used when the receipt is written, several seconds after the check, so without this
  // a second request with the same nonce would also pay for model calls. In-memory: single instance.
  const inFlightNonces = new Set();

  // Each /v1/verify call spends model credits and (when anchoring) gas, so a public deployment
  // is capped per caller IP per minute and globally per UTC day. In-memory: single instance only.
  const ratePerMin = Number(process.env.VERIFY_RATE_PER_MIN || 5);
  const dailyCap = Number(process.env.VERIFY_DAILY_CAP || 200);
  const perIp = new Map();
  let day = "";
  let dayCount = 0;
  function verifyLimiter(req, res, next) {
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== day) {
      day = today;
      dayCount = 0;
    }
    if (dayCount >= dailyCap) {
      return res.status(429).json({ error: "Daily verification cap reached. Try again tomorrow (UTC)." });
    }
    // A known partner server (the Alle-AI API) sends X-Verify-Key. Many of its users share one IP,
    // so it gets its own per-minute allowance. The daily cap still applies to everyone.
    const partnerKey = process.env.VERIFY_PARTNER_KEY;
    const sentKey = req.get("x-verify-key");
    const isPartner =
      Boolean(partnerKey) &&
      typeof sentKey === "string" &&
      sentKey.length === partnerKey.length &&
      crypto.timingSafeEqual(Buffer.from(sentKey), Buffer.from(partnerKey));
    const bucket = isPartner ? "partner" : req.ip;
    const limit = isPartner ? Number(process.env.VERIFY_PARTNER_RATE_PER_MIN || 30) : ratePerMin;
    const recent = (perIp.get(bucket) || []).filter((t) => now - t < 60_000);
    if (recent.length >= limit) {
      res.set("Retry-After", "60");
      return res.status(429).json({ error: `Rate limit: ${limit} verifications per minute.` });
    }
    recent.push(now);
    perIp.set(bucket, recent);
    if (perIp.size > 10_000) perIp.clear();
    dayCount++;
    next();
  }

  // 4. Primary Verification Endpoint: POST /v1/verify
  app.post("/v1/verify", verifyLimiter, async (req, res) => {
    let inFlightNonce = null;
    try {
      const {
        claim,
        context = {},
        models,
        network,
        anchorOnchain = true,
      } = req.body || {};

      if (!claim) {
        return res.status(400).json({ error: "Missing `claim` field in request body." });
      }

      const ctx = getNetworkContext(network);

      // Requester-signed path (VerificationRegistryV2), taken whenever the request carries a
      // signature. A signed request never falls back to an unsigned V1 receipt.
      const signature = req.body.signature;
      let signedRequest = null;
      if (signature !== undefined && signature !== null) {
        if (!ctx.registryV2Address) {
          return res.status(503).json({
            error: `Requester-signed receipts are not enabled on network=${ctx.network} (VerificationRegistryV2 is not configured).`,
            code: "V2_NOT_CONFIGURED",
          });
        }
        if (!anchorOnchain) {
          return res.status(400).json({
            error: "A signed request is always anchored onchain. Remove `anchorOnchain: false` or remove the signature fields.",
            code: "INVALID_SIGNED_REQUEST",
          });
        }
        if (!process.env.AGENT_PRIVATE_KEY) {
          return res.status(503).json({
            error: "Signed requests cannot be anchored: the attester wallet is not configured on this server.",
            code: "ATTESTER_NOT_CONFIGURED",
          });
        }
        // Rejected here, before any model call, if the signature or its fields are not valid.
        signedRequest = await checkSignedRequest(ctx, req.body);
        // No await between this check and the add, so two requests cannot both pass it.
        const nonceKey = `${ctx.chain.id}:${signedRequest.requester.toLowerCase()}:${signedRequest.nonce}`;
        if (inFlightNonces.has(nonceKey)) {
          return res.status(409).json({
            error: "A request with this `requester` and `nonce` is already being processed. Wait for it, or sign a new request with a new nonce.",
            code: "NONCE_IN_FLIGHT",
          });
        }
        inFlightNonces.add(nonceKey);
        inFlightNonce = nonceKey;
      }

      const evalResult = await evaluateClaim({
        claim,
        context,
        ...(Array.isArray(models) && models.length ? { models } : {}),
      });

      let onchainReceipt = null;
      if (signedRequest) {
        onchainReceipt = await anchorSignedReceipt(ctx, evalResult, signedRequest, signature);
      } else if (anchorOnchain && ctx.registryAddress && process.env.AGENT_PRIVATE_KEY && artifact) {
        const agentAccount = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY);
        const walletClient = createWalletClient({
          account: agentAccount,
          chain: ctx.chain,
          transport: http(ctx.rpcUrl),
        });

        const args = [
          evalResult.claimHash,
          evalResult.resultHash,
          evalResult.verdictCode,
          evalResult.agreementBps,
          evalResult.modelCount,
          ctx.erc8004AgentId,
        ];

        await ctx.publicClient.simulateContract({
          account: agentAccount,
          address: ctx.registryAddress,
          abi: artifact.abi,
          functionName: "recordVerification",
          args,
        });

        const rawCallData = encodeFunctionData({
          abi: artifact.abi,
          functionName: "recordVerification",
          args,
        });
        const taggedCallData = concat([rawCallData, CELO_ATTRIBUTION_SUFFIX]);

        const txHash = await walletClient.sendTransaction({
          to: ctx.registryAddress,
          data: taggedCallData,
        });
        const txReceipt = await ctx.publicClient.waitForTransactionReceipt({ hash: txHash });
        const [attestedLog] = parseEventLogs({
          abi: artifact.abi,
          eventName: "Attested",
          logs: txReceipt.logs,
        });

        onchainReceipt = {
          anchored: true,
          network: ctx.network,
          chainId: ctx.chain.id,
          registryAddress: ctx.registryAddress,
          attestationId: Number(attestedLog.args.attestationId),
          attesterAddress: agentAccount.address,
          attesterAgentId: Number(attestedLog.args.attesterAgentId),
          timestamp: Number(attestedLog.args.timestamp),
          blockNumber: Number(txReceipt.blockNumber),
          txHash,
          explorerUrl: `${ctx.explorerBase}/tx/${txHash}`,
          erc8021Attribution: {
            code: CELO_ATTRIBUTION_CODE,
            suffix: CELO_ATTRIBUTION_SUFFIX,
          },
        };
      } else {
        onchainReceipt = {
          anchored: false,
          reason: !anchorOnchain
            ? "anchorOnchain=false requested"
            : `Registry not yet configured for network=${ctx.network}`,
        };
      }

      return res.json({
        protocol: evalResult.protocol,
        rule: evalResult.rule,
        claimHash: evalResult.claimHash,
        resultHash: evalResult.resultHash,
        verdict: evalResult.verdict,
        verdictCode: evalResult.verdictCode,
        agreementBps: evalResult.agreementBps,
        agreementPct: `${(evalResult.agreementBps / 100).toFixed(2)}%`,
        modelCount: evalResult.modelCount,
        models: evalResult.models,
        failedModels: evalResult.failedModels,
        onchain: onchainReceipt,
      });
    } catch (err) {
      if (err.code === "MODELS_UNAVAILABLE") {
        return res.status(503).json({ error: err.message, code: err.code });
      }
      if (err instanceof InvalidRequestError) {
        return res.status(400).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: err.message });
    } finally {
      if (inFlightNonce) inFlightNonces.delete(inFlightNonce);
    }
  });

  // 5. Read Recent Receipts from Celo Onchain Registry: GET /v1/receipts
  app.get("/v1/receipts", async (req, res) => {
    try {
      const ctx = getNetworkContext(req.query.network);
      const limit = BigInt(Math.min(50, Math.max(1, Number(req.query.limit || 20))));

      const localReceiptsPath = path.join(ROOT, "public", `receipts-${ctx.network}.json`);
      const localTxMap = new Map();
      if (fs.existsSync(localReceiptsPath)) {
        const items = JSON.parse(fs.readFileSync(localReceiptsPath, "utf8"));
        for (const item of items) {
          localTxMap.set(Number(item.attestationId), item);
        }
      }

      if (!ctx.registryAddress || !artifact) {
        return res.json({
          network: ctx.network,
          chainId: ctx.chain.id,
          registryAddress: null,
          totalVerifications: 0,
          receipts: Array.from(localTxMap.values()),
        });
      }

      const [total, [ids, rawReceipts]] = await Promise.all([
        ctx.publicClient.readContract({
          address: ctx.registryAddress,
          abi: artifact.abi,
          functionName: "totalVerifications",
        }),
        ctx.publicClient.readContract({
          address: ctx.registryAddress,
          abi: artifact.abi,
          functionName: "getRecentVerifications",
          args: [limit],
        }),
      ]);

      const receipts = ids.map((idBig, idx) => {
        const r = rawReceipts[idx];
        const idNum = Number(idBig);
        const localMeta = localTxMap.get(idNum) || {};
        return {
          attestationId: idNum,
          label: localMeta.label || `Onchain Multi-Model Attestation #${idNum}`,
          claimHash: r.claimHash,
          resultHash: r.resultHash,
          verdict: VERDICT_LABELS[Number(r.verdict)] || "AGREE",
          verdictCode: Number(r.verdict),
          agreementBps: Number(r.agreementBps),
          agreementPct: `${(Number(r.agreementBps) / 100).toFixed(2)}%`,
          modelCount: Number(r.modelCount),
          attesterAgentId: Number(r.attesterAgentId),
          timestamp: Number(r.timestamp),
          isoTimestamp: new Date(Number(r.timestamp) * 1000).toISOString(),
          txHash: localMeta.txHash || null,
          explorerUrl: localMeta.txHash
            ? `${ctx.explorerBase}/tx/${localMeta.txHash}`
            : `${ctx.explorerBase}/address/${ctx.registryAddress}`,
        };
      });

      return res.json({
        network: ctx.network,
        chainId: ctx.chain.id,
        registryAddress: ctx.registryAddress,
        contractExplorerUrl: `${ctx.explorerBase}/address/${ctx.registryAddress}`,
        totalVerifications: Number(total),
        receipts,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // 5b. Who is asking: counters read straight from VerificationRegistryV2 on Celo: GET /v1/stats
  //     `requesterSignedVerifications` only counts receipts whose requester signed the request, so
  //     Alle-AI's own unsigned calls are never in it. Page the requester lists with offset/limit.
  app.get("/v1/stats", async (req, res) => {
    try {
      const ctx = getNetworkContext(req.query.network);
      const limit = BigInt(Math.min(100, Math.max(1, Number(req.query.limit || 50))));
      const offset = BigInt(Math.max(0, Number(req.query.offset || 0)));
      const base = {
        network: ctx.network,
        chainId: ctx.chain.id,
        erc8004IdentityRegistry: ERC8004_IDENTITY_REGISTRY[ctx.network],
      };
      if (!ctx.registryV2Address) {
        return res.json({
          ...base,
          registryAddress: null,
          reason: `VerificationRegistryV2 is not configured for network=${ctx.network}`,
        });
      }

      const read = (functionName, args = []) =>
        ctx.publicClient.readContract({
          address: ctx.registryV2Address,
          abi: artifactV2.abi,
          functionName,
          args,
        });
      const [stats, attester, [requesters, requesterCounts], [agentIds, agentIdCounts]] =
        await Promise.all([
          read("stats"),
          read("attester"),
          read("getRequesters", [offset, limit]),
          read("getRequesterAgentIds", [offset, limit]),
        ]);

      return res.json({
        ...base,
        registryAddress: ctx.registryV2Address,
        contractExplorerUrl: `${ctx.explorerBase}/address/${ctx.registryV2Address}`,
        attester,
        totalVerifications: Number(stats.totalVerifications),
        requesterSignedVerifications: Number(stats.totalRequesterSigned),
        unsignedVerifications: Number(stats.totalVerifications - stats.totalRequesterSigned),
        distinctRequesters: Number(stats.distinctRequesters),
        distinctRequesterAgentIds: Number(stats.distinctRequesterAgentIds),
        offset: Number(offset),
        limit: Number(limit),
        requesters: requesters.map((address, i) => ({
          address,
          receipts: Number(requesterCounts[i]),
        })),
        requesterAgentIds: agentIds.map((agentId, i) => ({
          agentId: agentId.toString(),
          receipts: Number(agentIdCounts[i]),
        })),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // 6. Read-only Public Proof Dashboard UI
  app.get("/", (_req, res) => {
    const htmlPath = path.join(ROOT, "public", "index.html");
    if (fs.existsSync(htmlPath)) {
      return res.sendFile(htmlPath);
    }
    return res.send("Alle-AI Verify on Celo is running.");
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}`) {
  const port = Number(process.env.PORT || 3001);
  const app = createApp();
  app.listen(port, () => {
    console.log(`Alle-AI Verify service & Proof Dashboard listening on http://localhost:${port}`);
  });
}
