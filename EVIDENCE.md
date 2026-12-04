# Evidence Ledger (`EVIDENCE.md`)

This ledger is the single source of truth for **Alle-AI Verify on Celo** (Prezenti Season 3 Frontier Pool application).

## Tier Definitions & Rules
* **LIVE**: On Celo Mainnet (`42220`) or live public infrastructure, with a Celoscan/Blockscout link or a deterministic command anyone can run to confirm.
* **TESTNET**: Verified working on Celo Sepolia (`11142220`) only, with explorer links and commands.
* **LOCAL**: Verified working on the development machine (tests pass, scripts run).
* **NOT BUILT**: Planned or in progress; zero unproven claims may be stated as fact in the grant application.

---

## Ledger

| Claim | Tier | Proof (link/hash/command) | Re-verified when |
| :--- | :--- | :--- | :--- |
| Celo Mainnet RPC (`42220`) & Canonical ERC-8004 Identity Registry (`0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`) exist onchain | **LIVE** | [Celoscan](https://celoscan.io/address/0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) / `node scripts/verify_evidence.mjs` | 2026-11-12T23:36Z |
| Celo Mainnet Self Agent Registry (`0xaC3DF9ABf80d0F5c020C06B04Cced27763355944`) exists onchain | **LIVE** | [Celoscan](https://celoscan.io/address/0xaC3DF9ABf80d0F5c020C06B04Cced27763355944) / `node scripts/verify_evidence.mjs` | 2026-11-12T23:36Z |
| Celo Sepolia RPC (`11142220`), ERC-8004 Identity Registry (`0x8004A818BFB912233c491871b3d84c89A494BD9e`), and Self Agent Registry (`0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379`) exist onchain | **TESTNET** | [Sepolia Blockscout](https://celo-sepolia.blockscout.com/address/0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379) / `node scripts/verify_evidence.mjs` | 2026-11-12T23:36Z |
| Repository structure, MIT License, `.gitignore`, and automated secret scanner (`scripts/secret-scan.mjs`) active | **LOCAL** | `npm run secret:scan` | 2026-11-12T23:36Z |
| Isolated Deployer (`0xeb2E09B10C4f1dcA08CDc58a39c182c932102134`) & Agent (`0x0339DCD1Af5c464Ff25195f015Ee0DCA161eB74A`) wallets generated locally (keys stored only in gitignored `.env`) | **LOCAL** | `npm run verify:evidence` | 2026-11-12T23:43Z |
| `VerificationRegistry.sol` smart contract written & unit-tested (access control, events, hash-only privacy, attester rotation, edge cases) + consensus engine (`17/17` tests passing; model replies supplied by a fake API in tests) | **LOCAL** | `npm test` | 2026-11-13T00:34Z |
| `VerificationRegistry` deployed & source-verified on Celo Sepolia (`11142220`) at `0x31c2f9f8527e556d25ac6fd40d760c147c4a0e16` with 6 test attestations (`#0`–`#5`) produced by a deterministic test evaluator, not live model calls | **TESTNET** | [Contract on Blockscout](https://celo-sepolia.blockscout.com/address/0x31c2f9f8527e556d25ac6fd40d760c147c4a0e16) / [Tx #0](https://celo-sepolia.blockscout.com/tx/0x036915134faffe9793659c75252c8917722e79b979091a4975c40139b4d354a6) / [Tx #1](https://celo-sepolia.blockscout.com/tx/0xc5d5aab1294481f883af91fb279a9fc35ecec112d0895f4ab72fae99f8d26a7b) / [Tx #2](https://celo-sepolia.blockscout.com/tx/0x9041fc4c2d97c8d0c15227b29e85a0fa627885f1d336f9767949da513ea326f3) / [Tx #3](https://celo-sepolia.blockscout.com/tx/0x9cae91b9df173ce18d266571dad1f486f6c565805e62b72a03a734081464919e) / [Tx #4](https://celo-sepolia.blockscout.com/tx/0xa15ad9e9f52879e35ba1458a2ae6e778df8d7fbcbd51ac8ffd2410ce43f1ce6b) / [Tx #5 (ERC-8021)](https://celo-sepolia.blockscout.com/tx/0xfa124b60ea2e685b22a4ede37fa512a3aa7656d9299afcacc33a66daa402aa44) | 2026-11-13T13:38Z |
| Alle-AI Verifier registered on Celo Sepolia via ERC-8004 (`agentId = 932`) with Celopedia-compliant `services` schema & content-addressed `data:application/json;base64,...` URI | **TESTNET** | [Registration Tx](https://celo-sepolia.blockscout.com/tx/0x84c025e2c870d06d066c249d86679f3ed48142f6c4074ce07a3174ebf29006fb) / [Content-Addressed URI Tx](https://celo-sepolia.blockscout.com/tx/0x99bdec72223b5fe099c2c76ff870eb25e3de03c4b0b879a1f47b1fd40c15dfbc) | 2026-11-13T13:38Z |
| Celopedia (`celo-org/celopedia-skills`) installed in `.agents/skills/celopedia-skill` & `.claude/skills/celopedia-skill`, and Celo ERC-8021 Attribution Tags (`@celo/attribution-tags`, code `alle_ai_verify`) active and verified onchain | **TESTNET** | [ERC-8021 Tagged Attestation #5 Tx](https://celo-sepolia.blockscout.com/tx/0xfa124b60ea2e685b22a4ede37fa512a3aa7656d9299afcacc33a66daa402aa44) / `npm run verify:evidence` | 2026-11-13T13:38Z |
| Alle-AI Verifier registered on Celo Sepolia via Self Agent ID (mock passport) | **NOT BUILT** | — | — |
| `POST /v1/verify` HTTP-to-chain anchoring flow working end-to-end on Celo Sepolia with the test evaluator (`attestationId = #4`) | **TESTNET** | [E2E Tx #4 on Blockscout](https://celo-sepolia.blockscout.com/tx/0xa15ad9e9f52879e35ba1458a2ae6e778df8d7fbcbd51ac8ffd2410ce43f1ce6b) / `node scripts/e2e-verify-call.mjs --network sepolia` | 2026-11-13T01:54Z |
| `VerificationRegistry` deployed & source-verified on Celo Mainnet (`42220`) | **NOT BUILT** | — | — |
| Alle-AI Verifier registered on Celo Mainnet via ERC-8004 (`0x8004A169...`) | **NOT BUILT** | — | — |
| Alle-AI Verifier registered on Celo Mainnet via Self Agent ID (`0xaC3DF9AB...`) with human NFC passport proof (`agentId = #202`, `owner = 0x0339DCD1Af5c464Ff25195f015Ee0DCA161eB74A`, `isVerifiedAgent = true`) | **LIVE** | [Celoscan Tx `0x2ec593a6...`](https://celoscan.io/tx/0x2ec593a6fecef15ecfedf9f85a8dea6c7c21ba9f9cbfa7a981e24407469a8ca9) / [NFT #202 on Celoscan](https://celoscan.io/nft/0xaC3DF9ABf80d0F5c020C06B04Cced27763355944/202) / `npm run verify:evidence` | 2026-11-13T03:03Z |
| Genuine onchain verification transactions recorded on Celo Mainnet `VerificationRegistry` | **NOT BUILT** | — | — |
| Public read-only Proof Page (`public/index.html`) + machine-readable Agent Card (`public/.well-known/agent-card.json` & ERC-8004 `public/agent.json`) + `README.md`, `DEMO_SCRIPT.md`, `REPORT.md`, and `APPLICATION_ANSWERS.md` built & tested | **LOCAL** | `npm test` & `npm start` | 2026-11-13T03:23Z |
| Engine calls real models via the Alle-AI API (Claude Sonnet 5.5, GPT-5.5, Gemini 3.1 Pro) and refuses to attest if fewer than 2 answer; no offline fallback | **LIVE** | `curl -X POST https://verify.alle-ai.com/v1/verify -H "content-type: application/json" -d '{"claim":"Celo mainnet chain ID is 42220.","anchorOnchain":false}'` | 2026-12-03 |
| Hosted service with HTTPS at `https://verify.alle-ai.com` (currently pointed at Celo Sepolia) | **LIVE** | `curl https://verify.alle-ai.com/health` | 2026-12-03 |
| Alle-Quant sends journal entries through Verify | **NOT BUILT** | — | — |
| MCP server, SDKs, x402 payments, `anchor_on_celo` option in the Alle-AI API | **NOT BUILT** | — | — |
| First attestation produced by live model calls through the hosted service (Sepolia `#6`, `AGREE`, 3 models) | **TESTNET** | [Tx `0xc226d774...`](https://celo-sepolia.blockscout.com/tx/0xc226d774f640e5ce87c88abf730355425dab7dfcb4cea6781868ec7c7d1d2e0f) / `node scripts/attest-via-api.mjs --network sepolia --limit 1` | 2026-12-04 |
