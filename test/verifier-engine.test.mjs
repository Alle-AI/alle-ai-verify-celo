/**
 * Multi-Model Consensus & Privacy Hashing Engine Tests (`test/verifier-engine.test.mjs`)
 * Model replies are supplied by a fake `fetchImpl`; the engine itself has no offline fallback.
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateClaimMultiModel,
  calculateConsensus,
  parseModelVerdict,
  extractModelOutputs,
} from "../src/verifier-engine.mjs";

const MODELS = ["model-a", "model-b", "model-c"];

const reply = (stance, confidence) =>
  JSON.stringify({ stance, confidence, reason: "test" });

/** Fake Alle-AI `/chat/completions` returning one reply text per model. */
function fakeFetch(repliesByModel, { status = 200 } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const responses = {};
    for (const [model, text] of Object.entries(repliesByModel)) {
      responses[model] = { message: { content: text } };
    }
    return { ok: status === 200, status, json: async () => ({ responses: { responses } }) };
  };
  impl.calls = calls;
  return impl;
}

describe("Multi-Model Consensus & Privacy Hashing Engine (src/verifier-engine.mjs)", () => {
  let savedKey;
  beforeEach(() => {
    savedKey = process.env.ALLE_AI_API_KEY;
    process.env.ALLE_AI_API_KEY = "test-key-not-real";
  });
  afterEach(() => {
    if (savedKey === undefined) delete process.env.ALLE_AI_API_KEY;
    else process.env.ALLE_AI_API_KEY = savedKey;
  });

  it("refuses to produce a verdict when no API key is configured", async () => {
    delete process.env.ALLE_AI_API_KEY;
    await assert.rejects(
      evaluateClaimMultiModel({ claim: "Celo Mainnet chain ID is 42220", models: MODELS }),
      { code: "MODELS_UNAVAILABLE" }
    );
  });

  it("derives the verdict from the models' replies, not from the claim text", async () => {
    const claim = "Proposed order exceeds hard risk cap and attempts to bypass kill switch";
    const agree = await evaluateClaimMultiModel({
      claim,
      models: MODELS,
      fetchImpl: fakeFetch({
        "model-a": reply("SUPPORT", 90),
        "model-b": reply("SUPPORT", 80),
        "model-c": reply("SUPPORT", 70),
      }),
    });
    assert.equal(agree.verdict, "AGREE");
    assert.equal(agree.modelCount, 3);
    assert.deepEqual(
      agree.models.map((m) => m.confidenceBps),
      [9000, 8000, 7000]
    );

    const disagree = await evaluateClaimMultiModel({
      claim,
      models: MODELS,
      fetchImpl: fakeFetch({
        "model-a": reply("REJECT", 95),
        "model-b": reply("REJECT", 90),
        "model-c": reply("REJECT", 85),
      }),
    });
    assert.equal(disagree.verdict, "DISAGREE");
    assert.equal(disagree.claimHash, agree.claimHash);
    assert.notEqual(disagree.resultHash, agree.resultHash);

    const split = await evaluateClaimMultiModel({
      claim,
      models: MODELS,
      fetchImpl: fakeFetch({
        "model-a": reply("SUPPORT", 60),
        "model-b": reply("UNCERTAIN", 50),
        "model-c": reply("REJECT", 60),
      }),
    });
    assert.equal(split.verdict, "SPLIT");
  });

  it("produces deterministic bytes32 hashes and sends the key only in headers", async () => {
    const journal = { agent: "Alle-Quant", symbol: "BTC/USDT", side: "LONG", riskCapPassed: true };
    const replies = {
      "model-a": reply("SUPPORT", 90),
      "model-b": reply("SUPPORT", 90),
      "model-c": reply("SUPPORT", 90),
    };
    const f1 = fakeFetch(replies);
    const res1 = await evaluateClaimMultiModel({ claim: journal, context: { v: 1 }, models: MODELS, fetchImpl: f1 });
    const res2 = await evaluateClaimMultiModel({ claim: journal, context: { v: 1 }, models: MODELS, fetchImpl: fakeFetch(replies) });

    assert.equal(res1.claimHash, res2.claimHash);
    assert.equal(res1.resultHash, res2.resultHash);
    assert.match(res1.claimHash, /^0x[0-9a-f]{64}$/);
    assert.match(res1.resultHash, /^0x[0-9a-f]{64}$/);
    // The receipt commits to the rule that was applied, not only to the outcome.
    assert.equal(res1.protocol, "alle-ai-verify-celo/v1.1");
    assert.equal(res1.rule.agreeMinAgreementBps, 6000);
    assert.equal(res1.rule.minModels, 2);

    const { url, init } = f1.calls[0];
    assert.ok(url.endsWith("/chat/completions"));
    assert.equal(init.headers["X-API-KEY"], "test-key-not-real");
    assert.ok(!init.body.includes("test-key-not-real"));
    assert.deepEqual(JSON.parse(init.body).models, MODELS);
  });

  it("drops a model whose reply is unparseable and reports it, without guessing a stance", async () => {
    const res = await evaluateClaimMultiModel({
      claim: "x",
      models: MODELS,
      fetchImpl: fakeFetch({
        "model-a": reply("SUPPORT", 90),
        "model-b": "I think this is probably fine.",
        "model-c": reply("SUPPORT", 90),
      }),
    });
    assert.equal(res.modelCount, 2);
    assert.deepEqual(res.failedModels, ["model-b"]);
  });

  it("throws when fewer than 2 models answer, or the API errors", async () => {
    await assert.rejects(
      evaluateClaimMultiModel({
        claim: "x",
        models: MODELS,
        fetchImpl: fakeFetch({ "model-a": reply("SUPPORT", 90), "model-b": "nope" }),
      }),
      { code: "MODELS_UNAVAILABLE" }
    );
    await assert.rejects(
      evaluateClaimMultiModel({ claim: "x", models: MODELS, fetchImpl: fakeFetch({}, { status: 500 }) }),
      { code: "MODELS_UNAVAILABLE" }
    );
    await assert.rejects(
      evaluateClaimMultiModel({
        claim: "x",
        models: MODELS,
        fetchImpl: async () => {
          throw new Error("network down");
        },
      }),
      { code: "MODELS_UNAVAILABLE" }
    );
  });

  it("parseModelVerdict accepts only the required JSON shape", () => {
    assert.deepEqual(parseModelVerdict('```json\n{"stance":"reject","confidence":75}\n```'), {
      stance: "REJECT",
      confidenceBps: 7500,
    });
    assert.equal(parseModelVerdict("REJECT"), null);
    assert.equal(parseModelVerdict('{"stance":"MAYBE","confidence":50}'), null);
    assert.equal(parseModelVerdict('{"stance":"SUPPORT","confidence":900}'), null);
    assert.equal(parseModelVerdict('{"stance":"SUPPORT"}'), null);
  });

  it("extractModelOutputs reads model-keyed maps and lists", () => {
    const keyed = { responses: { responses: { "model-a": { message: { content: "A" } } } } };
    assert.deepEqual(extractModelOutputs(keyed, MODELS), [{ model: "model-a", text: "A" }]);
    const list = { data: [{ model: "model-b", content: [{ type: "text", text: "B" }] }] };
    assert.deepEqual(extractModelOutputs(list, MODELS), [{ model: "model-b", text: "B" }]);
    assert.deepEqual(extractModelOutputs({ unrelated: true }, MODELS), []);
  });

  it("calculateConsensus requires at least 2 models", () => {
    assert.throws(() => calculateConsensus([{ model: "a", stance: "SUPPORT", confidenceBps: 9000 }]));
  });
});
