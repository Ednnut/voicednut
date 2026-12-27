"use strict";

const assert = require("node:assert/strict");
const { TwilioVoiceAdapter } = require("../../providers/telephony/TwilioVoiceAdapter");

describe("TwilioVoiceAdapter", () => {
  it("uses the installed Twilio call resource update contract to hang up", async () => {
    const calls = [];
    const client = {
      calls(callSid) {
        return {
          update: async (params) => {
            calls.push({ callSid, params });
            return { sid: callSid, status: params.status };
          },
        };
      },
    };
    const adapter = new TwilioVoiceAdapter({ client });

    assert.equal(adapter.isConfigured(), true);
    assert.deepEqual(await adapter.hangupCall("CA123"), { sid: "CA123", status: "completed" });
    assert.deepEqual(calls, [{ callSid: "CA123", params: { status: "completed" } }]);
  });

  it("rejects missing call identifiers without calling the provider client", async () => {
    let invoked = false;
    const adapter = new TwilioVoiceAdapter({
      client: { calls: () => { invoked = true; return { update: async () => ({}) }; } },
    });

    await assert.rejects(adapter.hangupCall(" "), /requires callSid/);
    assert.equal(invoked, false);
  });

  it("creates outbound calls through the installed client's calls.create contract", async () => {
    const payload = { to: "+12015550123", from: "+12015550124", url: "https://voice.example.test/twiml" };
    const seen = [];
    const adapter = new TwilioVoiceAdapter({
      client: { calls: { create: async (input) => { seen.push(input); return { sid: "CA-new", status: "queued" }; } } },
    });

    assert.deepEqual(await adapter.createOutboundCall(payload, 5000), { sid: "CA-new", status: "queued" });
    assert.deepEqual(seen, [payload]);
  });

  it("updates a call through the installed calls(sid).update({ twiml }) contract", async () => {
    const calls = [];
    const client = {
      calls(callSid) {
        return { update: async (params) => { calls.push({ callSid, params }); return { sid: callSid }; } };
      },
    };
    const adapter = new TwilioVoiceAdapter({ client });

    assert.deepEqual(await adapter.updateCallTwiML("CA123", "<Response><Hangup/></Response>"), { sid: "CA123" });
    assert.deepEqual(calls, [{ callSid: "CA123", params: { twiml: "<Response><Hangup/></Response>" } }]);
  });

  it("updates a call URL with the requested HTTP method", async () => {
    const calls = [];
    const adapter = new TwilioVoiceAdapter({
      client: { calls: (sid) => ({ update: async (params) => { calls.push({ sid, params }); return {}; } }) },
    });
    await adapter.updateCallUrl("CA123", "https://voice.example.test/payment", "POST");
    assert.deepEqual(calls, [{
      sid: "CA123",
      params: { url: "https://voice.example.test/payment", method: "POST" },
    }]);
  });

  it("creates call recordings through the installed call recording resource contract", async () => {
    const requests = [];
    const adapter = new TwilioVoiceAdapter({
      client: { calls: (sid) => ({ recordings: { create: async (params) => {
        requests.push({ sid, params });
        return { sid: "RE123", callSid: sid };
      } } }) },
    });

    assert.deepEqual(await adapter.startRecording("CA123", { recordingChannels: "dual" }), { sid: "RE123", callSid: "CA123" });
    assert.deepEqual(requests, [{ sid: "CA123", params: { recordingChannels: "dual" } }]);
    await assert.rejects(adapter.startRecording("CA123", { recordingChannels: "unsupported" }), /requires mono or dual/);
  });

  it("fetches account details through the installed v4 account resource", async () => {
    const requests = [];
    const client = {
      api: { v2010: { accounts: (accountSid) => ({ fetch: async () => {
        requests.push(accountSid);
        return { sid: accountSid };
      } }) } },
    };
    const adapter = new TwilioVoiceAdapter({ accountSid: "AC123", client });

    assert.deepEqual(await adapter.fetchAccount(5000), { sid: "AC123" });
    assert.deepEqual(requests, ["AC123"]);
  });

  it("rejects malformed create payloads without calling the provider client", async () => {
    let invoked = false;
    const adapter = new TwilioVoiceAdapter({
      client: { calls: { create: async () => { invoked = true; return {}; } } },
    });

    await assert.rejects(adapter.createOutboundCall([]), /requires a call payload/);
    assert.equal(invoked, false);
  });

  it("marks a create timeout uncertain so routing cannot fail over and duplicate a call", async () => {
    const adapter = new TwilioVoiceAdapter({
      requestTimeoutMs: 100,
      client: { calls: { create: () => new Promise(() => {}) } },
    }, { logger: { warn() {}, error() {} } });

    await assert.rejects(adapter.createOutboundCall({ to: "+12015550123" }), (error) =>
      error.code === "twilio_provider_timeout" && error.uncertain === true &&
      error.provider === "twilio" && error.operation === "create_outbound_call");
  });

  it("normalizes Twilio authentication failures while preserving the SDK error", async () => {
    const providerError = Object.assign(new Error("Authentication failed"), { code: 20003, status: 401 });
    const adapter = new TwilioVoiceAdapter({
      client: { calls: { create: async () => { throw providerError; } } },
    });

    await assert.rejects(adapter.createOutboundCall({ to: "+12015550123" }), (error) =>
      error === providerError && error.code === 20003 && error.message === "Authentication failed" &&
      error.providerErrorCategory === "authentication_failure" &&
      error.normalizedCode === "authentication_failure" && error.retrySafe === false &&
      error.uncertain === false);
  });

  it("marks rate limits retry-safe and provider service failures uncertain", async () => {
    const rateLimit = Object.assign(new Error("Slow down"), { status: 429 });
    const rateLimitedAdapter = new TwilioVoiceAdapter({
      client: { calls: { create: async () => { throw rateLimit; } } },
    });
    await assert.rejects(rateLimitedAdapter.createOutboundCall({ to: "+12015550123" }), (error) =>
      error.providerErrorCategory === "rate_limit" && error.retrySafe === true && error.uncertain === false);

    const unavailable = Object.assign(new Error("Service unavailable"), { status: 503 });
    const unavailableAdapter = new TwilioVoiceAdapter({
      client: { calls: { create: async () => { throw unavailable; } } },
    });
    await assert.rejects(unavailableAdapter.createOutboundCall({ to: "+12015550123" }), (error) =>
      error.providerErrorCategory === "provider_service_failure" &&
      error.retrySafe === false && error.uncertain === true);
  });

  it("classifies network failures as uncertain for mutating operations", async () => {
    const networkError = Object.assign(new Error("socket closed"), { code: "ECONNRESET" });
    const adapter = new TwilioVoiceAdapter({
      client: { calls: (sid) => ({ update: async () => { throw networkError; } }) },
    });

    await assert.rejects(adapter.hangupCall("CA123"), (error) =>
      error === networkError && error.code === "ECONNRESET" &&
      error.providerErrorCategory === "network_failure" &&
      error.normalizedCode === "network_failure" && error.retrySafe === false && error.uncertain === true);
  });

  it("bounds the operation and tags provider errors without logging their raw details", async () => {
    const logger = { warn() {}, error() {} };
    const raw = new Error("private provider response detail");
    const adapter = new TwilioVoiceAdapter({
      requestTimeoutMs: 100,
      client: { calls: () => ({ update: async () => { throw raw; } }) },
    }, { logger });

    await assert.rejects(adapter.hangupCall("CA123"), (error) =>
      error === raw && error.provider === "twilio" && error.operation === "hangup_call");
  });

  it("times out a stalled update with a stable provider timeout code", async () => {
    const adapter = new TwilioVoiceAdapter({
      requestTimeoutMs: 100,
      client: { calls: () => ({ update: () => new Promise(() => {}) }) },
    }, { logger: { warn() {}, error() {} } });

    await assert.rejects(adapter.hangupCall("CA123"), { code: "twilio_provider_timeout" });
  });
});
