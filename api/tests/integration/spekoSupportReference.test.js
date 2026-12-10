const assert = require("node:assert/strict");
const request = require("supertest");
const config = require("../../config");
const { app, __testables } = require("../../app");
const {
  buildSpekoSupportReferenceResponse,
  normalizeSupportReference,
} = require("../../observability/spekoSupportReference");

describe("Speko support-reference lookup", () => {
  const previousToken = config.admin.apiToken;
  const adminToken = "speko-support-reference-test-token";

  before(() => { config.admin.apiToken = adminToken; });
  afterEach(() => { __testables.setDbForTests(null); });
  after(() => { config.admin.apiToken = previousToken; });

  it("validates bounded request references", () => {
    assert.equal(normalizeSupportReference(" request_123 "), "request_123");
    assert.equal(normalizeSupportReference("bad/reference"), null);
    assert.equal(normalizeSupportReference("x".repeat(81)), null);
  });

  it("returns allowlisted, bounded response fields and omits private provider/call data", () => {
    const result = buildSpekoSupportReferenceResponse("request_123", {
      calls: [{
        call_id: "call_123",
        call_status: "completed",
        created_at: "2026-01-01T00:00:00Z",
        session_id: "session_123",
        attempt_status: "completed",
        reconciliation_status: "complete",
        phone_number: "+12015550123",
        prompt: "private prompt",
        idempotency_key: "private-key",
      }],
      call_count: 1,
      webhook_events: [{
        event_id: "event_123",
        event_type: "call.status",
        status: "processed",
        attempts: 1,
        payload_json: "private raw provider payload",
      }],
      webhook_event_count: 1,
    });
    assert.equal(result.status, "complete");
    assert.equal(result.calls.length, 1);
    assert.equal(result.webhook_events.length, 1);
    assert.doesNotMatch(JSON.stringify(result), /12015550123|private prompt|private-key|raw provider payload/);
  });

  it("requires admin auth and returns sanitized read-only lookup results", async () => {
    let lookedUp;
    __testables.setDbForTests({
      async getSpekoSupportReference(reference) {
        lookedUp = reference;
        return {
          calls: [{ call_id: "call_abc", call_status: "ringing", prompt: "never return" }],
          call_count: 1,
          webhook_events: [],
          webhook_event_count: 0,
        };
      },
    });

    const denied = await request(app).get("/admin/speko/support-references/request_abc");
    assert.equal(denied.status, 403);

    const response = await request(app)
      .get("/admin/speko/support-references/request_abc")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(lookedUp, "request_abc");
    assert.equal(response.body.status, "partial");
    assert.equal(response.body.calls[0].call_id, "call_abc");
    assert.doesNotMatch(JSON.stringify(response.body), /never return/);
  });

  it("rejects invalid path references before querying storage", async () => {
    let queried = false;
    __testables.setDbForTests({ async getSpekoSupportReference() { queried = true; return {}; } });
    const response = await request(app)
      .get("/admin/speko/support-references/bad%2Freference")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 400);
    assert.equal(queried, false);
  });

  it("reports missing records distinctly", async () => {
    __testables.setDbForTests({
      async getSpekoSupportReference() {
        return { calls: [], call_count: 0, webhook_events: [], webhook_event_count: 0 };
      },
    });
    const response = await request(app)
      .get("/admin/speko/support-references/request_missing")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "not_found");
  });
});
