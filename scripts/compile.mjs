#!/usr/bin/env node
/**
 * Solidity Compiler Script (`scripts/compile.mjs`)
 * Compiles the contracts below using `solc` 0.8.28 and OpenZeppelin 5.6.1.
 * For each contract it writes:
 *  - `artifacts/<Name>.json` (ABI, bytecode, deployedBytecode, metadata)
 *  - `artifacts/<Name>.standard-input.json` (Standard JSON Input for Blockscout/Celoscan/Sourcify verification)
 * Each contract is compiled on its own so its Standard JSON Input holds only the sources it needs.
 */

import fs from "node:fs";
import path from "node:path";
import solc from "solc";

const ROOT = process.cwd();
const ARTIFACTS_DIR = path.join(ROOT, "artifacts");

// `contracts/test/*` are mocks used only by the in-memory EVM tests. They are never deployed.
// V1 keeps `paris` so its artifact matches the bytecode already deployed and verified on Celo.
// V2 needs `cancun`: OpenZeppelin 5.6.1's SignatureChecker uses MCOPY, which Celo (an OP Stack L2) supports.
const TARGETS = [
  { source: "contracts/VerificationRegistry.sol", names: ["VerificationRegistry"], evmVersion: "paris" },
  {
    source: "contracts/VerificationRegistryV2.sol",
    names: ["VerificationRegistryV2"],
    evmVersion: "cancun",
  },
  {
    // Reference example for integrators. Tested here, never deployed by us.
    source: "contracts/examples/ReceiptGatedEscrow.sol",
    names: ["ReceiptGatedEscrow"],
    evmVersion: "cancun",
  },
  {
    source: "contracts/test/MockIdentityRegistry.sol",
    names: ["MockIdentityRegistry", "HostileIdentityRegistry"],
    evmVersion: "cancun",
  },
  {
    source: "contracts/test/MockERC1271Wallet.sol",
    names: ["MockERC1271Wallet"],
    evmVersion: "cancun",
  },
];

function compileTarget({ source: CONTRACT_REL_PATH, names, evmVersion }) {
  const CONTRACT_FULL_PATH = path.join(ROOT, CONTRACT_REL_PATH);

  function findImports(importPath) {
    try {
      let resolvedPath;
      if (importPath.startsWith("@openzeppelin/")) {
        resolvedPath = path.join(ROOT, "node_modules", importPath);
      } else {
        resolvedPath = path.resolve(path.dirname(CONTRACT_FULL_PATH), importPath);
      }
      return { contents: fs.readFileSync(resolvedPath, "utf8") };
    } catch (err) {
      return { error: `File not found: ${importPath} (${err.message})` };
    }
  }

  // Collect all imported sources recursively so Standard JSON Input is self-contained for explorer verification
  const sources = {};
  function collectSources(sourceKey, fullPath) {
    if (sources[sourceKey]) return;
    const content = fs.readFileSync(fullPath, "utf8");
    sources[sourceKey] = { content };

    const importRegex = /import\s+(?:.*?\s+from\s+)?["']([^"']+)["'];/g;
    let match;
    while ((match = importRegex.exec(content)) !== null) {
      const imp = match[1];
      let impKey;
      let impFull;
      if (imp.startsWith("@openzeppelin/")) {
        impKey = imp;
        impFull = path.join(ROOT, "node_modules", imp);
      } else {
        impFull = path.resolve(path.dirname(fullPath), imp);
        impKey = path
          .relative(ROOT, impFull)
          .replace(/\\/g, "/")
          .replace(/^node_modules\//, "");
      }
      collectSources(impKey, impFull);
    }
  }

  collectSources(CONTRACT_REL_PATH, CONTRACT_FULL_PATH);

  const standardInput = {
    language: "Solidity",
    sources,
    settings: {
      evmVersion,
      optimizer: {
        enabled: true,
        runs: 200,
      },
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode", "evm.deployedBytecode", "metadata"],
        },
      },
    },
  };

  console.log(`Compiling ${CONTRACT_REL_PATH} with solc ${solc.version()}...`);
  const output = JSON.parse(solc.compile(JSON.stringify(standardInput), { import: findImports }));

  if (output.errors) {
    let hasFatal = false;
    for (const err of output.errors) {
      if (err.severity === "error") {
        console.error(err.formattedMessage);
        hasFatal = true;
      } else {
        console.warn(err.formattedMessage);
      }
    }
    if (hasFatal) process.exit(1);
  }

  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

  for (const name of names) {
    const contractOutput = output.contracts[CONTRACT_REL_PATH]?.[name];
    if (!contractOutput) {
      console.error(`Failed to locate ${name} in compiler output.`);
      process.exit(1);
    }

    const artifact = {
      contractName: name,
      sourceName: CONTRACT_REL_PATH,
      compilerVersion: `v${solc.version().replace(/\.Emscripten\.clang$/, "")}`,
      abi: contractOutput.abi,
      bytecode: `0x${contractOutput.evm.bytecode.object}`,
      deployedBytecode: `0x${contractOutput.evm.deployedBytecode.object}`,
      metadata: contractOutput.metadata,
    };

    fs.writeFileSync(path.join(ARTIFACTS_DIR, `${name}.json`), JSON.stringify(artifact, null, 2));
    fs.writeFileSync(
      path.join(ARTIFACTS_DIR, `${name}.standard-input.json`),
      JSON.stringify(standardInput, null, 2)
    );

    console.log(
      `Compilation SUCCEEDED -> artifacts/${name}.json (bytecode: ${artifact.bytecode.length} hex chars, ` +
        `deployed size: ${(artifact.deployedBytecode.length - 2) / 2} bytes)`
    );
  }
}

for (const target of TARGETS) compileTarget(target);
