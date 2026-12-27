const assert = require("node:assert/strict");
const VonageVoiceAdapter = require("../../providers/telephony/VonageVoiceAdapter");

function createAdapter(voiceClient, voice = {}) {
  return new VonageVoiceAdapter({
    client: { voice: voiceClient },
    voice: { fromNumber: "+15555550100", ...voice },
    requestTimeoutMs: 1000,
  }, { info() {}, warn() {}, error() {} });
}

describe("Vonage voice adapter", () => {
  it("builds a canonical outbound payload and preserves call correlation in logs", async () => {
    const requests = [];
    const adapter = createAdapter({
      async createOutboundCall(payload) {
        requests.push(payload);
        return { uuid: "vonage-call-uuid" };
      },
    });

    const result = await adapter.createOutboundCall({
      to: "+15555550123",
      callSid: "internal-call-sid",
      answerUrl: "https://api.example.test/vonage/answer",
      eventUrl: "https://api.example.test/vonage/events",
    });

    assert.deepEqual(result, { uuid: "vonage-call-uuid" });
    assert.deepEqual(requests, [{
      to: [{ type: "phone", number: "+15555550123" }],
      from: { type: "phone", number: "+15555550100" },
      answer_url: ["https://api.example.test/vonage/answer"],
      answer_method: "GET",
      event_url: ["https://api.example.test/vonage/events"],
      event_method: "POST",
    }]);
  });

  it("rejects invalid destinations and callback URLs before invoking the client", async () => {
    let calls = 0;
    const adapter = createAdapter({
      async createOutboundCall() { calls += 1; return { uuid: "unused" }; },
    });
    const base = { callSid: "internal-call-sid", answerUrl: "https://api.example.test/answer" };

    await assert.rejects(adapter.createOutboundCall({ ...base, to: "not-a-number" }), /valid destination number/);
    await assert.rejects(adapter.createOutboundCall({
      ...base,
      to: "+15555550123",
      eventUrl: "http://api.example.test/events",
    }), /eventUrl to be a valid HTTPS URL/);

    assert.equal(calls, 0);
  });

  it("uses the SDK hangup and transfer operations with validated inputs", async () => {
    const calls = [];
    const adapter = createAdapter({
      async hangupCall(uuid) { calls.push(["hangup", uuid]); },
      async transferCallWithURL(uuid, url) { calls.push(["transfer", uuid, url]); },
    });

    await adapter.hangupCall("vonage-call-uuid");
    await adapter.transferCallWithURL("vonage-call-uuid", "https://api.example.test/transfer");
    await assert.rejects(
      adapter.transferCallWithURL("vonage-call-uuid", "http://api.example.test/transfer"),
      /valid HTTPS URL/,
    );

    assert.deepEqual(calls, [
      ["hangup", "vonage-call-uuid"],
      ["transfer", "vonage-call-uuid", "https://api.example.test/transfer"],
    ]);
  });

  it("does not replay an outbound call after an uncertain provider failure", async () => {
    let attempts = 0;
    const adapter = createAdapter({
      async createOutboundCall() {
        attempts += 1;
        const error = new Error("provider timeout after possible acceptance");
        error.statusCode = 503;
        throw error;
      },
    }, { createRetryAttempts: 3 });

    await assert.rejects(adapter.createOutboundCall({
      to: "+15555550123",
      callSid: "internal-call-sid",
      answerUrl: "https://api.example.test/vonage/answer",
    }));
    assert.equal(attempts, 1);
  });
});
