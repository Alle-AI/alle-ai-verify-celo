#!/usr/bin/env node
/**
 * Requester-signed verification: minimal external-caller example (`scripts/signed-request-example.mjs`)
 *
 * What any outside agent does to get a receipt that proves, onchain, that IT asked:
 *   1. POST /v1/request-typed-data  -> the EIP-712 `VerificationRequest` for its claim
 *   2. sign it with its own key (the key never leaves this process; only the signature is sent)
 *   3. POST /v1/verify with the same claim plus the signed fields
 * The receipt written to `VerificationRegistryV2` then stores this caller's address (and its
 * ERC-8004 agent ID, if it gave one and controls it) next to the verdict.
 *
 * Environment:
 *   REQUESTER_PRIVATE_KEY  the caller's own key. If unset, a throwaway key is generated for this run.
 *   REQUESTER_AGENT_ID     optional ERC-8004 agent ID owned by (or with agent wallet set to) that key.
 *   VERIFY_BASE_URL        the service, default http://localhost:3001
 *   VERIFY_NETWORK         "sepolia" or "mainnet"; default: the service's active network
 *
 * Usage: node scripts/signed-request-example.mjs "Celo Mainnet chain ID is 42220"
 * No gas is needed: the requester only signs. Alle-AI's attester submits the transaction.
 */

import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const baseUrl = (process.env.VERIFY_BASE_URL || "http://localhost:3001").replace(/\/$/, "");
const claim = process.argv[2] || "Celo Mainnet chain ID is 42220";
const network = process.env.VERIFY_NETWORK || undefined;

const account = privateKeyToAccount(process.env.REQUESTER_PRIVATE_KEY || generatePrivateKey());
if (!process.env.REQUESTER_PRIVATE_KEY) {
  console.log("REQUESTER_PRIVATE_KEY not set: using a throwaway key for this run.");
}

async function post(route, body) {
  const res = await fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${route} -> HTTP ${res.status}: ${json.error || JSON.stringify(json)}`);
  return json;
}

async function main() {
  console.log(`Requester : ${account.address}`);
  console.log(`Claim     : ${claim}`);

  // 1. Ask the service for the exact payload to sign.
  const prepared = await post("/v1/request-typed-data", {
    claim,
    network,
    requester: account.address,
    requesterAgentId: process.env.REQUESTER_AGENT_ID || 0,
  });
  const { domain, types, primaryType, message } = prepared.typedData;
  console.log(
    `Signing   : claimHash ${prepared.claimHash} for registry ${domain.verifyingContract} (chain ${domain.chainId})`
  );

  // 2. Sign it locally. A careful caller first checks `domain` and `message` are what it expects.
  const signature = await account.signTypedData({
    domain,
    types: { VerificationRequest: types.VerificationRequest },
    primaryType,
    message,
  });

  // 3. Submit the claim with the signed fields.
  const result = await post("/v1/verify", {
    claim,
    network: prepared.network,
    ...prepared.verifyRequestFields,
    signature,
  });

  console.log(`Verdict   : ${result.verdict} (${result.agreementPct}, ${result.modelCount} models)`);
  if (result.onchain?.requesterSigned) {
    console.log(`Receipt   : #${result.onchain.attestationId} in ${result.onchain.registryAddress}`);
    console.log(`Requester : ${result.onchain.requester} (agent ID ${result.onchain.requesterAgentId})`);
    console.log(`Tx        : ${result.onchain.explorerUrl}`);
  } else {
    console.log("Onchain   :", JSON.stringify(result.onchain));
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
