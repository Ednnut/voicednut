"use strict";

const assert = require("node:assert/strict");
const { __testables } = require("../../routes/statusRoutes");

describe("SLO observability route", () => {
  it("returns bounded call quality, webhook, job, and outbox metrics", async () => {
    const handler = __testables.createSloHandler({
      getDb: () => ({
        getCallQualityMetricsSummary: async () => ({ first_assistant_audio: { p95_ms: 900 } }),
        getWebhookAckMetricsSummary: async () => ({ p95_ms: 42 }),
        getCallJobStatusSummary: async () => ({ pending: 2 }),
        getWebhookNotificationStatusSummary: async () => ({ pending: 1, retrying: 0 }),
      }),
    });
    const response = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await handler({ query: { hours: "24" } }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);
    assert.equal(response.body.hours, 24);
    assert.equal(response.body.metrics.call_quality.first_assistant_audio.p95_ms, 900);
    assert.equal(response.body.metrics.notification_outbox.pending, 1);
  });
});
