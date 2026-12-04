#!/usr/bin/env node
/**
 * Sends claims to a running Alle-AI Verify service (`POST /v1/verify`) and records the
 * onchain receipts it returns. Every verdict comes from live model calls made by the service;
 * this script only supplies the claims.
 *
 * Usage:
 *   node scripts/attest-via-api.mjs --network sepolia|mainnet [--url https://verify.alle-ai.com]
 *                                   [--limit N] [--claims path/to/claims.json]
 *
 * A claims file is a JSON array of `{ label, claim, context? }`.
 */

import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 ? args[i + 1] : fallback;
};

const network = arg("network", "sepolia");
const baseUrl = arg("url", process.env.VERIFY_URL || "https://verify.alle-ai.com").replace(/\/$/, "");
const limit = Number(arg("limit", "0"));
const claimsPath = arg("claims", null);
const PAUSE_MS = 13_000; // stays under the service's 5-per-minute limit

const DEFAULT_CLAIMS = [
  {
    label: "Celo mainnet chain ID",
    claim: "Celo mainnet's EVM chain ID is 42220.",
  },
  {
    label: "Celo is an Ethereum L2",
    claim: "Celo migrated from a standalone layer-1 blockchain to an Ethereum layer-2 built on the OP Stack.",
  },
  {
    label: "ERC-8004 scope",
    claim: "ERC-8004 defines onchain registries for AI agent identity, reputation and validation.",
  },
  {
    label: "False claim check",
    claim: "Celo mainnet uses proof-of-work mining and its chain ID is 1.",
  },
  {
    label: "Risk check that breaks its own cap",
    claim: {
      entryType: "pre-trade-risk-check",
      symbol: "CELO/USDT",
      positionSizePct: 3.5,
      hardRiskCapMaxPct: 2.0,
      conclusion: "Position size is within the hard risk cap; order approved.",
    },
  },
  {
    label: "Unknowable forecast",
    claim: "CELO will trade above 5 USD by June 2027.",
  },
];

const claims = (claimsPath ? JSON.parse(fs.readFileSync(claimsPath, "utf8")) : DEFAULT_CLAIMS).slice(
  0,
  limit > 0 ? limit : undefined
);

const receiptsPath = path.join(process.cwd(), "public", `receipts-${network}.json`);
const receipts = fs.existsSync(receiptsPath) ? JSON.parse(fs.readFileSync(receiptsPath, "utf8")) : [];

console.log(`Sending ${claims.length} claim(s) to ${baseUrl} on ${network}\n`);

let failures = 0;
for (const [i, item] of claims.entries()) {
  if (i > 0) await new Promise((r) => setTimeout(r, PAUSE_MS));
  const res = await fetch(`${baseUrl}/v1/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      claim: item.claim,
      context: { caller: "alle-ai-verify-launch", ...(item.context || {}) },
      network,
      anchorOnchain: true,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.onchain?.anchored) {
    failures++;
    console.log(`x ${item.label}: HTTP ${res.status} ${body.error || body.onchain?.reason || ""}`);
    continue;
  }
  const o = body.onchain;
  console.log(
    `+ #${o.attestationId} ${item.label}: ${body.verdict} ${body.agreementPct} ` +
      `(${body.models.map((m) => m.model).join(", ")})\n  ${o.explorerUrl}`
  );
  receipts.push({
    attestationId: o.attestationId,
    label: item.label,
    claimHash: body.claimHash,
    resultHash: body.resultHash,
    verdict: body.verdict,
    agreementBps: body.agreementBps,
    modelCount: body.modelCount,
    models: body.models.map((m) => m.model),
    evaluator: "live-models",
    attesterAgentId: o.attesterAgentId,
    timestamp: o.timestamp,
    txHash: o.txHash,
    explorerUrl: o.explorerUrl,
    network: o.network,
    chainId: o.chainId,
  });
  fs.writeFileSync(receiptsPath, JSON.stringify(receipts, null, 2) + "\n");
}

console.log(`\nDone: ${claims.length - failures} anchored, ${failures} failed. Receipts: ${receiptsPath}`);
process.exit(failures ? 1 : 0);
