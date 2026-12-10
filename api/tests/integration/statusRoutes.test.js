const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const { __testables } = require("../../routes/statusRoutes");

function buildStatusApp(notificationWorker = null, spekoEnabled = false, spekoReconciler = null) {
  const db = {
    async healthCheck() {},
    async getCallsWithTranscripts() {
      return [{ call_sid: "call-1" }];
    },
    async getCallJobStatusSummary() {
      return {
        pending: 2,
        running: 1,
        completed: 8,
        failed: 0,
        open_dead_letters: 1,
      };
    },
    async getNotificationAnalytics() {
      return {
        total_notifications: 3,
        overall_success_rate: 100,
        breakdown: [],
      };
    },
    async getWebhookNotificationStatusSummary() {
      return { pending: 0, retrying: 0, failed: 0, delivery_unknown: 0 };
    },
    db: {
      all(_sql, callback) {
        callback(null, []);
      },
    },
  };
  const handler = __testables.createHealthHandler({
    config: {
      apiAuth: { hmacSecret: "" },
      keypadGuard: { enabled: true },
      speko: { enabled: spekoEnabled },
    },
    verifyHmacSignature: () => ({ ok: false }),
    hasAdminToken: (req) => req.headers["x-admin-token"] === "test-admin-token",
    getDb: () => db,
    webhookService: {
      async healthCheck() {
        return { status: "running" };
      },
      getCallStatusStats() {
        return {};
      },
      getNotificationWorkerStatus() {
        return notificationWorker;
      },
    },
    getSpekoCallReconcilerStatus: () => spekoReconciler,
    refreshInboundDefaultScript: async () => {},
    getInboundHealthContext: () => ({
      inboundDefaultSummary: {},
      inboundEnvSummary: {},
    }),
    supportedProviders: [],
    providerHealth: new Map(),
    getProviderReadiness: () => ({}),
    isProviderDegraded: () => false,
    getProviderHealthScore: () => null,
    pruneExpiredKeypadProviderOverrides: () => {},
    keypadProviderOverrides: new Map(),
    callConfigurations: new Map(),
    functionEngine: null,
    callFunctionSystems: new Map(),
    getCallCanaryState: () => null,
  });
  const app = express();
  app.get("/health", handler);
  app.get("/ready", handler);
  return app;
}

describe("system health route visibility", () => {
  it("keeps the public health response minimal", async () => {
    const response = await request(buildStatusApp()).get("/health").expect(200);

    assert.equal(response.body.public, true);
    assert.equal(response.body.readiness, "ready");
    assert.equal(response.body.services, undefined);
    assert.equal(response.body.active_calls, undefined);
  });

  it("requires authentication for the detailed readiness response", async () => {
    const response = await request(buildStatusApp()).get("/ready").expect(401);
    assert.equal(response.headers["cache-control"], "no-store");
  });

  it("returns detailed operational fields to an authenticated readiness request", async () => {
    const response = await request(buildStatusApp())
      .get("/ready")
      .set("x-admin-token", "test-admin-token")
      .expect(200);

    assert.equal(response.body.enhanced_features, true);
    assert.equal(response.body.services.database.connected, true);
    assert.equal(response.body.services.database.recent_calls, 1);
    assert.equal(response.body.services.call_jobs.pending, 2);
    assert.equal(response.body.services.call_jobs.open_dead_letters, 1);
    assert.deepEqual(response.body.services.notification_queue, {
      pending: 0,
      retrying: 0,
      failed: 0,
      delivery_unknown: 0,
    });
    assert.deepEqual(response.body.system_health, []);
    assert.equal(response.headers["cache-control"], "no-store");
  });

  it("fails readiness when a configured notification worker is not scheduled", async () => {
    const response = await request(buildStatusApp({
      enabled: true,
      scheduled: false,
      running: false,
      interval_ms: 3000,
    }))
      .get("/ready")
      .set("x-admin-token", "test-admin-token")
      .expect(503);

    assert.equal(response.body.readiness, "degraded");
    assert.deepEqual(response.body.readiness_issues, ["notification_worker_unavailable"]);
  });

  it("fails readiness when Speko is enabled without an active reconciler", async () => {
    const response = await request(buildStatusApp(null, true, {
      enabled: true,
      scheduled: false,
      running: false,
    }))
      .get("/ready")
      .set("x-admin-token", "test-admin-token")
      .expect(503);

    assert.deepEqual(response.body.readiness_issues, ["speko_reconciler_unavailable"]);
  });
});
