"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Database = require("../../db/db");
const { withWebhookAckMetrics } = require("../../routes/webhookRoutes");

describe("webhook acknowledgement metrics", () => {
  let db;
  let dbPath;

  beforeEach(async () => {
    dbPath = path.join(os.tmpdir(), `voicednut-webhook-ack-${Date.now()}-${Math.random()}.sqlite`);
    db = new Database();
    db.dbPath = dbPath;
    await db.initialize();
  });

  afterEach(async () => {
    if (db?.db) await new Promise((resolve) => db.db.close(resolve));
    [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].forEach((file) => {
      try { fs.unlinkSync(file); } catch (_) {}
    });
  });

  it("records response-finished duration with only fixed route and status fields", async () => {
    const details = [];
    const measured = withWebhookAckMetrics("/webhook/speko", (_req, res) => {
      res.statusCode = 202;
      res.emit("finish");
    }, {
      getDb: () => ({ async logServiceHealth(_service, _status, value) { details.push(value); } }),
    });
    const response = new EventEmitter();
    measured({ body: { customer: "private" } }, response);
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(details.length, 1);
    assert.equal(details[0].operation, "response_completed");
    assert.equal(details[0].route, "/webhook/speko");
    assert.equal(details[0].http_status, 202);
    assert.equal(Number.isInteger(details[0].duration_ms), true);
    assert.equal("customer" in details[0], false);
  });

  it("summarizes completed-response p95, status buckets, and auth failures by fixed route", async () => {
    const durations = [100, 300, 500, 700, 800, 900, 1000, 1500, 1990, 2100];
    const statuses = [202, 401, 403, 500, 200, 200, 200, 200, 200, 200];
    for (let index = 0; index < durations.length; index += 1) {
      await db.logServiceHealth("webhook_ack", "response_completed", {
        operation: "response_completed",
        route: "/webhook/speko",
        duration_ms: durations[index],
        http_status: statuses[index],
      });
    }
    await db.logServiceHealth("webhook_ack", "response_completed", {
      operation: "response_completed",
      route: "/webhook/call-status",
      duration_ms: 350,
      http_status: 200,
    });

    const summary = await db.getWebhookAckMetricsSummary(24);
    const speko = summary.routes.find((route) => route.route === "/webhook/speko");
    const twilio = summary.routes.find((route) => route.route === "/webhook/call-status");
    assert.equal(summary.denominator, "persisted completed HTTP responses for the fixed webhook routes");
    assert.equal(summary.sample_window_truncated, false);
    assert.equal(speko.completed_response_count, 10);
    assert.equal(speko.p95_ms, 2100);
    assert.equal(speko.target_met, false);
    assert.deepEqual(speko.status_counts, { "2xx": 7, "3xx": 0, "4xx": 2, "5xx": 1 });
    assert.equal(speko.authentication_failure_count, 2);
    assert.equal(twilio.completed_response_count, 1);
    assert.equal(twilio.p95_ms, 350);
    assert.equal(twilio.target_met, true);
  });
});
