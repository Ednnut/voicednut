"use strict";

const assert = require("node:assert/strict");
const { recordingService } = require("../../gateway/recordingService");

describe("Twilio recording service", () => {
  const logger = { log() {}, error() {} };
  const serviceConfig = {
    recording: { enabled: true },
    twilio: { accountSid: "AC123", authToken: "fixture-auth-token" },
  };

  it("announces and waits before requesting a dual-channel recording through the adapter", async () => {
    const events = [];
    const recording = { sid: "RE123" };
    const result = await recordingService({
      generate: async (payload, index, options) => { events.push(["announce", payload, index, options]); },
    }, "CA123", {
      config: serviceConfig,
      logger,
      wait: async (ms) => { events.push(["wait", ms]); },
      twilioVoiceAdapter: { startRecording: async (...args) => { events.push(["record", ...args]); return recording; } },
    });

    assert.equal(result, recording);
    assert.deepEqual(events, [
      ["announce", { partialResponseIndex: null, partialResponse: "This call will be recorded." }, 0, { throwOnError: true }],
      ["wait", 1000],
      ["record", "CA123", { recordingChannels: "dual" }],
    ]);
  });

  it("keeps recording best-effort and does not log provider response text", async () => {
    const errors = [];
    const result = await recordingService({ generate: async () => {} }, "CA123", {
      config: serviceConfig,
      logger: { log() {}, error: (...args) => errors.push(args) },
      wait: async () => {},
      twilioVoiceAdapter: { startRecording: async () => { throw new Error("private provider response text"); } },
    });

    assert.equal(result, null);
    assert.deepEqual(errors, [["recording_service_failed", { provider: "twilio", code: "recording_failed" }]]);
    assert.doesNotMatch(JSON.stringify(errors), /private provider response text/);
  });

  it("skips the provider when recording is disabled", async () => {
    let invoked = false;
    const result = await recordingService({ generate: async () => { invoked = true; } }, "CA123", {
      config: { recording: { enabled: false }, twilio: {} },
      logger,
      twilioVoiceAdapter: { startRecording: async () => { invoked = true; return {}; } },
    });

    assert.equal(result, null);
    assert.equal(invoked, false);
  });
});
