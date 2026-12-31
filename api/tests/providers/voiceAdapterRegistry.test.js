"use strict";

const assert = require("node:assert/strict");
const {
  assertVoiceAdapterContract,
  createVoiceAdapterRegistry,
  CAPABILITY_MATRIX,
} = require("../../providers/voiceAdapterRegistry");

describe("voice adapter registry", () => {
  it("rejects adapters that do not implement the common call contract", () => {
    assert.throws(
      () => assertVoiceAdapterContract({ isConfigured() { return true; } }, "fixture"),
      /missing createOutboundCall/,
    );
  });

  it("routes provider operations and exposes a tested capability matrix", () => {
    const adapter = {
      isConfigured() { return true; },
      async createOutboundCall() { return { callId: "fixture" }; },
      async hangupCall() { return true; },
      async startRecording() { return true; },
    };
    const registry = createVoiceAdapterRegistry({
      twilio: adapter,
      plivo: adapter,
      vonage: adapter,
    });
    assert.equal(registry.require("twilio"), adapter);
    assert.equal(registry.has("speko"), false);
    assert.equal(registry.supports("twilio", "hangup"), true);
    assert.equal(registry.supports("twilio", "whisper"), false);
    assert.equal(registry.supports("speko", "transfer"), true);
    assert.deepEqual(Object.keys(CAPABILITY_MATRIX).sort(), ["plivo", "speko", "twilio", "vonage"]);
  });

  it("routes capability-checked hangup operations and rejects unsupported operations", async () => {
    const calls = [];
    const adapter = {
      isConfigured() { return true; },
      async createOutboundCall(payload) { calls.push(["create", payload]); return { callId: "fixture" }; },
      async hangupCall(callId) { calls.push(["hangup", callId]); return true; },
      async startRecording(callId) { calls.push(["record", callId]); return true; },
    };
    const registry = createVoiceAdapterRegistry({
      twilio: adapter,
      plivo: adapter,
      speko: adapter,
    });

    assert.equal(await registry.route("twilio", "hangupCall", "CA_fixture"), true);
    assert.equal(await registry.route("plivo", "createOutboundCall", { to: "+15555550123" }).then((result) => result.callId), "fixture");
    await assert.rejects(
      registry.route("speko", "whisper", "speko-session"),
      (error) => error.code === "provider_operation_unsupported",
    );
    assert.deepEqual(calls, [
      ["hangup", "CA_fixture"],
      ["create", { to: "+15555550123" }],
    ]);
  });
});
