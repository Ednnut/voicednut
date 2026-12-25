const assert = require("node:assert/strict");
const sqlite3 = require("sqlite3").verbose();
const request = require("supertest");
const config = require("../../config");
const { app, __testables } = require("../../app");

describe("SPEKO release manifest routes", () => {
  const previousToken = config.admin.apiToken;
  const previousUserTokens = config.admin.userTokens;
  const token = "speko-release-manifest-test-token";
  const reviewerToken = "speko-release-reviewer-token";
  let database;
  let evaluationSequence = 0;

  before(async () => {
    config.admin.apiToken = token;
    config.admin.userTokens = { reviewer: reviewerToken };
    database = new sqlite3.Database(":memory:");
    await new Promise((resolve, reject) => database.exec(`
      CREATE TABLE speko_agent_release_manifests (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, manifest_digest TEXT NOT NULL,
        manifest_json TEXT NOT NULL, created_by TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(agent_id, manifest_digest));
      CREATE TABLE speko_agent_release_events (
        id TEXT PRIMARY KEY, release_id TEXT NOT NULL, agent_id TEXT NOT NULL,
        event_type TEXT NOT NULL, actor_id TEXT, details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE speko_agent_release_approvals (
        id TEXT PRIMARY KEY, release_id TEXT, agent_id TEXT, manifest_digest TEXT,
        draft_version INTEGER, dependency_fingerprint TEXT, evaluation_evidence_json TEXT,
        approver_id TEXT, approver_source TEXT, status TEXT, rejection_reason TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE speko_agent_release_operations (
        id TEXT PRIMARY KEY, release_id TEXT, agent_id TEXT, manifest_digest TEXT,
        draft_version INTEGER, actor_id TEXT, operation_type TEXT, status TEXT,
        provider_version INTEGER, observed_live_version INTEGER, error_code TEXT,
        requested_at TEXT DEFAULT CURRENT_TIMESTAMP, completed_at TEXT);
      CREATE TABLE speko_agent_draft_update_operations (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, actor_id TEXT, expected_draft_version INTEGER,
        resulting_draft_version INTEGER, status TEXT NOT NULL, error_code TEXT,
        requested_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        completed_at TEXT);
      CREATE TABLE speko_agent_release_evaluations (
        id TEXT PRIMARY KEY, release_id TEXT NOT NULL, agent_id TEXT NOT NULL, manifest_digest TEXT NOT NULL,
        evaluation_suite_id TEXT, evaluation_run_id TEXT NOT NULL, test_case_id TEXT NOT NULL,
        tested_version INTEGER NOT NULL, outcome TEXT NOT NULL, source TEXT NOT NULL,
        verification_status TEXT NOT NULL, evidence_json TEXT NOT NULL, actor_id TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(agent_id, manifest_digest, evaluation_run_id));
      CREATE UNIQUE INDEX one_active_release_operation ON speko_agent_release_operations(agent_id)
        WHERE status IN ('requested', 'validating', 'in_progress', 'outcome_unknown', 'reconciliation_required');
      CREATE TABLE service_health_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, service_name TEXT NOT NULL, status TEXT NOT NULL,
        details TEXT NOT NULL, timestamp TEXT DEFAULT CURRENT_TIMESTAMP);
    `, (error) => error ? reject(error) : resolve()));
    __testables.setDbForTests({ db: database, logServiceHealth: async () => {} });
    let liveVersion = 3;
    let liveToolName = "tool";
    let rollbackCalls = 0;
    let rollbackVerificationFails = false;
    __testables.setSpekoVoiceAdapterForTests({
      async getAgentDraft() { return { agent_id: "agent_1", has_draft: true, stale: false,
        draft_version_number: 4, live_version_number: 3,
        config: { systemPrompt: "hello", apiKey: "must-not-persist" } }; },
      async getAgent() { return { version_number: rollbackVerificationFails ? 5 : liveVersion,
        config: { system_prompt: "live prompt", api_key: "provider-secret" },
        tools: [{ id: "tool_1", name: liveToolName, api_key: "private" }] }; },
      async listAgentVersions() { return [{ version_number: 2 }, { version_number: 3 }]; },
      async listAgentEvaluations() { return { evals: [{ id: "eval_1", block_deploy_on_fail: true }] }; },
      async getAgentEvaluationRun(_agentId, runId) { return { run: { id: runId, eval_id: "eval_1", status: "passed",
        version_number: runId.startsWith("run-wrong-version") ? 3 : 4,
        ...(runId.startsWith("run-failed") ? { status: "failed" } : {}),
        created_at: "2026-12-21T00:00:00.000Z", updated_at: "2026-12-21T00:01:00.000Z", result: { passed: true } } }; },
      async rollbackAgent(_agentId, targetVersion) { rollbackCalls += 1; liveVersion = 6; return { version_number: 6, restored: targetVersion }; },
    });
    __testables.setReleaseTestLiveVersion = (version) => { liveVersion = version; };
    __testables.setReleaseTestLiveToolName = (name) => { liveToolName = name; };
    __testables.getReleaseTestRollbackCalls = () => rollbackCalls;
    __testables.setReleaseTestRollbackVerificationFails = (fails) => { rollbackVerificationFails = fails; };
  });

  after(async () => {
    __testables.setDbForTests(null);
    __testables.setSpekoVoiceAdapterForTests(null);
    config.admin.apiToken = previousToken;
    config.admin.userTokens = previousUserTokens;
    await new Promise((resolve) => database.close(resolve));
  });

  async function addProviderPass(preview) {
    const runId = `run-pass-${++evaluationSequence}`;
    return request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/evaluation-evidence`)
      .set("x-admin-token", reviewerToken).send({ run_id: runId, manifest_digest: preview.body.digest });
  }

  it("persists an immutable digest-bound preview and serves tenant/admin-scoped history/detail", async () => {
    const path = "/admin/speko/agents/agent_1/releases";
    const unauthenticated = await request(app).post(path).send({});
    assert([401, 403].includes(unauthenticated.status));
    const first = await request(app).post(path).set("x-admin-token", token).send({});
    assert.equal(first.status, 201);
    assert.equal(first.body.manifest.dependencies.tools[0].id, "tool_1");
    assert.equal(JSON.stringify(first.body.manifest).includes("must-not-persist"), false);
    assert.equal(JSON.stringify(first.body.preview).includes("provider-secret"), false);
    const repeated = await request(app).post(path).set("x-admin-token", token).send({});
    assert.equal(repeated.status, 200);
    assert.equal(repeated.body.release_id, first.body.release_id);
    const history = await request(app).get(path).set("x-admin-token", token);
    assert.equal(history.status, 200);
    assert.equal(history.body.releases.length, 1);
    const detail = await request(app).get(`${path}/${first.body.release_id}`).set("x-admin-token", token);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.release.manifest_digest, first.body.digest);
    assert.equal(detail.body.release.events[0].event_type, "preview_created");
  });

  it("includes dependency drift from the last successful deployment in the release preview", async () => {
    await new Promise((resolve, reject) => database.run(`INSERT INTO service_health_logs
      (service_name, status, details) VALUES ('speko_agent_evaluation', 'passed', ?)`,
    [JSON.stringify({ report_id: "dependency-preview-eval", agent_id: "agent_1", target: "draft",
      version_number: 4, source: "operator_report" })], (error) => error ? reject(error) : resolve()));
    const priorManifest = { schema_version: 1, provider: "speko", agent_id: "agent_1",
      dependencies: { tools: [{ id: "tool_1", fingerprint: "previous-fingerprint" }], knowledge: [],
        workflows: [], integrations: [], linked_call_scripts: [], phone_numbers: [] } };
    await new Promise((resolve, reject) => database.serialize(() => {
      database.run(`INSERT INTO speko_agent_release_manifests (id, agent_id, manifest_digest, manifest_json)
        VALUES ('deployed-release-dependency-preview', 'agent_1', ?, ?)`,
      [`sha256:${"a".repeat(64)}`, JSON.stringify(priorManifest)], (manifestError) => {
        if (manifestError) return reject(manifestError);
        database.run(`INSERT INTO speko_agent_release_operations
          (id, release_id, agent_id, manifest_digest, operation_type, status, completed_at)
          VALUES ('deployed-op-dependency-preview', 'deployed-release-dependency-preview', 'agent_1', ?, 'deploy', 'succeeded', CURRENT_TIMESTAMP)`,
        [`sha256:${"a".repeat(64)}`], (operationError) => operationError ? reject(operationError) : resolve());
      });
    }));
    __testables.setReleaseTestLiveToolName("current-tool");
    const response = await request(app).post("/admin/speko/agents/agent_1/releases")
      .set("x-admin-token", token).send({});
    assert.equal(response.status, 201);
    assert.equal(response.body.preview.risk, "high");
    assert.deepEqual(response.body.preview.dependency_changes, [
      { kind: "tools", id: "tool_1", change: "configuration_changed" },
    ]);
    __testables.setReleaseTestLiveToolName("tool");
  });

  it("requires a named, separate approver and atomically persists manifest-bound approval plus audit event", async () => {
    const path = "/admin/speko/agents/agent_1/releases";
    const preview = await request(app).post(path).set("x-admin-token", token).send({});
    const approvalPath = `${path}/${preview.body.release_id}/approval`;
    const shared = await request(app).post(approvalPath).set("x-admin-token", token).send({
      decision: "approved", manifest_digest: preview.body.digest,
    });
    assert.equal(shared.status, 403);
    const evidence = await addProviderPass(preview);
    assert.equal(evidence.status, 201, JSON.stringify(evidence.body));
    assert.equal(evidence.body.evidence.verification_status, "provider_verified");
    const evidenceHistory = await request(app).get(`${path}/${preview.body.release_id}/evaluations`).set("x-admin-token", token);
    assert.equal(evidenceHistory.status, 200);
    assert.equal(evidenceHistory.body.evaluations[0].outcome, "passed");
    const approved = await request(app).post(approvalPath).set("x-admin-token", reviewerToken).send({
      decision: "approved", manifest_digest: preview.body.digest,
    });
    assert.equal(approved.status, 201);
    assert.equal(approved.body.approval.approver_id, "reviewer");
    assert.equal(approved.body.approval.deployment_triggered, false);
    const detail = await request(app).get(`${path}/${preview.body.release_id}`).set("x-admin-token", token);
    assert.equal(detail.body.release.approval.status, "approved");
  });

  it("rejects evaluation evidence for another version and preserves provider failures as failed evidence", async () => {
    const preview = await request(app).post("/admin/speko/agents/agent_1/releases")
      .set("x-admin-token", token).send({});
    const base = `/admin/speko/agents/agent_1/releases/${preview.body.release_id}/evaluation-evidence`;
    const wrongVersion = await request(app).post(base).set("x-admin-token", reviewerToken).send({
      run_id: "run-wrong-version", manifest_digest: preview.body.digest,
    });
    assert.equal(wrongVersion.status, 409);
    const failed = await request(app).post(base).set("x-admin-token", reviewerToken).send({
      run_id: `run-failed-${++evaluationSequence}`, manifest_digest: preview.body.digest,
    });
    assert.equal(failed.status, 201);
    assert.equal(failed.body.evidence.outcome, "failed");
    assert.equal(failed.body.evidence.verification_status, "provider_verified");
  });

  it("reconciles an uncertain operation only when the provider reports the expected live version", async () => {
    const preview = await request(app).post("/admin/speko/agents/agent_1/releases")
      .set("x-admin-token", token).send({});
    const evidenceResponse = await addProviderPass(preview);
    assert([200, 201].includes(evidenceResponse.status), JSON.stringify(evidenceResponse.body));
    await new Promise((resolve, reject) => database.run(`INSERT INTO speko_agent_release_operations
      (id, release_id, agent_id, manifest_digest, draft_version, operation_type, status, provider_version)
      VALUES ('op-1', ?, 'agent_1', ?, 4, 'deploy', 'outcome_unknown', 5)`,
    [preview.body.release_id, preview.body.digest], (error) => error ? reject(error) : resolve()));
    __testables.setReleaseTestLiveVersion(5);
    const path = `/admin/speko/agents/agent_1/releases/${preview.body.release_id}/operations/op-1/reconcile`;
    const result = await request(app).post(path).set("x-admin-token", token).send({});
    assert.equal(result.status, 200, `${JSON.stringify(result.body)} ${result.text || ""} path=${path}`);
    assert.equal(result.body.operation.status, "succeeded");
    assert.equal(result.body.operation.reconciliation_outcome, "confirmed_succeeded");
  });

  it("atomically appends approval invalidation and its release audit event after dependency drift", async () => {
    const path = "/admin/speko/agents/agent_1/releases";
    const preview = await request(app).post(path).set("x-admin-token", token).send({});
    const evidenceResponse = await addProviderPass(preview);
    assert([200, 201].includes(evidenceResponse.status), JSON.stringify(evidenceResponse.body));
    const approval = await request(app).post(`${path}/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 201);
    __testables.setReleaseTestLiveToolName("changed-tool");
    const result = await request(app).post(`${path}/${preview.body.release_id}/revalidate`)
      .set("x-admin-token", token).send({});
    assert.equal(result.status, 200);
    assert.equal(result.body.review_valid, false);
    const detail = await request(app).get(`${path}/${preview.body.release_id}`).set("x-admin-token", token);
    assert.equal(detail.body.release.approval.status, "invalidated");
    assert.ok(detail.body.release.events.some((event) => event.event_type === "review_invalidated"));
  });

  it("stores rollback operation intent before provider work and deduplicates a repeated request id", async () => {
    const path = "/admin/speko/agents/agent_1/rollback";
    const response = await request(app).post(path).set("x-admin-token", token).set("x-request-id", "rollback-op-1")
      .send({ target_version_number: 2, confirm_live_rollback: "agent_1:2" });
    assert.equal(response.status, 200);
    assert.equal(response.body.operation_id, "rollback-op-1");
    const repeated = await request(app).post(path).set("x-admin-token", token).set("x-request-id", "rollback-op-1")
      .send({ target_version_number: 2, confirm_live_rollback: "agent_1:2" });
    assert.equal(repeated.status, 200);
    assert.equal(__testables.getReleaseTestRollbackCalls(), 1);
    const operations = await request(app).get("/admin/speko/agents/agent_1/operations").set("x-admin-token", token);
    assert.equal(operations.status, 200);
    assert.equal(operations.body.operations[0].id, "rollback-op-1");
    assert.equal(operations.body.operations[0].target_version, 2);
    assert.equal(operations.body.operations[0].status, "succeeded");
  });

  it("marks an uncertain rollback reconciled using the existing operator reconciliation route", async () => {
    __testables.setReleaseTestRollbackVerificationFails(true);
    const response = await request(app).post("/admin/speko/agents/agent_1/rollback")
      .set("x-admin-token", token).set("x-request-id", "rollback-op-uncertain")
      .send({ target_version_number: 3, confirm_live_rollback: "agent_1:3" });
    assert.equal(response.status, 202);
    const before = await request(app).get("/admin/speko/agents/agent_1/operations").set("x-admin-token", token);
    assert.equal(before.body.operations[0].status, "outcome_unknown");
    const blockedRetry = await request(app).post("/admin/speko/agents/agent_1/rollback")
      .set("x-admin-token", token).set("x-request-id", "rollback-op-retry")
      .send({ target_version_number: 3, confirm_live_rollback: "agent_1:3" });
    assert.equal(blockedRetry.status, 409);
    assert.equal(__testables.getReleaseTestRollbackCalls(), 2);
    __testables.setReleaseTestRollbackVerificationFails(false);
    const reconciled = await request(app).post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
      .set("x-admin-token", token)
      .send({ related_request_id: "rollback-op-uncertain", outcome: "confirmed_succeeded", observed_live_version: 6 });
    assert.equal(reconciled.status, 201);
    const after = await request(app).get("/admin/speko/agents/agent_1/operations").set("x-admin-token", token);
    assert.equal(after.body.operations[0].status, "succeeded");
    assert.equal(after.body.operations[0].observed_live_version, 6);
  });

  it("rejects a rollback target absent from provider version history before the provider write", async () => {
    const beforeCalls = __testables.getReleaseTestRollbackCalls();
    const response = await request(app).post("/admin/speko/agents/agent_1/rollback")
      .set("x-admin-token", token).set("x-request-id", "rollback-missing-target")
      .send({ target_version_number: 99, confirm_live_rollback: "agent_1:99" });
    assert.equal(response.status, 404);
    assert.equal(__testables.getReleaseTestRollbackCalls(), beforeCalls);
    const operations = await request(app).get("/admin/speko/agents/agent_1/operations").set("x-admin-token", token);
    assert.equal(operations.body.operations[0].status, "failed");
    assert.equal(operations.body.operations[0].error_code, "speko_agent_version_not_found");
  });

  it("previews rollback impact without mutating provider state or returning secrets", async () => {
    __testables.setSpekoVoiceAdapterForTests({
      async listAgentVersions() { return [{ version_number: 2, status: "archived", created_at: "2026-12-20T00:00:00Z" }]; },
      async getAgent() { return { version_number: 6, tools: [{ name: "lookup", api_key: "top-secret" }],
        knowledgeBases: [{ name: "policies" }], workflows: [{ name: "handoff" }] }; },
    });
    const response = await request(app).get("/admin/speko/agents/agent_1/rollback-preview/2").set("x-admin-token", token);
    assert.equal(response.status, 200);
    assert.equal(response.body.preview.current_live_version, 6);
    assert.equal(response.body.preview.target_version, 2);
    assert.equal(response.body.preview.dependencies.versioning, "unverified");
    assert.equal(response.body.preview.confirmation, "agent_1:2");
    assert.equal(JSON.stringify(response.body).includes("top-secret"), false);
    const absent = await request(app).get("/admin/speko/agents/agent_1/rollback-preview/99").set("x-admin-token", token);
    assert.equal(absent.status, 404);
    const invalid = await request(app).get("/admin/speko/agents/agent_1/rollback-preview/nope").set("x-admin-token", token);
    assert.equal(invalid.status, 400);
  });

  it("serializes concurrent rollback requests across distinct API request IDs", async () => {
    let rollbackCalls = 0;
    let markStarted;
    const started = new Promise((resolve) => { markStarted = resolve; });
    let releaseProvider;
    const providerGate = new Promise((resolve) => { releaseProvider = resolve; });
    __testables.setSpekoVoiceAdapterForTests({
      async getAgent() { return { version_number: 6 }; },
      async getAgentDraft() { return { has_draft: true, stale: false, draft_version_number: 4,
        live_version_number: 3, config: { systemPrompt: "hello" } }; },
      async listAgentVersions() { return [{ version_number: 2 }]; },
      async listAgentEvaluations() { return { evals: [{ id: "eval_1", block_deploy_on_fail: true }] }; },
      async getAgentEvaluationRun(_agentId, runId) { return { run: { id: runId, eval_id: "eval_1", status: "passed",
        version_number: 4, result: { passed: true } } }; },
      async rollbackAgent(_agentId, targetVersion) {
        rollbackCalls += 1;
        markStarted();
        await providerGate;
        return { version_number: 6, restored: targetVersion };
      },
    });
    const path = "/admin/speko/agents/agent_1/rollback";
    const firstRequest = request(app).post(path).set("x-admin-token", token).set("x-request-id", "rollback-concurrent-1")
      .send({ target_version_number: 2, confirm_live_rollback: "agent_1:2" });
    const firstResponsePromise = firstRequest.then((response) => response);
    await started;
    const secondResponse = await request(app).post(path).set("x-admin-token", token).set("x-request-id", "rollback-concurrent-2")
      .send({ target_version_number: 2, confirm_live_rollback: "agent_1:2" });
    assert.equal(secondResponse.status, 409);
    releaseProvider();
    const firstResponse = await firstResponsePromise;
    assert.equal(firstResponse.status, 200);
    assert.equal(rollbackCalls, 1);
  });

  it("persists approval expiry and its audit event before rejecting deployment", async () => {
    await new Promise((resolve, reject) => database.run(`INSERT INTO service_health_logs
      (service_name, status, details) VALUES ('speko_agent_evaluation', 'passed', ?)`,
    [JSON.stringify({ report_id: "eval-expiring-release", agent_id: "agent_1", target: "draft",
      version_number: 4, source: "operator_report" })], (error) => error ? reject(error) : resolve()));
    const preview = await request(app).post("/admin/speko/agents/agent_1/releases")
      .set("x-admin-token", token).send({});
    const expiryEvidence = await addProviderPass(preview);
    assert([200, 201].includes(expiryEvidence.status), JSON.stringify(expiryEvidence.body));
    const approval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 201);
    await new Promise((resolve, reject) => database.run(
      "UPDATE speko_agent_release_approvals SET created_at = '2020-01-01 00:00:00' WHERE id = ?",
      [approval.body.approval.id], (error) => error ? reject(error) : resolve()));
    const deployment = await request(app).post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", token).send({ confirm_live_deploy: "agent_1", confirmed_draft_version_number: 4,
        release_gate: { release_id: preview.body.release_id } });
    assert.equal(deployment.status, 409);
    assert.equal(deployment.body.error, "speko_release_approval_expired");
    const detail = await request(app).get(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}`)
      .set("x-admin-token", token);
    assert.equal(detail.body.release.approval.status, "expired");
    assert.ok(detail.body.release.events.some((event) => event.event_type === "approval_expired"));
  });
});
