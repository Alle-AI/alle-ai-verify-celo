# Demo Video Script (about 2 minutes)

**Presenter:** Dickson Agyei, CEO, Alle-AI LTD
**Record this after the mainnet contract is live**, so every link on screen is a mainnet link.
Say only what is on screen. Do not quote an agreement percentage in advance; read out the one the live call returns.

## Before recording

Open these tabs:

1. `https://verify.alle-ai.com` with the **Celo Mainnet** button selected.
2. The mainnet `VerificationRegistry` contract on Celoscan https://celoscan.io/address/0xcb33d73e8f301173187e29c8cbb3892a96612edf.
3. Self Agent ID #202: https://celoscan.io/nft/0xaC3DF9ABf80d0F5c020C06B04Cced27763355944/202
4. A terminal with this command ready to paste:

```bash
curl -X POST https://verify.alle-ai.com/v1/verify -H "Content-Type: application/json" -d "{\"claim\":\"Celo mainnet's EVM chain ID is 42220.\",\"network\":\"mainnet\"}"
```

## Shots

### 1. The problem (0:00–0:25) — Tab 1

> "I'm Dickson Agyei, CEO of Alle-AI. Since 2023 we've run multiple AI models side by side so people can cross-check answers. Agents on Celo now have identities through ERC-8004 and Self, but identity doesn't tell you whether what an agent just said is sound, or whether its log was edited afterwards. Alle-AI Verify adds that check."

### 2. A live call (0:25–1:10) — Tab 4, then Tab 1

Paste the command and run it. While it runs (about ten seconds):

> "Any agent can call this endpoint. We send the claim to three independent models: Claude, GPT and Gemini. Each returns a stance and a confidence. If fewer than two answer, we refuse to attest."

When the response prints, point at `verdict`, `agreementPct`, `models` and `explorerUrl`, and read out the verdict and percentage shown. Then refresh Tab 1 and show the new receipt at the top.

### 3. What is onchain (1:10–1:40) — Tab 2

Open the transaction from the response.

> "This is the receipt on Celo mainnet. It holds a hash of the claim, a hash of the full model result, the verdict, the agreement score and our agent ID. No prompt or model output is onchain. Anyone with the original claim can hash it on our page and check it against this record. Every transaction carries our ERC-8021 attribution tag."

### 4. Who signed it (1:40–1:55) — Tab 3

> "The receipt is signed by our verifier agent, which holds Self Agent ID 202 on Celo mainnet, backed by a passport proof, and is registered in the ERC-8004 identity registry."

### 5. Where we are and what the grant funds (1:55–2:15) — Tab 1

> "We're early. Today the callers are us. The grant funds SDKs, an MCP server, pay-per-verification over x402, and getting the first external Celo agents calling this. The code is MIT-licensed on GitHub. Thank you."
