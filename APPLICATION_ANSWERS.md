# Prezenti Frontier Pool — Application Answers

Form: <https://frontier.prezenti.xyz/>

**Status: DRAFT v3 (4 Dec 2026) — mainnet is live; a few items still need Dickson.** Revised after Edidiong's review (1 Dec 2026).
Every `[TODO: …]` must be replaced with a real link or number before submission. Nothing in
this file may claim something that is not live and checkable. The open items are listed at
the bottom.

---

## 1. Short fields

| Field | Answer |
| :--- | :--- |
| Product name | Alle-AI Verify |
| Team name | Alle-AI LTD |
| Website | https://alle-ai.com |
| X handle | https://x.com/alle_ai |
| KarmaGAP profile | `[TODO: real project URL from gap.karmahq.xyz]` |
| GitHub | https://github.com/Alle-AI/alle-ai-verify-celo |
| Fully open source | Yes (MIT) |
| Deployed on Celo mainnet | On Celo mainnet |
| Tech category | AI |
| Lead applicant (KYC) | Dickson Agyei |
| Email | dickson@alle-ai.com |
| Country of registration | United Kingdom (Alle-AI LTD) |
| Logo | `public/logo.png` |
| Grant L2 Delivery Address | `0x2eAC86dc25204f110e84f4729759E7Bb142961CF` `[TODO: Dickson to re-confirm this is the payout wallet]` |
| Who have you worked with in Celo | None of the above |
| Agree to policies | Yes |

**ERC-8004 registration**

> Celo mainnet, canonical ERC-8004 Identity Registry `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`: Agent ID #10244, registration tx https://celoscan.io/tx/0x46e1fc2f7bf325d0b80e28d64335da5994ca19eecd2d73a4978142287d2fd8cf

**Self Agent ID**

> Yes. Self Agent ID #202 on Celo mainnet (`SelfAgentRegistry` `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944`), owned by our verifier agent wallet `0x0339DCD1Af5c464Ff25195f015Ee0DCA161eB74A`. Mint tx: https://celoscan.io/tx/0x2ec593a6fecef15ecfedf9f85a8dea6c7c21ba9f9cbfa7a981e24407469a8ca9

---

## 2. Long-form answers

### Describe your project

Alle-AI Verify is an open verification layer for AI agents on Celo. An agent sends a claim, an output, or the reasoning behind a decision to our `/v1/verify` endpoint. We put it in front of several independent frontier models, each of which returns a stance (support, uncertain, reject) and a confidence. We score how strongly they agree, from 0 to 10,000 basis points, and write a receipt to our `VerificationRegistry` contract on Celo.

The receipt holds only hashes: a `keccak256` hash of the claim and a hash of the full multi-model result, plus the verdict, the agreement score, the number of models and our agent ID. No prompt, strategy or model output goes onchain. Anyone holding the original claim can hash it and confirm on Celo that it was cross-checked, by which agent, with what result, and when.

Running several models side by side is what Alle-AI has done since March 2023. Verify takes that product and gives agents a tamper-evident record of it.

We are requesting **15,000 USDm**. The breakdown is under "Additional information".

### Infrastructure focus

Alle-AI Verify has no end-user interface of its own. It is a service and a contract that other agents and apps call:

- `POST /v1/verify` runs the multi-model check and anchors the receipt.
- `POST /v1/hash` returns the canonical claim hash so a caller can check a receipt independently.
- `VerificationRegistry` exposes free read methods (`getVerification`, `getLatestVerificationByClaim`, `getRecentVerifications`) that any contract or agent on Celo can call without permission.
- An ERC-8004 registration file and an A2A agent card describe the service to other agents.

A builder who needs an agent's output checked before a high-stakes action would otherwise have to integrate several model vendors and write their own attestation contract. With Verify it is one request.

### Verifiable onchain activity

**Celo mainnet**

- `VerificationRegistry`, deployed 4 Dec 2026 and source-verified (exact match on Sourcify, verified on Blockscout): https://celoscan.io/address/0xcb33d73e8f301173187e29c8cbb3892a96612edf (source: https://celo.blockscout.com/address/0xcb33d73e8f301173187e29c8cbb3892a96612edf?tab=contract)
- 6 ERC-8021-tagged attestations (attribution code `alle_ai_verify`), each produced by live model calls through the hosted service. These are our own launch verifications, not external usage, and none came from Alle-Quant yet:
  - #0 (true fact, AGREE 99.70%, 3 models): https://celoscan.io/tx/0x4554494247507fb97273a43da268bc3c99ad491164ba5df60a5fd583c51fd1a5
  - #1 (true fact, AGREE 97.90%, 3 models): https://celoscan.io/tx/0x24d772017abe10fc4e5ed8b278d967a8068b7ad5f0e95830808166f6bc368270
  - #2 (models did not agree, SPLIT 47.75%, 2 of 3 models returned a usable answer): https://celoscan.io/tx/0xec0b03fcffc0f2ef99a4516dddabd10bf83f9b33880709d65a886810fb000dc9
  - #3 (false claim, DISAGREE 99.60%, 3 models): https://celoscan.io/tx/0x290d64505d03b2fe794c96e9689b3b3a19f945a44cb18eac1f1d10fbb5f1f11a
  - #4 (risk check that breaks its own cap, DISAGREE 99.70%, 3 models): https://celoscan.io/tx/0x546d01584f139426e9ae35f792f0a4bb1666118cc605b500c1b470d82114f093
  - #5 (unknowable forecast, SPLIT 92.00%, 3 models): https://celoscan.io/tx/0xf2b8967f6ad710b4a8c9d52e601a6483fae23eda8fb263892078c2882e41e595
- Canonical ERC-8004 registration, Agent ID #10244: https://celoscan.io/tx/0x46e1fc2f7bf325d0b80e28d64335da5994ca19eecd2d73a4978142287d2fd8cf (linked to the contract: https://celoscan.io/tx/0x9e84798a2d26687023f8269ae0a8e6e4d255a285848f0bada1842c7e9f614162)
- Self Agent ID #202: https://celoscan.io/tx/0x2ec593a6fecef15ecfedf9f85a8dea6c7c21ba9f9cbfa7a981e24407469a8ca9

**Earlier test evidence (Celo Sepolia, not mainnet usage)**

Before mainnet we proved the contract and anchoring flow on Celo Sepolia: `VerificationRegistry` at `0x31c2f9f8527e556d25ac6fd40d760c147c4a0e16` (source-verified), ERC-8004 registration #932, and 6 attestations. Those 6 used a deterministic test evaluator to exercise each verdict path, not live model calls, so we count them as tests of the plumbing only.
https://celo-sepolia.blockscout.com/address/0x31c2f9f8527e556d25ac6fd40d760c147c4a0e16

We are early. The mainnet numbers above are small, they are all our own calls, and we would rather show them as they are.

### Demo

- Hosted proof page and API, running against Celo mainnet: https://verify.alle-ai.com
- Walkthrough video: `[TODO: Loom/YouTube link]`
- Source: https://github.com/Alle-AI/alle-ai-verify-celo

### How do you plan on getting agents to use your product, and what does the activation path look like for the first 10 to 100 users?

The first user is our own agent. Alle-Quant, our AI trading copilot, opened a 200-user closed beta in May 2026 and converted its first paying subscriber on 29 October 2026. Alle-Quant is not yet connected to Verify. Wiring its pre-trade risk checks into Verify is our first integration, and we will not count it until those receipts are on mainnet. `[TODO: Dickson to confirm this is accurate]`

From there, three steps take us to the first 10 and then 100:

1. **Alle-AI's existing developers.** The Alle-AI API has 30,000+ installs. We will add an `anchor_on_celo` option to multi-model calls, so a developer already using us can get a Celo receipt without touching a wallet. This is not built yet; it is part of milestone 2.
2. **SDKs.** TypeScript and Python packages that wrap `/v1/verify` in one function call, plus an MCP server so agent frameworks can call it as a tool. Milestone 2.
3. **Direct outreach to Celo agent builders.** We have no external Celo integrations today. `[TODO: name anyone who has asked to try it; if nobody, keep the previous sentence.]` In the first 30 days after mainnet launch we will contact the teams already building agent infrastructure on Celo, starting with the other Frontier projects listed on prezenti.xyz (AbaPay Rails, vet402, Altana), agents registered in Celo's ERC-8004 registry, and builders in the Celo and Self developer channels, and offer each a free integration done with them. Target: 5 external teams with a working call by the end of month 2.

### What is your distribution strategy, and what examples can you point to where you have actually done it?

Our strategy is open-source developer tooling first, then agent-to-agent discovery.

We have done the first part before. When Anthropic released the Claude API there was no PHP SDK, so I wrote and open-sourced one (`github.com/Alle-AI/anthropic-api-php`). It became a common way for PHP developers to reach Claude and brought developers to Alle-AI with no paid sales. Alle-AI has since grown to 35,000+ users and 30,000+ API installs. We have also sold and deployed software to institutions in Ghana: Spiritan University, schools reached through COPSIG with Alle-SMP, and an appraisal system for the Ghana TVET Service. None of that is Celo traction, and we are not presenting it as such. It is evidence that we can get developers to adopt a library.

For agents, the bottleneck you describe is real: an agent cannot use what it cannot find and parse. Verify is registered under Self Agent ID #202 and publishes an ERC-8004 registration file and an A2A agent card. Receipts also spread the service on their own. When agent A passes a result to agent B along with an attestation ID, B has to read our contract to check it, and the `Attested` event tells B which agent produced it and where to call it.

### Clear contribution to the ecosystem

ERC-8004 and Self Agent ID tell you who an agent is. They do not tell you whether what it just said is sound, or whether its reasoning log was edited after something went wrong. Verify adds that piece: a second opinion from several independent models, with a record on Celo that cannot be changed afterwards.

For Celo this means every verification is a mainnet transaction carrying an ERC-8021 attribution tag, tied to the agent identity standards Celo already backs. Once pay-per-verification over x402 is live (milestone 2), each call also settles a stablecoin micropayment on Celo.

### Technical credibility

Alle-AI LTD is two technical founders who have worked together since March 2023. I am Dickson Agyei, CEO. I hold a first-class BSc in Petroleum Engineering from KNUST, taught myself software engineering, wrote the first open-source PHP library for the Claude API, and built Alle-AI's multi-model engine, which has 35,000+ users, 30,000+ API installs and $9,000+ in Stripe subscription revenue. I also write most of Alle-Quant's backend. My co-founder Clinton is a full-stack engineer who leads our frontend and developer workbench.

Design choices in Verify:

- Model calls stay offchain, where three frontier models can be queried in parallel. Only fixed-size hashes and small integers go onchain, so a receipt costs well under a cent.
- The service refuses to attest if fewer than two models return a usable verdict. It never substitutes a default.
- The contract separates the owner from the attester wallet, so a compromised hot key can be rotated without redeploying.
- The contract has a unit-test suite and has had an internal adversarial review. It has not had an external audit, and it does not hold funds.

Known limit: receipts are signed by a single attester, us. A caller is trusting that we ran the models we say we ran. The result hash commits to each model's output so we can be challenged, and multi-attester support is on the roadmap after this grant.

### Additional information

**Ask and use of funds: 15,000 USDm over 4 months**

| When | Deliverable | Amount |
| :--- | :--- | :--- |
| On contract (20%) | Mainnet hardening: hosted service with monitoring, rate limiting, public docs | 3,000 |
| Months 2–3 | TypeScript and Python SDKs, MCP server, x402 pay-per-verification | 7,000 |
| Month 4 | External integrations and 1,000 attributed mainnet receipts | 5,000 |

**Milestones (each with public proof)**

1. **SDKs published.** `@alle-ai/verify-celo` on npm and a Python package on PyPI, plus a hosted MCP server. Proof: package pages and a public example repo.
2. **x402 payments live.** An external agent can pay per verification in a Celo stablecoin. Proof: mainnet settlement transactions.
3. **1,000 mainnet receipts.** At least 1,000 ERC-8021-tagged receipts in `VerificationRegistry`, each from live model calls. Proof: `totalVerifications()` on Celoscan and a public dashboard.
4. **5 external callers.** At least 5 Celo agents or builders outside Alle-AI calling `/v1/verify`. Proof: named integrations on the dashboard, with their consent.

**Background**

In July 2024 Alle-AI received a grant via ICP Hub Ghana to prototype blockchain-based AI output tracking. Verify is the continuation of that work, rebuilt around Celo's agent standards.

Recognition: Forbes Africa 30 Under 30, Class of 2026 `[TODO: correct profile URL — the old one misspelled the surname as "Ayei"]`; NVIDIA Inception; UNICEF Startup Lab (2024); Venturecake Accelerator (2025); winner, Lablab.ai Build Your AI Startup hackathon.

---

## 3. Open items before submission

Done on 4 Dec 2026: real-model engine, hosted service at https://verify.alle-ai.com, mainnet deploy and source verification, ERC-8004 registration #10244, six real-model mainnet attestations.

Still open, all for Dickson:

1. Confirm with Prezenti (Discord) that Frontier is still open; they said on 28 Nov that most of the pool is allocated.
2. Create the Karma GAP project and paste its URL above.
3. Supply the correct Forbes Africa profile URL.
4. Re-confirm the payout address.
5. Confirm the Alle-Quant sentence and the external-builders sentence are accurate.
6. Record the demo video (see `DEMO_SCRIPT.md`) and paste its link.
7. Send the revised draft to Edidiong for a second pass, then submit.
