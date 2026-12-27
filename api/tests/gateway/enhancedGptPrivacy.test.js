"use strict";

const assert = require("node:assert/strict");
const { EnhancedGptService, sanitizeGptLogPayload } = require("../../gateway/EnhancedGptService");

describe("EnhancedGptService privacy-safe event logging", () => {
  it("keeps only bounded diagnostic fields from arbitrary event payloads", () => {
    assert.deepEqual(sanitizeGptLogPayload({
      error: "Caller +15551234567 secret=private-value",
      sample: "transcript body",
      metadata: { phone: "+15551234567" },
      model: "safe-model-v2",
      tool: "customer_phone_15551234567",
      count: 3,
      success: false,
    }), {
      model: "safe-model-v2",
      count: 3,
      success: false,
    });
  });

  it("does not log prompt, transcript, argument samples, or raw error text", () => {
    const logs = [];
    const originalLog = console.log;
    console.log = (...args) => logs.push(args);
    try {
      EnhancedGptService.prototype.logEvent.call({
        executionContext: { traceId: "trace-test-1" },
        callSid: "call-test-1",
      }, "completion_failed", {
        error: "provider included Caller +15551234567 account_key=private-value",
        sample: "transcript: private conversation text",
        prompt: "private system prompt",
        error_code: "provider_unavailable",
        model: "safe-model-v2",
        elapsed_ms: 125,
      });
    } finally {
      console.log = originalLog;
    }

    const serialized = JSON.stringify(logs);
    assert.doesNotMatch(serialized, /15551234567|private-value|private conversation|private system prompt/);
    assert.match(serialized, /provider_unavailable/);
    assert.match(serialized, /safe-model-v2/);
    assert.match(serialized, /125/);
  });
});
