const assert = require("node:assert/strict");
const request = require("supertest");
const config = require("../../config");
const { app, __testables } = require("../../app");

describe("Speko agent lifecycle audit", () => {
  const previousAdminToken = config.admin.apiToken;
  const previousUserTokens = config.admin.userTokens;
  const adminToken = "speko-lifecycle-audit-test-token";
  let events;
  let auditQuery;
  let adapter;

  before(() => {
    config.admin.apiToken = adminToken;
    config.admin.userTokens = {};
  });

  beforeEach(() => {
    events = [];
    auditQuery = null;
    __testables.setDbForTests({
      async logServiceHealth(service, status, details) {
        if (service === "speko_agent_lifecycle") {
          events.push({ service, status, details });
        }
      },
      db: {
        get(_sql, _params, callback) { callback(null, null); },
        run(_sql, _params, callback) { callback.call({ changes: 1 }, null); },
        all(sql, params, callback) {
          if (params[0] === "speko_agent_evaluation") {
            callback(null, [{
              status: "passed",
              timestamp: "2026-12-20 14:00:00",
              details: JSON.stringify({
                report_id: "eval-4",
                agent_id: "agent_1",
                target: "draft",
                version_number: 4,
                source: "operator_report",
              }),
            }]);
            return;
          }
          auditQuery = { sql, params };
          if (params.length === 2) {
            assert.deepEqual(params, ["speko_agent_lifecycle", 25]);
          } else {
            assert.deepEqual(params, ["speko_agent_lifecycle", "agent_1", 100]);
          }
          callback(null, [
            {
              id: "lifecycle-event-1",
              status: "succeeded",
              timestamp: "2026-11-22 14:00:00",
              details: JSON.stringify({
                operation: "deploy",
                agent_id: "agent_1",
                release_id: "release_1",
                operation_id: "deploy-op-1",
                manifest_digest: `sha256:${"a".repeat(64)}`,
                provider_version_history_verified: true,
                evaluation_report_id: "eval-4",
                release_checks: { draft_diff_reviewed: true, unexpected: true },
                script_bindings: [
                  { script_id: "script_1", version: null, lifecycle_state: "live" },
                  { script_id: "bad id", version: 1, lifecycle_state: "live" },
                ],
                script_bindings_total: 2,
                script_bindings_truncated: true,
                finding_keys: ["b".repeat(64), "not-a-hash"],
                snapshot_fingerprint: "c".repeat(64),
                systemPrompt: "must not be exposed",
              }),
            },
          ]);
        },
      },
    });
    adapter = {
      async getAgent() { return { version_number: 5 }; },
      async getAgentDraft() {
        return { has_draft: true, stale: false, draft_version_number: 4 };
      },
      async listAgentVersions() { return [{ version_number: 2 }, { version_number: 5 }]; },
      async deployAgentDraft() {
        return { version_number: 5 };
      },
      async rollbackAgent() {
        const error = new Error("provider accepted rollback but response was lost");
        error.code = "speko_rollback_uncertain";
        error.uncertain = true;
        error.status = 503;
        throw error;
      },
    };
    __testables.setSpekoVoiceAdapterForTests(adapter);
  });

  afterEach(() => {
    __testables.setDbForTests(null);
    __testables.setSpekoVoiceAdapterForTests(null);
  });

  after(() => {
    config.admin.apiToken = previousAdminToken;
    config.admin.userTokens = previousUserTokens;
  });

  it("persists the confirmed deployment and resulting provider version", async () => {
    const response = await request(app)
      .post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", adminToken)
      .send({
        confirm_live_deploy: "agent_1",
        confirmed_draft_version_number: 4,
        release_gate: {
          evaluation_report_id: "eval-4",
          draft_diff_reviewed: true,
          simulated_test_reviewed: true,
          failure_paths_reviewed: true,
          rollback_ready: true,
          script_bindings_total: 60,
          script_bindings: Array.from({ length: 60 }, (_unused, index) => ({
            script_id: `script_${index + 1}`,
            version: index % 2 ? 3 : null,
            lifecycle_state: index % 2 ? "review" : "live",
          })),
        },
      });

    assert.equal(response.status, 200);
    assert.deepEqual(events.map((event) => event.status), ["started", "succeeded"]);
    assert.equal(events[0].service, "speko_agent_lifecycle");
    assert.equal(events[1].details.operation, "deploy");
    assert.equal(events[1].details.agent_id, "agent_1");
    assert.equal(events[1].details.reviewed_version, 4);
    assert.equal(events[1].details.resulting_version, 5);
    assert.equal(events[1].details.provider_version_history_verified, true);
    assert.equal(events[1].details.actor_source, "shared_admin_token");
    assert.equal(events[1].details.actor_id, null);
    assert.equal(events[0].details.evaluation_report_id, "eval-4");
    assert.deepEqual(events[0].details.release_checks, {
      draft_diff_reviewed: true,
      simulated_test_reviewed: true,
      failure_paths_reviewed: true,
      rollback_ready: true,
    });
    assert.equal(events[0].details.script_bindings.length, 60);
    assert.equal(events[0].details.script_bindings_total, 60);
    assert.notEqual(events[0].details.script_bindings_truncated, true);
  });

  it("persists hashed readiness acknowledgements behind admin auth and rejects raw findings", async () => {
    const denied = await request(app)
      .post("/admin/speko/agents/agent_1/readiness-acknowledgements")
      .send({ finding_keys: ["a".repeat(64)] });
    assert.equal(denied.status, 403);

    const invalid = await request(app)
      .post("/admin/speko/agents/agent_1/readiness-acknowledgements")
      .set("x-admin-token", adminToken)
      .send({ finding_keys: ["private provider finding text"], snapshot_fingerprint: "c".repeat(64) });
    assert.equal(invalid.status, 400);
    assert.equal(events.length, 0);

    const key = "a".repeat(64);
    const saved = await request(app)
      .post("/admin/speko/agents/agent_1/readiness-acknowledgements")
      .set("x-admin-token", adminToken)
      .send({ finding_keys: [key, key], snapshot_fingerprint: "c".repeat(64), live_version: 4 });
    assert.equal(saved.status, 201);
    assert.equal(saved.body.acknowledged_count, 1);
    assert.equal(events[0].status, "acknowledged");
    assert.equal(events[0].details.operation, "readiness_review");
    assert.deepEqual(events[0].details.finding_keys, [key]);
    assert.equal(events[0].details.snapshot_fingerprint, "c".repeat(64));
    assert.equal(events[0].details.reviewed_version, 4);
  });

  it("records explicit lifecycle reconciliation outcomes without repeating provider operations", async () => {
    const invalid = await request(app)
      .post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
      .set("x-admin-token", adminToken)
      .send({ related_request_id: "req-4", outcome: "deploy again" });
    assert.equal(invalid.status, 400);
    assert.equal(events.length, 0);

    const saved = await request(app)
      .post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
      .set("x-admin-token", adminToken)
      .send({
        related_request_id: "req-4",
        outcome: "confirmed_succeeded",
        observed_live_version: 5,
        observed_draft_version: 4,
      });
    assert.equal(saved.status, 201);
    assert.equal(events[0].status, "reconciled");
    assert.equal(events[0].details.operation, "reconcile");
    assert.equal(events[0].details.related_request_id, "req-4");
    assert.equal(events[0].details.reconciliation_outcome, "confirmed_succeeded");
    assert.equal(events[0].details.observed_live_version, 5);
    assert.equal(events[0].details.observed_draft_version, 4);
  });

  it("records ambiguous rollback outcomes without storing provider error text", async () => {
    const response = await request(app)
      .post("/admin/speko/agents/agent_1/rollback")
      .set("x-admin-token", adminToken)
      .send({ target_version_number: 2, confirm_live_rollback: "agent_1:2" });

    assert.equal(response.status, 503, JSON.stringify(response.body));
    assert.deepEqual(events.map((event) => event.status), ["started", "uncertain"]);
    assert.equal(events[1].details.operation, "rollback");
    assert.equal(events[1].details.target_version, 2);
    assert.equal(events[1].details.error_code, "speko_rollback_uncertain");
    assert.equal(JSON.stringify(events).includes("response was lost"), false);
  });

  it("exposes only bounded lifecycle records behind admin authentication", async () => {
    const denied = await request(app).get("/admin/speko/agent-lifecycle-audit");
    assert.equal(denied.status, 403);

    const response = await request(app)
      .get("/admin/speko/agent-lifecycle-audit")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.body.events[0], {
      event_id: "lifecycle-event-1",
      status: "succeeded",
      timestamp: "2026-11-22 14:00:00",
      details: {
        operation: "deploy",
        agent_id: "agent_1",
        release_id: "release_1",
        operation_id: "deploy-op-1",
        manifest_digest: `sha256:${"a".repeat(64)}`,
        provider_version_history_verified: true,
        evaluation_report_id: "eval-4",
        release_checks: { draft_diff_reviewed: true },
        script_bindings: [{ script_id: "script_1", version: null, lifecycle_state: "live" }],
        script_bindings_total: 2,
        script_bindings_truncated: true,
        finding_keys: ["b".repeat(64)],
        snapshot_fingerprint: "c".repeat(64),
      },
    });
  });

  it("filters lifecycle history by agent ID with a parameterized query", async () => {
    const response = await request(app)
      .get("/admin/speko/agent-lifecycle-audit?limit=100&agent_id=agent_1")
      .set("x-admin-token", adminToken);

    assert.equal(response.status, 200);
    assert.deepEqual(auditQuery.params, ["speko_agent_lifecycle", "agent_1", 100]);
    assert.match(auditQuery.sql, /json_extract\(details, '\$\.agent_id'\) END = \?/);
  });

  it("rejects malformed agent filters before querying the audit store", async () => {
    const response = await request(app)
      .get("/admin/speko/agent-lifecycle-audit?agent_id=%0A")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 400);
    assert.equal(auditQuery, null);
  });
});
