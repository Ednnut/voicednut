const assert = require("node:assert/strict");
const {
  createPlivoEventWebhookHandler,
  normalizePlivoCallStatusPayload,
  createVonageEventWebhookHandler,
  normalizeVonageCallStatusPayload,
} = require("../../routes/webhookRoutes");

function response() {
  return {
    statusCode: 200,
    body: "",
    status(code) { this.statusCode = code; return this; },
    send(body) { this.body = body; return this; },
  };
}

describe("Plivo call status webhook inbox", () => {
  it("normalizes a bounded canonical status event and gives it a stable identity", () => {
    const event = {
      call_sid: "CA_internal_01",
      status: "completed",
      raw_status: "hangup",
      duration: 12,
      timestamp: "2026-12-27T00:00:00Z",
      notification_type: "call_ended",
    };
    const first = normalizePlivoCallStatusPayload({ CallUUID: "plivo-1" }, event, event.call_sid);
    const again = normalizePlivoCallStatusPayload({ CallUUID: "plivo-1" }, event, event.call_sid);
    assert.equal(first.error, undefined);
    assert.equal(first.event_id, again.event_id);
    assert.equal(first.call_id, "CA_internal_01");
    assert.deepEqual(first.payload, {
      call_sid: "CA_internal_01",
      status: "completed",
      raw_status: "hangup",
      duration: 12,
      timestamp: "2026-12-27T00:00:00Z",
      provider_call_ref: "plivo-1",
      notification_type: "call_ended",
    });
    assert.ok(normalizePlivoCallStatusPayload({}, { ...event, status: "" }, event.call_sid).error);
    assert.ok(normalizePlivoCallStatusPayload({}, event, "CA_bad\nvalue").error);
    assert.equal(normalizePlivoCallStatusPayload({}, { ...event, duration: null }, event.call_sid).payload.duration, null);
    const aliasedUuid = normalizePlivoCallStatusPayload(
      { request_uuid: "plivo-leg-2" },
      { ...event, timestamp: null },
      event.call_sid,
      "plivo-leg-2",
    );
    assert.equal(aliasedUuid.payload.provider_call_ref, "plivo-leg-2");
    assert.notEqual(aliasedUuid.event_id, normalizePlivoCallStatusPayload({}, { ...event, timestamp: null }, event.call_sid).event_id);
  });

  it("persists authenticated status events without reserving legacy dedupe first", async () => {
    const enqueued = [];
    let dedupeCalls = 0;
    const handler = createPlivoEventWebhookHandler({
      requireValidPlivoWebhook: () => true,
      getPlivoCallUuid: (payload) => payload.CallUUID,
      resolvePlivoCallSid: async () => "CA_internal_02",
      rememberPlivoCallMapping() {},
      enqueuePlivoCallStatusInbox: async (event) => enqueued.push(event),
      shouldProcessProviderEventAsync: async () => { dedupeCalls += 1; return true; },
    });
    const res = response();
    await handler({ path: "/plivo/events", body: { CallUUID: "plivo-2", CallStatus: "hangup", Duration: "8", Timestamp: "2026-12-27T00:00:01Z" } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(enqueued.length, 1);
    assert.equal(enqueued[0].payload.status, "completed");
    assert.equal(enqueued[0].payload.duration, 8);
    assert.equal(dedupeCalls, 0);
  });

  it("returns a retryable response when durable persistence fails", async () => {
    const handler = createPlivoEventWebhookHandler({
      requireValidPlivoWebhook: () => true,
      getPlivoCallUuid: () => "plivo-3",
      resolvePlivoCallSid: async () => "CA_internal_03",
      rememberPlivoCallMapping() {},
      enqueuePlivoCallStatusInbox: async () => { throw new Error("storage unavailable"); },
    });
    const res = response();
    await handler({ path: "/plivo/events", body: { CallUUID: "plivo-3", CallStatus: "ringing" } }, res);
    assert.equal(res.statusCode, 503);
  });
});

describe("Vonage call status webhook inbox", () => {
  it("queues status independently while keeping duplicate mixed-event DTMF idempotent", async () => {
    const enqueued = [];
    let dedupeCalls = 0;
    let dtmfCalls = 0;
    const callConfigurations = new Map([["CA_vonage_01", {}]]);
    const handler = createVonageEventWebhookHandler({
      requireValidVonageWebhook: () => true,
      getVonageCallPayload: (_req, payload) => ({ uuid: payload.uuid, direction: "outbound" }),
      getVonageDtmfDigits: (payload) => payload.dtmf,
      resolveVonageCallSid: async () => "CA_vonage_01",
      isOutboundVonageDirection: (direction) => direction === "outbound",
      buildVonageInboundCallSid: () => "CA_inbound",
      getCallConfigurations: () => callConfigurations,
      getCallDirections: () => new Map([["CA_vonage_01", "outbound"]]),
      ensureCallSetup() {},
      rememberVonageCallMapping() {},
      handleExternalDtmfInput: async () => { dtmfCalls += 1; },
      enqueueVonageCallStatusInbox: async (event) => enqueued.push(event),
      shouldProcessProviderEventAsync: async () => {
        dedupeCalls += 1;
        return dedupeCalls === 1;
      },
    });
    const request = {
      path: "/ve",
      body: { uuid: "vonage-1", status: "completed", dtmf: "1", timestamp: "2026-12-27T00:00:02Z" },
    };
    const firstResponse = response();
    await handler(request, firstResponse);
    const duplicateResponse = response();
    await handler(request, duplicateResponse);
    assert.equal(firstResponse.statusCode, 200);
    assert.equal(duplicateResponse.statusCode, 200);
    assert.equal(dtmfCalls, 1);
    assert.equal(enqueued.length, 2);
    assert.equal(enqueued[0].event_id, enqueued[1].event_id);
    assert.equal(enqueued[0].payload.status, "completed");
  });

  it("normalizes only bounded canonical status fields", () => {
    const normalized = normalizeVonageCallStatusPayload(
      { uuid: "vn-01", extra_private_field: "discard me" },
      {
        call_sid: "CA_vonage_02",
        status: "completed",
        raw_status: "completed",
        duration: 3,
        timestamp: "2026-12-27T00:00:03Z",
        notification_type: "call_ended",
      },
      "CA_vonage_02",
      "vn-01",
    );
    assert.equal(normalized.error, undefined);
    assert.equal(normalized.payload.extra_private_field, undefined);
    assert.equal(normalized.payload.provider_call_ref, "vn-01");
  });
});
