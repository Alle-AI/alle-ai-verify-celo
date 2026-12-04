# Karma GAP project — paste-ready answers

Create the project at <https://www.karmahq.org/for-projects> → **Create project**.
Sign in with Google or email when asked; no crypto wallet is needed.
Copy each block below into the field with the same name.

## General info

**Name**

```
Alle-AI Verify
```

**Description**

```
Alle-AI Verify is an open verification layer for AI agents on Celo. An agent sends a claim or a decision rationale to our API. We put it in front of several independent frontier models, score how strongly they agree, and write a hash-only receipt to our VerificationRegistry contract on Celo mainnet. Anyone holding the original claim can check on Celo that it was cross-checked, by which agent, with what result, and when. Live at https://verify.alle-ai.com. Contract: 0xcb33d73e8f301173187e29c8cbb3892a96612edf. Open source (MIT): https://github.com/Alle-AI/alle-ai-verify-celo
```

**Problem**

```
Agents on Celo can prove who they are through ERC-8004 and Self Agent ID, but identity does not show whether what an agent just said is sound, or whether its reasoning log was edited after something went wrong. A single model can hallucinate or misread a constraint, and an offchain log can be changed after the fact.
```

**Solution**

```
One API call gets a second opinion from several independent models (currently Claude, GPT and Gemini) and anchors a tamper-evident receipt on Celo. The receipt holds only hashes, the verdict, the agreement score, the number of models and our ERC-8004 agent ID, so no prompt or private data goes onchain. If fewer than two models return a usable answer, we refuse to attest.
```

**Mission Summary**

```
Give every agent on Celo a cheap, open way to have its outputs cross-checked by multiple models and recorded so they cannot be altered later.
```

If the form asks for more (location of impact, business model, path to success), use:

```
Location of impact: Global; team based in Kumasi, Ghana.
Business model: free reads; pay-per-verification in Celo stablecoins over x402 (planned).
Path to success: SDKs and an MCP server so agents can call it in one line, then direct integration work with Celo agent builders.
```

## Socials

- Website: `https://verify.alle-ai.com`
- GitHub: `https://github.com/Alle-AI/alle-ai-verify-celo`
- X / Twitter: `https://x.com/AlleAIPlatform`

## Project stage

Choose the option closest to **live product, early users** (for example "MVP" or "Early stage / launched"). Do not choose a growth or scale stage.

## Contact info

- Name: `Dickson Agyei`
- Email: your work email

## After it is created

Copy the address of the project page from the browser's address bar and send it to Claude, or paste it into the `KarmaGAP profile` row of `APPLICATION_ANSWERS.md`.
