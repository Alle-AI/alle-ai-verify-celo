# Alle-AI Verify on Celo

**Open Multi-Model AI Output Verification & Consensus Attestation Infrastructure for the Celo Agent Economy**  
Built by **Alle-AI LTD** ([alle-ai.com](https://alle-ai.com)) · Licensed under **MIT**

> **Status (4 Dec 2026).** Live on Celo mainnet. Hosted service: <https://verify.alle-ai.com>.
> `VerificationRegistry` is deployed and source-verified at
> [`0xcb33d73e8f301173187e29c8cbb3892a96612edf`](https://celoscan.io/address/0xcb33d73e8f301173187e29c8cbb3892a96612edf), the verifier is registered as
> ERC-8004 agent #10244, and six attestations produced by live model calls are anchored. All six are our
> own launch calls; there is no external usage yet. The earlier Celo Sepolia attestations `#0`-`#5` used a
> deterministic test evaluator and are kept only as test evidence of the contract flow.

---

## Use it in two minutes

Try it in the browser at <https://verify.alle-ai.com>, or call it. No key or account is needed, and it is free while in early access.

```bash
curl -X POST https://verify.alle-ai.com/v1/verify \
  -H "Content-Type: application/json" \
  -d '{"claim": "Pay invoice 118 for 12 USDm; daily cap is 25 USDm.", "context": {"agent": "my-bill-agent"}}'
```

The reply has `verdict` (AGREE, SPLIT or DISAGREE), `agreementBps`, each model's stance, and `onchain.explorerUrl`. Add `"anchorOnchain": false` for a verdict without a receipt. The public endpoint allows 5 checks a minute.

### A receipt that names your agent (requester-signed, registry v2)

Sign the request with the wallet that controls your ERC-8004 agent ID. `VerificationRegistryV2` checks the EIP-712 signature and checks the agent ID against Celo's ERC-8004 Identity Registry (`ownerOf` or `getAgentWallet`), so the receipt proves which agent asked. The attester cannot create such a receipt on a requester's behalf.

1. `POST /v1/request-typed-data` with `claim`, `requester` and `requesterAgentId` (0 if you have none).
2. Sign the returned `typedData` with that wallet.
3. `POST /v1/verify` with the same claim, the returned `verifyRequestFields` and `signature`.

A complete runnable example is in [`scripts/signed-request-example.mjs`](scripts/signed-request-example.mjs). Per-agent counts are public at `GET /v1/stats` and onchain through `stats()`, `getRequesters()` and `getRequesterAgentIds()`.

**Paying out on a receipt.** [`contracts/examples/ReceiptGatedEscrow.sol`](contracts/examples/ReceiptGatedEscrow.sol) is a small reference escrow: it pins one `attestationId`, checks `claimHash`, `requester` and `requesterAgentId` against its own record, accepts only the first matching receipt written after the deal opens (so asking again cannot change the outcome), and never reads "latest". Its passing and failing cases are at the end of [`test/VerificationRegistryV2.test.mjs`](test/VerificationRegistryV2.test.mjs). It is an unaudited example and is not deployed.

| | Address |
| :--- | :--- |
| Registry v2, Celo mainnet (source-verified on Blockscout) | [`0x29677f97a7471dde21a15ad2698fb1e18fb8666f`](https://celoscan.io/address/0x29677f97a7471dde21a15ad2698fb1e18fb8666f) |
| Registry v2, Celo Sepolia | [`0xc3a36f982c7cdb3a560816de93b325fa71b0d394`](https://celo-sepolia.blockscout.com/address/0xc3a36f982c7cdb3a560816de93b325fa71b0d394) |
| Registry v1, Celo mainnet (unsigned receipts) | [`0xcb33d73e8f301173187e29c8cbb3892a96612edf`](https://celoscan.io/address/0xcb33d73e8f301173187e29c8cbb3892a96612edf) |

Limits, stated plainly: the verdict is signed by one attester (Alle-AI), and models agreeing does not make a claim true.

## 1. What & Why

When autonomous AI agents execute trades, summarize research, or call external APIs, downstream agents and users face two critical trust problems:
1. **Single-Model Hallucination & Bias:** Did a single LLM hallucinate or misinterpret a critical constraint?
2. **Post-Hoc Tampering:** Was the agent's decision log or output altered after the fact?

**Alle-AI Verify** turns Alle-AI's core multi-model comparison engine (serving 35,000+ users and 30,000+ API installs) into open verification infrastructure anchored on **Celo**:
- Any agent, developer, or application calls `POST /v1/verify` with a claim, output, or structured decision rationale (such as an **Alle-Quant** autonomous trade journal entry).
- **Alle-AI Verify** asks several independent frontier models (currently Claude Sonnet 5.5, GPT-5.5 and Gemini 3.1 Pro, via the Alle-AI API) for a stance and confidence, calculates consensus in basis points (`0–10000`, where `10000 = 100.00%`), and assigns a verdict: `AGREE` (models support the claim), `DISAGREE` (models reject it) or `SPLIT` (no clear support or rejection, including when the models agree the claim cannot be determined). If fewer than two models return a usable answer, the call fails with HTTP 503 and nothing is attested.
- **Privacy by Design (Hashes Only):** Raw prompts, proprietary strategies, user data, and model outputs **never** touch the blockchain. Only deterministic `keccak256` hashes (`claimHash` and `resultHash`), consensus scores, model count, and the attester's ERC-8004 / Self Agent ID are anchored in the [`VerificationRegistry.sol`](./contracts/VerificationRegistry.sol) smart contract on Celo.

---

### Known limits

* **Agreement is not truth.** Models can agree and be wrong. A receipt is a second opinion with a tamper-evident record, not proof.
* **One attester.** Every verdict is signed by Alle-AI alone. A requester-signed (v2) receipt also proves who asked, but not that the verdict is right.
* **Prompt injection.** All models read the same claim text. The claim is sent in the user message under a `CLAIM` label, apart from the system prompt, which tells the models not to follow instructions inside it. That lowers the risk and does not remove it: a crafted claim could move all models the same way, and the agreement score would then measure the injection, not the claim. Do not let a receipt alone release funds on a claim written by an untrusted party.
* **"Latest" is not yours.** `getLatestVerificationByClaim(claimHash)` returns the newest receipt for a claim from any caller, signed or unsigned, so anyone who submits the same claim changes what it returns. A contract that pays out on a receipt should store the `attestationId` it agreed to and read that one with `getVerification(attestationId)`, then check the receipt's `claimHash`, `requester` and `requesterAgentId` against its own record. `getAttestationIdsByClaim` returns the whole list unpaginated and is meant for offchain reads.
* **Contract items for the next registry version** (from an outside review, 21 Dec 2026): a gas limit on the ERC-1271 `isValidSignature` call (the server now caps the transaction's gas instead), a latest-receipt lookup per claim and requester, `Ownable2Step`, and pagination for `getAttestationIdsByClaim`.
* **Model versions are not pinned.** The result hash commits to each model's name (for example `claude-sonnet-5-5`), not to a dated snapshot, because the Alle-AI API does not report one. The same name may be served by a newer snapshot later.
* **What the result hash does commit to:** the claim hash, the verdict, the agreement score, each model's name, stance, confidence and the hash of its raw output, and (from protocol `v1.1`) the rule that turned stances into the verdict. The same `rule` object is returned in the API response.

## 2. Live Onchain Deployments & Agent Identity

### Celo Mainnet (Chain ID: `42220`)
| Component | Address / ID | Verification Proof |
| :--- | :--- | :--- |
| **Self Agent ID (ERC-8004 + ZK Proof-of-Human)** | **Agent ID `#202`** | [Celoscan Mint Tx `0x2ec593a6...`](https://celoscan.io/tx/0x2ec593a6fecef15ecfedf9f85a8dea6c7c21ba9f9cbfa7a981e24407469a8ca9) · [Soulbound NFT `#202`](https://celoscan.io/nft/0xaC3DF9ABf80d0F5c020C06B04Cced27763355944/202) |
| **Live ERC-8004 / Self Agent Card** | `eip155:42220:0xaC3DF9ABf80d0F5c020C06B04Cced27763355944` (`#202`) | [`https://agent-api.self.xyz/api/cards/42220/202`](https://agent-api.self.xyz/api/cards/42220/202) |
| **Agent Owner Wallet** | `0x0339DCD1Af5c464Ff25195f015Ee0DCA161eB74A` | [View on Celoscan](https://celoscan.io/address/0x0339DCD1Af5c464Ff25195f015Ee0DCA161eB74A) |
| **Self Agent Signing Address** | `0x0Fa2A0B64Ea66Fe8153bAf1D88C3480aab55174D` | `isVerifiedAgent = true`, `isProofFresh = true` (Passport NFC ZK Proof) |
| **`VerificationRegistry` Smart Contract** | `0xcb33d73e8f301173187e29c8cbb3892a96612edf` | [Celoscan](https://celoscan.io/address/0xcb33d73e8f301173187e29c8cbb3892a96612edf) · [Verified source on Blockscout](https://celo.blockscout.com/address/0xcb33d73e8f301173187e29c8cbb3892a96612edf?tab=contract) · [Deploy Tx](https://celoscan.io/tx/0x7e543673f6f65a7205ad51d685f583039af7c981e452bc84ff98c4c844867528) |
| **Canonical ERC-8004 Identity** | **Agent ID `#10244`** (`0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`) | [Registration Tx](https://celoscan.io/tx/0x46e1fc2f7bf325d0b80e28d64335da5994ca19eecd2d73a4978142287d2fd8cf) · [Link Tx](https://celoscan.io/tx/0x9e84798a2d26687023f8269ae0a8e6e4d255a285848f0bada1842c7e9f614162) |
| **Attestation `#0`** | true fact, AGREE 99.70%, 3 models | [Tx `0x45544942...`](https://celoscan.io/tx/0x4554494247507fb97273a43da268bc3c99ad491164ba5df60a5fd583c51fd1a5) |
| **Attestation `#1`** | true fact, AGREE 97.90%, 3 models | [Tx `0x24d77201...`](https://celoscan.io/tx/0x24d772017abe10fc4e5ed8b278d967a8068b7ad5f0e95830808166f6bc368270) |
| **Attestation `#2`** | models did not agree, SPLIT 47.75%, 2 of 3 models returned a usable answer | [Tx `0xec0b03fc...`](https://celoscan.io/tx/0xec0b03fcffc0f2ef99a4516dddabd10bf83f9b33880709d65a886810fb000dc9) |
| **Attestation `#3`** | false claim, DISAGREE 99.60%, 3 models | [Tx `0x290d6450...`](https://celoscan.io/tx/0x290d64505d03b2fe794c96e9689b3b3a19f945a44cb18eac1f1d10fbb5f1f11a) |
| **Attestation `#4`** | risk check that breaks its own cap, DISAGREE 99.70%, 3 models | [Tx `0x546d0158...`](https://celoscan.io/tx/0x546d01584f139426e9ae35f792f0a4bb1666118cc605b500c1b470d82114f093) |
| **Attestation `#5`** | unknowable forecast, SPLIT 92.00%, 3 models | [Tx `0xf2b8967f...`](https://celoscan.io/tx/0xf2b8967f6ad710b4a8c9d52e601a6483fae23eda8fb263892078c2882e41e595) |

### Celo Sepolia Testnet (Chain ID: `11142220`) — test evidence
Attestations `#0`–`#5` used a deterministic test evaluator, not live models.
| Component | Address / ID | Verification Proof |
| :--- | :--- | :--- |
| **`VerificationRegistry` Smart Contract** | `0x31c2f9f8527e556d25ac6fd40d760c147c4a0e16` | [Verified Source (`exact_match`) on Blockscout](https://celo-sepolia.blockscout.com/address/0x31c2f9f8527e556d25ac6fd40d760c147c4a0e16) · [Sepolia Celoscan](https://sepolia.celoscan.io/address/0x31c2f9f8527e556d25ac6fd40d760c147c4a0e16) |
| **Canonical ERC-8004 Identity** | **Agent ID `#932`** (`0x8004A818BFB912233c491871b3d84c89A494BD9e`) | [Registration Tx `0x84c025e2...`](https://celo-sepolia.blockscout.com/tx/0x84c025e2c870d06d066c249d86679f3ed48142f6c4074ce07a3174ebf29006fb) · [Content-Addressed URI Tx `0x99bdec72...`](https://celo-sepolia.blockscout.com/tx/0x99bdec72223b5fe099c2c76ff870eb25e3de03c4b0b879a1f47b1fd40c15dfbc) |
| **ERC-8021 Attribution Tag** | `alle_ai_verify` (`0x616c6c65...80218021`) | Appended to every verification transaction via `@celo/attribution-tags` |
| **Attestation `#0` (`AGREE`, 97.15%)** | Test: fact-check path | [Tx `0x03691513...`](https://celo-sepolia.blockscout.com/tx/0x036915134faffe9793659c75252c8917722e79b979091a4975c40139b4d354a6) |
| **Attestation `#1` (`AGREE`, 97.15%)** | Test: structured journal payload | [Tx `0xc5d5aab1...`](https://celo-sepolia.blockscout.com/tx/0xc5d5aab1294481f883af91fb279a9fc35ecec112d0895f4ab72fae99f8d26a7b) |
| **Attestation `#2` (`SPLIT`, 30.13%)** | Test: split path | [Tx `0x9041fc4c...`](https://celo-sepolia.blockscout.com/tx/0x9041fc4c2d97c8d0c15227b29e85a0fa627885f1d336f9767949da513ea326f3) |
| **Attestation `#3` (`DISAGREE`, 98.20%)** | Test: rejection path | [Tx `0x9cae91b9...`](https://celo-sepolia.blockscout.com/tx/0x9cae91b9df173ce18d266571dad1f486f6c565805e62b72a03a734081464919e) |
| **Attestation `#4` (`AGREE`, 97.15%)** | Test: end-to-end `POST /v1/verify` HTTP call | [Tx `0xa15ad9e9...`](https://celo-sepolia.blockscout.com/tx/0xa15ad9e9f52879e35ba1458a2ae6e778df8d7fbcbd51ac8ffd2410ce43f1ce6b) |
| **Attestation `#5` (`AGREE`, 97.15%)** | Test: ERC-8021 tagged transaction | [Tx `0xfa124b60...`](https://celo-sepolia.blockscout.com/tx/0xfa124b60ea2e685b22a4ede37fa512a3aa7656d9299afcacc33a66daa402aa44) |

---

## 3. Architecture Diagram

```mermaid
flowchart LR
    subgraph Callers["Calling Agents & Apps"]
        AQ["Alle-Quant Copilot\n(Trade & Risk Journals)"]
        EA["External Celo Agents\n& dApps"]
    end

    subgraph VerifyService["Alle-AI Verify Service (Offchain)"]
        API["POST /v1/verify"]
        HASH["Canonical JSON &\nkeccak256 Privacy Hasher"]
        MM["Alle-AI Multi-Model Engine\n(Claude + GPT + Gemini)"]
        CONS["Consensus Calculator\n(AGREE / SPLIT / DISAGREE + Bps)"]
    end

    subgraph CeloChain["Celo Blockchain (42220 / 11142220)"]
        VR["VerificationRegistry.sol\n(Tamper-Proof Hash Receipts)"]
        ERC["ERC-8004 Identity Registry\n(Agent #932 / #202)"]
        SELF["SelfAgentRegistry\n(ZK Passport Proof-of-Human #202)"]
    end

    AQ -->|"Claim / Journal JSON"| API
    EA -->|"Claim / Output"| API
    API --> HASH
    API --> MM
    MM --> CONS
    HASH -->|"claimHash (bytes32)"| VR
    CONS -->|"resultHash, verdict, agreementBps"| VR
    ERC -.->|"attesterAgentId"| VR
    SELF -.->|"Sybil-Resistant Human Backing"| VR
```

---

## 4. Quick Start & How to Verify Every Claim Yourself

### Install & Run Tests
```bash
npm install
npm run compile
npm test
```

### Run Fresh Onchain Evidence Verification
Re-verifies live bytecode, Sourcify `exact_match` verification, onchain attestation counts, ERC-8004 ownership, and Celo Mainnet Self Agent ID `#202` directly from Celo RPCs:
```bash
npm run verify:evidence
# or:
bash verify_evidence.sh
```

### Start the Verification API & Public Proof Dashboard
```bash
npm start
# Open http://localhost:3001 for the Proof Page Dashboard
# Requires ALLE_AI_API_KEY in .env; without it /v1/verify returns 503.
```

---

## 5. API Reference

### `POST /v1/verify`
Evaluates a claim or structured agent payload across multiple AI models, computes agreement in basis points (`0–10000`), and anchors a hash-only receipt on Celo.

**Request:**
```bash
curl -X POST https://verify.alle-ai.com/v1/verify \
  -H "Content-Type: application/json" \
  -d '{
    "claim": {
      "agent": "Alle-Quant",
      "symbol": "CELO/USDm",
      "side": "LONG",
      "timeframe": "4h",
      "riskCapPassed": true,
      "rationale": "Multi-model breakout confirmation with strict 1.5% position cap."
    },
    "context": { "caller": "alle-quant" },
    "network": "sepolia",
    "anchorOnchain": true
  }'
```

The public endpoint is limited to 5 verifications per minute per caller and 200 per day. `models` is optional.

**Response (shape; values illustrative):**
```json
{
  "protocol": "alle-ai-verify-celo/v1.1",
  "rule": {
    "minModels": 2,
    "stanceWeightBps": 7000,
    "confidenceWeightBps": 3000,
    "agreeMinSupportRatio": 0.66,
    "agreeMinAgreementBps": 6000,
    "disagreeMinRejectRatio": 0.66
  },
  "claimHash": "0xa0a8a7e3df8f36c8cb12061e0f95fc373da32001f962878969c01ec2e6767164",
  "resultHash": "0x40b9e1c314d9c0b1cb665ed197f138543840a8c06a18e6a6fd089b9dde4f1d48",
  "verdict": "AGREE",
  "verdictCode": 0,
  "agreementBps": 9715,
  "agreementPct": "97.15%",
  "modelCount": 3,
  "onchain": {
    "anchored": true,
    "network": "sepolia",
    "chainId": 11142220,
    "registryAddress": "0x31c2f9f8527e556d25ac6fd40d760c147c4a0e16",
    "attestationId": 4,
    "attesterAddress": "0x0339DCD1Af5c464Ff25195f015Ee0DCA161eB74A",
    "attesterAgentId": 932,
    "txHash": "0xa15ad9e9f52879e35ba1458a2ae6e778df8d7fbcbd51ac8ffd2410ce43f1ce6b",
    "explorerUrl": "https://celo-sepolia.blockscout.com/tx/0xa15ad9e9f52879e35ba1458a2ae6e778df8d7fbcbd51ac8ffd2410ce43f1ce6b"
  }
}
```

### Other Endpoints
* `GET /v1/receipts?network=sepolia&limit=20` — Fetch recent onchain receipts directly from `VerificationRegistry`.
* `POST /v1/hash` — Compute the deterministic `keccak256` `claimHash` of any claim locally without storing data.
* `GET /agent.json` — ERC-8004 agent registration manifest.
* `GET /.well-known/agent-card.json` — A2A machine-readable agent discovery card.
* `GET /health` — Service health and Celo registry status.
