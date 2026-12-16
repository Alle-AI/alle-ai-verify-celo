#!/usr/bin/env node
/**
 * Deploy & Auto-Verify `VerificationRegistryV2` on Celo Sepolia or Celo Mainnet (`scripts/deploy-v2.mjs`)
 *
 * V2 adds requester-signed receipts. It is a NEW contract: the V1 registry is not touched and keeps working.
 *
 * 1. Deploys `VerificationRegistryV2` from the Deployer Wallet (`DEPLOYER_PRIVATE_KEY`) with
 *    `initialOwner = DEPLOYER_ADDRESS`, `initialAttester = AGENT_ADDRESS`, the attester's ERC-8004
 *    agent ID, and Celo's ERC-8004 Identity Registry for the chosen network.
 * 2. Submits Standard JSON Input to Blockscout & Sourcify so the source is publicly verified.
 * 3. Saves the address to `.env` as `SEPOLIA_VERIFICATION_REGISTRY_V2` / `MAINNET_VERIFICATION_REGISTRY_V2`.
 *
 * Usage: node scripts/deploy-v2.mjs --network sepolia
 *        node scripts/deploy-v2.mjs --network mainnet --yes-i-approve-mainnet
 * Unlike `deploy.mjs`, this script never moves CELO between wallets.
 */

import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  encodeAbiParameters,
  encodeDeployData,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo, celoSepolia } from "viem/chains";

dotenv.config();

const ROOT = process.cwd();
const ENV_PATH = path.join(ROOT, ".env");
const ARTIFACT_PATH = path.join(ROOT, "artifacts", "VerificationRegistryV2.json");
const STD_INPUT_PATH = path.join(ROOT, "artifacts", "VerificationRegistryV2.standard-input.json");

const args = process.argv.slice(2);
const networkIdx = args.indexOf("--network");
const networkName = networkIdx !== -1 ? args[networkIdx + 1] : "sepolia";

if (!["sepolia", "mainnet"].includes(networkName)) {
  console.error(`Invalid --network "${networkName}". Use "sepolia" or "mainnet".`);
  process.exit(1);
}

if (networkName === "mainnet" && !args.includes("--yes-i-approve-mainnet")) {
  console.error(
    "[SAFETY GATE] Refusing to broadcast to Celo Mainnet without explicit --yes-i-approve-mainnet flag."
  );
  process.exit(1);
}

const isMainnet = networkName === "mainnet";
const chain = isMainnet ? celo : celoSepolia;
const rpcUrl = isMainnet
  ? process.env.CELO_MAINNET_RPC_URL || "https://forno.celo.org"
  : process.env.CELO_SEPOLIA_RPC_URL || "https://forno.celo-sepolia.celo-testnet.org";
const blockscoutApi = isMainnet
  ? "https://celo.blockscout.com/api"
  : "https://celo-sepolia.blockscout.com/api";
const explorerBase = isMainnet ? "https://celoscan.io" : "https://celo-sepolia.blockscout.com";
// Celo's ERC-8004 Identity Registry (ERC-721 agent identities)
const identityRegistry = isMainnet
  ? "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"
  : "0x8004A818BFB912233c491871b3d84c89A494BD9e";

function upsertEnvVar(key, value) {
  let content = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, "utf8") : "";
  const regex = new RegExp(`^${key}=.*$`, "m");
  if (regex.test(content)) {
    content = content.replace(regex, `${key}=${value}`);
  } else {
    content = `${content.trimEnd()}\n${key}=${value}\n`;
  }
  fs.writeFileSync(ENV_PATH, content, { mode: 0o600 });
}

async function verifyOnExplorer(contractAddress, artifact, stdInputStr, constructorArgsHex) {
  console.log(`\nSubmitting source verification to Blockscout (${blockscoutApi})...`);
  try {
    const form = new FormData();
    form.append("module", "contract");
    form.append("action", "verifysourcecode");
    form.append("contractaddress", contractAddress);
    form.append("codeformat", "solidity-standard-json-input");
    form.append("contractname", `${artifact.sourceName}:${artifact.contractName}`);
    form.append("compilerversion", artifact.compilerVersion);
    form.append("sourceCode", stdInputStr);
    form.append("constructorArguements", constructorArgsHex.replace(/^0x/, ""));

    const res = await fetch(blockscoutApi, { method: "POST", body: form });
    const data = await res.json();
    console.log("Blockscout verification response:", JSON.stringify(data));
  } catch (err) {
    console.warn("Blockscout verification notice:", err.message);
  }

  console.log(`Submitting source verification to Sourcify (chainId=${chain.id})...`);
  try {
    const stdInput = JSON.parse(stdInputStr);
    const files = { "metadata.json": artifact.metadata };
    for (const [k, v] of Object.entries(stdInput.sources)) {
      files[k] = v.content;
    }
    const res = await fetch("https://sourcify.dev/server/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: contractAddress, chain: String(chain.id), files }),
    });
    const text = await res.text();
    console.log(`Sourcify status ${res.status}:`, text.slice(0, 300));
  } catch (err) {
    console.warn("Sourcify verification notice:", err.message);
  }
}

async function main() {
  if (!fs.existsSync(ARTIFACT_PATH)) {
    console.error("Artifact missing. Run `npm run compile` first.");
    process.exit(1);
  }

  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY;
  const agentAddress = process.env.AGENT_ADDRESS;
  if (!deployerKey || !agentAddress) {
    console.error("DEPLOYER_PRIVATE_KEY or AGENT_ADDRESS missing in .env.");
    process.exit(1);
  }

  const deployerAccount = privateKeyToAccount(deployerKey);
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
  const walletClient = createWalletClient({
    account: deployerAccount,
    chain,
    transport: http(rpcUrl),
  });

  const [deployerBal, agentBal, registryCode] = await Promise.all([
    publicClient.getBalance({ address: deployerAccount.address }),
    publicClient.getBalance({ address: agentAddress }),
    publicClient.getCode({ address: identityRegistry }),
  ]);

  console.log(`=== Deploying VerificationRegistryV2 to ${chain.name} (Chain ID: ${chain.id}) ===`);
  console.log(`Deployer Address  : ${deployerAccount.address} (Balance: ${formatEther(deployerBal)} CELO)`);
  console.log(`Agent Address     : ${agentAddress} (Balance: ${formatEther(agentBal)} CELO)`);
  console.log(`Identity Registry : ${identityRegistry}`);

  if (!registryCode || registryCode === "0x") {
    console.error(`\n[BLOCKED] No contract found at the ERC-8004 Identity Registry address on ${chain.name}.`);
    process.exit(1);
  }

  const artifact = JSON.parse(fs.readFileSync(ARTIFACT_PATH, "utf8"));
  const stdInputStr = fs.readFileSync(STD_INPUT_PATH, "utf8");

  const initialAgentId = BigInt(
    (isMainnet ? process.env.MAINNET_ERC8004_AGENT_ID : process.env.SEPOLIA_ERC8004_AGENT_ID) || "0"
  );
  const constructorArgs = [deployerAccount.address, agentAddress, initialAgentId, identityRegistry];

  const [gasEstimate, gasPrice] = await Promise.all([
    publicClient.estimateGas({
      account: deployerAccount.address,
      data: encodeDeployData({
        abi: artifact.abi,
        bytecode: artifact.bytecode,
        args: constructorArgs,
      }),
    }),
    publicClient.getGasPrice(),
  ]);
  const estimatedCost = gasEstimate * gasPrice;
  console.log(`Estimated deploy  : ${gasEstimate} gas (~${formatEther(estimatedCost)} CELO)`);

  if (deployerBal < (estimatedCost * 12n) / 10n) {
    console.error(
      `\n[BLOCKED] Deployer wallet ${deployerAccount.address} does not hold enough CELO on ${chain.name} ` +
        `for this deployment. Please fund it first.`
    );
    process.exit(1);
  }

  console.log(`\nBroadcasting VerificationRegistryV2 deployment transaction...`);
  const deployHash = await walletClient.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args: constructorArgs,
  });

  console.log(`Deployment tx hash: ${deployHash}`);
  console.log(`Explorer          : ${explorerBase}/tx/${deployHash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
  if (receipt.status !== "success") {
    console.error("Deployment transaction reverted.");
    process.exit(1);
  }
  const contractAddress = receipt.contractAddress;

  console.log(
    `VerificationRegistryV2 deployed at: ${contractAddress} (Block: ${receipt.blockNumber}, gas used: ${receipt.gasUsed})`
  );

  const envKey = isMainnet ? "MAINNET_VERIFICATION_REGISTRY_V2" : "SEPOLIA_VERIFICATION_REGISTRY_V2";
  upsertEnvVar(envKey, contractAddress);
  console.log(`Updated .env -> ${envKey}=${contractAddress}`);

  const constructorArgsHex = encodeAbiParameters(
    [
      { type: "address", name: "initialOwner" },
      { type: "address", name: "initialAttester" },
      { type: "uint256", name: "initialAgentId" },
      { type: "address", name: "identityRegistry_" },
    ],
    constructorArgs
  );

  await verifyOnExplorer(contractAddress, artifact, stdInputStr, constructorArgsHex);
}

main().catch((err) => {
  console.error("Deployment failed:", err.shortMessage || err.message);
  process.exit(1);
});
