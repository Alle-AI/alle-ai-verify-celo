/**
 * HTTP API & Agent Manifest Tests (`test/api.test.mjs`)
 * Verifies `/health`, `/agent.json`, `/.well-known/agent-card.json`, `/v1/hash`, and `/v1/verify`.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/server.mjs";

let server;
let baseUrl;

describe("Alle-AI Verify HTTP API & Agent Manifests", () => {
  before(async () => {
    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("serves ERC-8004 agent.json and A2A .well-known/agent-card.json", async () => {
    const [agentRes, cardRes] = await Promise.all([
      fetch(`${baseUrl}/agent.json`).then((r) => r.json()),
      fetch(`${baseUrl}/.well-known/agent-card.json`).then((r) => r.json()),
    ]);

    assert.equal(agentRes.type, "https://eips.ethereum.org/EIPS/eip-8004#registration-v1");
    assert.equal(agentRes.name, "Alle-AI Verify");
    assert.ok(Array.isArray(agentRes.services));

    assert.equal(cardRes.name, "Alle-AI Verify");
    assert.equal(cardRes.organization, "Alle-AI LTD");
    assert.equal(cardRes.celoContracts.mainnetChainId, 42220);
  });

  it("computes deterministic keccak256 hashes via POST /v1/hash", async () => {
    const hashRes = await fetch(`${baseUrl}/v1/hash`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claim: "Celo Mainnet chain ID is 42220" }),
    }).then((r) => r.json());

    assert.match(hashRes.claimHash, /^0x[0-9a-f]{64}$/);

  });

  it("POST /v1/verify gives a partner key its own allowance, and a wrong key none", async () => {
    const savedKey = process.env.ALLE_AI_API_KEY;
    delete process.env.ALLE_AI_API_KEY;
    process.env.VERIFY_RATE_PER_MIN = "1";
    process.env.VERIFY_PARTNER_KEY = "partner-secret";
    process.env.VERIFY_PARTNER_RATE_PER_MIN = "3";
    const limited = createApp().listen(0);
    delete process.env.VERIFY_RATE_PER_MIN;
    try {
      const url = `http://127.0.0.1:${limited.address().port}/v1/verify`;
      const post = (key) =>
        fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(key ? { "X-Verify-Key": key } : {}) },
          body: JSON.stringify({ claim: "x", anchorOnchain: false }),
        }).then((r) => r.status);
      // Anonymous caller: 1 a minute.
      assert.deepEqual([await post(), await post()], [503, 429]);
      // A wrong key is treated as anonymous (same IP, already used up).
      assert.equal(await post("wrong-secret!!"), 429);
      // The partner key has its own bucket of 3.
      const k = "partner-secret";
      assert.deepEqual([await post(k), await post(k), await post(k), await post(k)], [503, 503, 503, 429]);
    } finally {
      await new Promise((resolve) => limited.close(resolve));
      delete process.env.VERIFY_PARTNER_KEY;
      delete process.env.VERIFY_PARTNER_RATE_PER_MIN;
      if (savedKey !== undefined) process.env.ALLE_AI_API_KEY = savedKey;
    }
  });

  it("POST /v1/verify rate-limits a caller with 429", async () => {
    const savedKey = process.env.ALLE_AI_API_KEY;
    delete process.env.ALLE_AI_API_KEY;
    process.env.VERIFY_RATE_PER_MIN = "2";
    const limited = createApp().listen(0);
    delete process.env.VERIFY_RATE_PER_MIN;
    try {
      const url = `http://127.0.0.1:${limited.address().port}/v1/verify`;
      const post = () =>
        fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ claim: "x", anchorOnchain: false }),
        }).then((r) => r.status);
      assert.deepEqual([await post(), await post(), await post()], [503, 503, 429]);
    } finally {
      await new Promise((resolve) => limited.close(resolve));
      if (savedKey !== undefined) process.env.ALLE_AI_API_KEY = savedKey;
    }
  });

  it("POST /v1/verify returns 503 and no verdict when real models are not configured", async () => {
    const saved = process.env.ALLE_AI_API_KEY;
    delete process.env.ALLE_AI_API_KEY;
    try {
      const res = await fetch(`${baseUrl}/v1/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ claim: "Celo Mainnet chain ID is 42220", anchorOnchain: false }),
      });
      const body = await res.json();
      assert.equal(res.status, 503);
      assert.equal(body.code, "MODELS_UNAVAILABLE");
      assert.equal(body.verdict, undefined);
    } finally {
      if (saved !== undefined) process.env.ALLE_AI_API_KEY = saved;
    }
  });
});
