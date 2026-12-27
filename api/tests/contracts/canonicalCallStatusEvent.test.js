"use strict";

const assert = require("node:assert/strict");
const Ajv = require("ajv");
const schema = require("../../contracts/canonical-call-status-event.schema.json");
const { buildCanonicalCallStatusEvent } = require("../../providers/providerFlowPolicy");

describe("canonical provider call status contract", () => {
  const validate = new Ajv({ allErrors: true, schemaId: "auto" }).compile(schema);

  it("validates representative status events from every supported voice provider", () => {
    const cases = [
      ["twilio", { CallSid: "CA-twilio", CallStatus: "completed", CallDuration: "42" }, "completed", "call_completed"],
      ["plivo", { CallUUID: "plivo-uuid", CallStatus: "hangup", Duration: "18" }, "completed", "call_completed"],
      ["vonage", { uuid: "vonage-uuid", status: "started", timestamp: "2026-12-26T00:00:00Z" }, "initiated", "call_initiated"],
      ["speko", { call_id: "speko-call", status: "sip_no_answer", duration: 0 }, "no-answer", "call_no_answer"],
    ];

    for (const [provider, payload, expectedStatus, expectedNotification] of cases) {
      const event = buildCanonicalCallStatusEvent(provider, payload);
      assert.equal(validate(event), true, `${provider}: ${JSON.stringify(validate.errors)}`);
      assert.equal(event.provider, provider);
      assert.equal(event.status, expectedStatus);
      assert.equal(event.notification_type, expectedNotification);
    }
  });

  it("rejects noncanonical status names and undeclared event fields", () => {
    const event = buildCanonicalCallStatusEvent("twilio", {
      CallSid: "CA-contract",
      CallStatus: "not-a-provider-status",
    });
    assert.equal(event.status, null);
    assert.equal(event.notification_type, null);
    assert.equal(validate(event), true);
    assert.equal(validate({ ...event, status: "provider-private-value" }), false);
    assert.equal(validate({ ...event, raw_payload: { Body: "private" } }), false);
  });
});
