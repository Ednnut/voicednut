const assert = require("node:assert/strict");
const sqlite3 = require("sqlite3").verbose();
const request = require("supertest");
const config = require("../../config");
const { app, __testables } = require("../../app");

describe("SPEKO release manifest routes", () => {
  const previousToken = config.admin.apiToken;
  const previousUserTokens = config.admin.userTokens;
  const previousUserScopes = config.admin.userScopes;
  const previousScopesEnforced = config.admin.namedScopesEnforced;
  const token = "speko-release-manifest-test-token";
  const reviewerToken = "speko-release-reviewer-token";
  let database;
  let operatorEvidenceSequence = 0;
  let lifecycleAuditEntries = [];
  let lifecycleAuditFailureStatus = null;
  let linkedCallScripts = [];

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
      CREATE TABLE speko_agent_release_approval_requests (
        actor_id TEXT NOT NULL, request_id TEXT NOT NULL, request_fingerprint TEXT NOT NULL,
        approval_id TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(actor_id, request_id));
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
    __testables.setDbForTests({ db: database, getCallTemplatesForSpekoAgent: async () => linkedCallScripts,
      logServiceHealth: async (service, status, details) => {
      if (service === "speko_agent_lifecycle" && status === lifecycleAuditFailureStatus) {
        throw new Error("lifecycle audit storage unavailable");
      }
      if (service === "speko_agent_lifecycle") lifecycleAuditEntries.push({ status, details });
    } });
    let liveVersion = 3;
    let liveToolName = "tool";
    let rollbackCalls = 0;
    let deployCalls = 0;
    let rollbackVerificationFails = false;
    let omittedVersionHistoryEntry = null;
    __testables.setSpekoVoiceAdapterForTests({
      async getAgentDraft() { return { agent_id: "agent_1", has_draft: true, stale: false,
        draft_version_number: 4, live_version_number: 3,
        config: { systemPrompt: "hello", apiKey: "must-not-persist" } }; },
      async getAgent() { return { version_number: rollbackVerificationFails ? 5 : liveVersion,
        config: { system_prompt: "live prompt", api_key: "provider-secret" },
        tools: [{ id: "tool_1", name: liveToolName, api_key: "private" }] }; },
      async listAgentVersions() { return [2, 3, 5, 6]
        .filter((version) => version !== omittedVersionHistoryEntry)
        .map((version) => ({ version_number: version })); },
      async deployAgentDraft() { deployCalls += 1; liveVersion = 5; return { version_number: 5 }; },
      async rollbackAgent(_agentId, targetVersion) { rollbackCalls += 1; liveVersion = 6; return { version_number: 6, restored: targetVersion }; },
    });
    __testables.setReleaseTestLiveVersion = (version) => { liveVersion = version; };
    __testables.setReleaseTestLiveToolName = (name) => { liveToolName = name; };
    __testables.getReleaseTestRollbackCalls = () => rollbackCalls;
    __testables.getReleaseTestDeployCalls = () => deployCalls;
    __testables.setReleaseTestRollbackVerificationFails = (fails) => { rollbackVerificationFails = fails; };
    __testables.setReleaseTestOmittedVersionHistoryEntry = (version) => { omittedVersionHistoryEntry = version; };
    __testables.setReleaseTestLifecycleAuditFailureStatus = (status) => { lifecycleAuditFailureStatus = status; };
    __testables.setReleaseTestLinkedCallScripts = (scripts) => { linkedCallScripts = scripts; };
  });

  after(async () => {
    __testables.setDbForTests(null);
    __testables.setSpekoVoiceAdapterForTests(null);
    config.admin.apiToken = previousToken;
    config.admin.userTokens = previousUserTokens;
    config.admin.userScopes = previousUserScopes;
    config.admin.namedScopesEnforced = previousScopesEnforced;
    await new Promise((resolve) => database.close(resolve));
  });

  async function addOperatorPass(reportId = `operator-pass-${++operatorEvidenceSequence}`) {
    await new Promise((resolve, reject) => database.run(`INSERT INTO service_health_logs
      (service_name, status, details) VALUES ('speko_agent_evaluation', 'passed', ?)`,
    [JSON.stringify({ report_id: reportId, agent_id: "agent_1", target: "draft", version_number: 4,
      source: "operator_report" })], (error) => error ? reject(error) : resolve()));
    return reportId;
  }

  async function createPreviewWithOperatorPass(reportId) {
    await addOperatorPass(reportId);
    return request(app).post("/admin/speko/agents/agent_1/releases")
      .set("x-admin-token", token).send({});
  }

  async function addActiveReleaseOperation(id = `active-release-operation-${Date.now()}`) {
    await new Promise((resolve, reject) => database.run(`INSERT INTO speko_agent_release_operations
      (id, agent_id, operation_type, status) VALUES (?, 'agent_1', 'deploy', 'outcome_unknown')`,
    [id], (error) => error ? reject(error) : resolve()));
    return id;
  }

  async function finishReleaseOperation(id) {
    await new Promise((resolve, reject) => database.run(
      "UPDATE speko_agent_release_operations SET status = 'failed' WHERE id = ?",
      [id], (error) => error ? reject(error) : resolve()));
  }

  async function addActiveDraftUpdateOperation(id = `active-draft-operation-${Date.now()}`) {
    await new Promise((resolve, reject) => database.run(`INSERT INTO speko_agent_draft_update_operations
      (id, agent_id, status) VALUES (?, 'agent_1', 'outcome_unknown')`,
    [id], (error) => error ? reject(error) : resolve()));
    return id;
  }

  async function finishDraftUpdateOperation(id) {
    await new Promise((resolve, reject) => database.run(
      "UPDATE speko_agent_draft_update_operations SET status = 'failed' WHERE id = ?",
      [id], (error) => error ? reject(error) : resolve()));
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

  it("marks a release preview blocking while a provider operation has an unresolved outcome", async () => {
    const operationId = await addActiveReleaseOperation();
    try {
      const preview = await createPreviewWithOperatorPass();
      assert.equal(preview.status, 201);
      assert.equal(preview.body.preview.risk, "blocking");
      assert.deepEqual(preview.body.preview.issues.find((issue) => issue.code === "unresolved_release_operation"), {
        severity: "blocking", code: "unresolved_release_operation", path: "operations",
        details: { operation_id: operationId, operation_type: "deploy", status: "outcome_unknown" },
      });
    } finally {
      await finishReleaseOperation(operationId);
    }
  });

  it("marks a release preview blocking while a draft update operation is unresolved", async () => {
    const operationId = await addActiveDraftUpdateOperation();
    try {
      const preview = await createPreviewWithOperatorPass();
      assert.equal(preview.status, 201);
      assert.equal(preview.body.preview.risk, "blocking");
      assert.deepEqual(preview.body.preview.issues.find((issue) => issue.code === "unresolved_release_operation")?.details,
        { operation_id: operationId, operation_type: "draft_update", status: "outcome_unknown" });
    } finally {
      await finishDraftUpdateOperation(operationId);
    }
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

  it("captures linked call-script version metadata without prompt content and rejects stale approval", async () => {
    __testables.setReleaseTestLinkedCallScripts([{
      id: 41, name: "Support intake", version: 2, lifecycle_state: "live",
      speko_agent_id: "agent_1", speko_agent_version: 3, prompt: "private script prompt",
    }]);
    const preview = await createPreviewWithOperatorPass();
    assert.equal(preview.status, 201);
    assert.deepEqual(preview.body.manifest.dependencies.linked_call_scripts.map((script) => ({
      id: script.id, version: script.version, lifecycle_state: script.lifecycle_state,
      speko_agent_version: script.speko_agent_version,
    })), [{ id: "41", version: 2, lifecycle_state: "live", speko_agent_version: 3 }]);
    assert.equal(JSON.stringify(preview.body.manifest).includes("private script prompt"), false);

    __testables.setReleaseTestLinkedCallScripts([{
      id: 41, name: "Support intake", version: 3, lifecycle_state: "live",
      speko_agent_id: "agent_1", speko_agent_version: 3, prompt: "private script prompt changed",
    }]);
    const approval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 409);
    assert.equal(approval.body.error, "speko_release_review_stale");
    assert.ok(approval.body.dependency_drift.changes.some((change) =>
      change.kind === "linked_call_scripts" && change.change === "configuration_changed"));
    __testables.setReleaseTestLinkedCallScripts([]);
  });

  it("invalidates an approval after linked call-script lifecycle changes", async () => {
    __testables.setReleaseTestLinkedCallScripts([{
      id: 42, name: "Renewal", version: 1, lifecycle_state: "approved",
      speko_agent_id: "agent_1", speko_agent_version: 3,
    }]);
    const preview = await createPreviewWithOperatorPass();
    const approval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 201);
    __testables.setReleaseTestLinkedCallScripts([{
      id: 42, name: "Renewal", version: 1, lifecycle_state: "live",
      speko_agent_id: "agent_1", speko_agent_version: 3,
    }]);
    const revalidated = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/revalidate`)
      .set("x-admin-token", token).send({});
    assert.equal(revalidated.status, 200);
    assert.equal(revalidated.body.review_valid, false);
    assert.ok(revalidated.body.dependency_drift.changes.some((change) => change.kind === "linked_call_scripts"));
    const detail = await request(app).get(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}`)
      .set("x-admin-token", token);
    assert.equal(detail.body.release.approval.status, "invalidated");
    __testables.setReleaseTestLinkedCallScripts([]);
  });

  it("blocks new approval and invalidates existing approval while a release operation is unresolved", async () => {
    const preview = await createPreviewWithOperatorPass();
    const approvalPath = `/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`;
    const approved = await request(app).post(approvalPath).set("x-admin-token", reviewerToken)
      .send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approved.status, 201);

    const operationId = await addActiveReleaseOperation();
    try {
      const blocked = await request(app).post(approvalPath).set("x-admin-token", reviewerToken)
        .send({ decision: "approved", manifest_digest: preview.body.digest })
        .set("x-request-id", "approval-during-unresolved-operation");
      assert.equal(blocked.status, 409);
      assert.equal(blocked.body.error, "speko_release_operation_unresolved");
      assert.equal(blocked.body.operation.id, operationId);

      const revalidated = await request(app).post(
        `/admin/speko/agents/agent_1/releases/${preview.body.release_id}/revalidate`,
      ).set("x-admin-token", token).send({});
      assert.equal(revalidated.status, 200);
      assert.equal(revalidated.body.review_valid, false);
      assert.equal(revalidated.body.active_operation.id, operationId);
      assert.ok(revalidated.body.preview.issues.some((issue) => issue.code === "unresolved_release_operation"));
      const detail = await request(app).get(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}`)
        .set("x-admin-token", token);
      assert.equal(detail.body.release.approval.status, "invalidated");
    } finally {
      await finishReleaseOperation(operationId);
    }
  });

  it("requires the release approval scope only when the named-scope rollout is enabled", async () => {
    const preview = await createPreviewWithOperatorPass("release-scope-gate");
    const approvalPath = `/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`;
    config.admin.namedScopesEnforced = true;
    config.admin.userScopes = {};
    try {
      const denied = await request(app).post(approvalPath).set("x-admin-token", reviewerToken)
        .send({ decision: "approved", manifest_digest: preview.body.digest });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error, "admin_scope_required");

      config.admin.userScopes = { reviewer: ["speko:release:approve"] };
      const approved = await request(app).post(approvalPath).set("x-admin-token", reviewerToken)
        .send({ decision: "approved", manifest_digest: preview.body.digest });
      assert.equal(approved.status, 201);
    } finally {
      config.admin.namedScopesEnforced = previousScopesEnforced;
      config.admin.userScopes = previousUserScopes;
    }
  });

  it("requires a dedicated named-admin scope to create SPEKO releases when enforcement is enabled", async () => {
    config.admin.namedScopesEnforced = true;
    config.admin.userScopes = {};
    try {
      const sharedDenied = await request(app).post("/admin/speko/agents/agent_1/releases")
        .set("x-admin-token", token).send({});
      assert.equal(sharedDenied.status, 403);
      assert.equal(sharedDenied.body.error, "named_admin_token_required");

      const actorDenied = await request(app).post("/admin/speko/agents/agent_1/releases")
        .set("x-admin-token", reviewerToken).send({});
      assert.equal(actorDenied.status, 403);
      assert.equal(actorDenied.body.error, "admin_scope_required");
      assert.equal(actorDenied.body.required_scope, "speko:agent:release-manage");
    } finally {
      config.admin.namedScopesEnforced = previousScopesEnforced;
      config.admin.userScopes = previousUserScopes;
    }
  });

  it("blocks deployment while a draft update operation is unresolved", async () => {
    const reportId = "release-deploy-draft-update-conflict";
    const preview = await createPreviewWithOperatorPass(reportId);
    const approval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 201);
    const operationId = await addActiveDraftUpdateOperation();
    try {
      const deployCallsBefore = __testables.getReleaseTestDeployCalls();
      const deployment = await request(app).post("/admin/speko/agents/agent_1/deploy")
        .set("x-admin-token", token).send({ confirm_live_deploy: "agent_1", confirmed_draft_version_number: 4,
          release_gate: { release_id: preview.body.release_id, evaluation_report_id: reportId,
            reviewed_draft_version_number: 4, draft_diff_reviewed: true, simulated_test_reviewed: true,
            failure_paths_reviewed: true, rollback_ready: true } });
      assert.equal(deployment.status, 409);
      assert.equal(deployment.body.error, "speko_release_operation_unresolved");
      assert.equal(deployment.body.operation.operation_type, "draft_update");
      assert.equal(deployment.body.operation.id, operationId);
      assert.equal(__testables.getReleaseTestDeployCalls(), deployCallsBefore);

      const rollbackCallsBefore = __testables.getReleaseTestRollbackCalls();
      const rollback = await request(app).post("/admin/speko/agents/agent_1/rollback")
        .set("x-admin-token", token)
        .send({ target_version_number: 2, confirm_live_rollback: "agent_1:2" });
      assert.equal(rollback.status, 409);
      assert.equal(rollback.body.error, "speko_release_operation_unresolved");
      assert.equal(rollback.body.operation.id, operationId);
      assert.equal(__testables.getReleaseTestRollbackCalls(), rollbackCallsBefore);
    } finally {
      await finishDraftUpdateOperation(operationId);
    }
  });

  it("requires a named, separate approver and atomically persists manifest-bound approval plus audit event", async () => {
    const path = "/admin/speko/agents/agent_1/releases";
    const preview = await createPreviewWithOperatorPass();
    assert.equal(preview.body.manifest.evaluation_evidence[0].provenance, "operator_attested");
    assert.equal(preview.body.manifest.evaluation_evidence[0].verification_status, "unverified");
    assert.equal(preview.body.manifest.evaluation_evidence[0].verified_by_speko, false);
    const approvalPath = `${path}/${preview.body.release_id}/approval`;
    const shared = await request(app).post(approvalPath).set("x-admin-token", token).send({
      decision: "approved", manifest_digest: preview.body.digest,
    });
    assert.equal(shared.status, 403);
    const evidenceHistory = await request(app).get(`${path}/${preview.body.release_id}/evaluations`).set("x-admin-token", token);
    assert.equal(evidenceHistory.status, 200);
    assert.deepEqual(evidenceHistory.body.evaluations, []);
    const approved = await request(app).post(approvalPath).set("x-admin-token", reviewerToken).send({
      decision: "approved", manifest_digest: preview.body.digest,
    }).set("x-request-id", "release-approval-request-1");
    assert.equal(approved.status, 201);
    assert.equal(approved.body.approval.approver_id, "reviewer");
    assert.equal(approved.body.approval.deployment_triggered, false);
    const approvalEvent = await new Promise((resolve, reject) => database.get(`SELECT details_json
      FROM speko_agent_release_events WHERE release_id = ? AND event_type = 'approval_approved' ORDER BY rowid DESC LIMIT 1`,
    [preview.body.release_id], (error, row) => error ? reject(error) : resolve(row || null)));
    assert.equal(JSON.parse(approvalEvent.details_json).request_id, "release-approval-request-1");
    const replayed = await request(app).post(approvalPath).set("x-admin-token", reviewerToken).send({
      decision: "approved", manifest_digest: preview.body.digest,
    }).set("x-request-id", "release-approval-request-1");
    assert.equal(replayed.status, 200);
    assert.equal(replayed.body.replayed, true);
    assert.equal(replayed.body.approval.id, approved.body.approval.id);
    const requestIdReuse = await request(app).post(approvalPath).set("x-admin-token", reviewerToken).send({
      decision: "rejected", manifest_digest: preview.body.digest, rejection_reason: "Changed payload",
    }).set("x-request-id", "release-approval-request-1");
    assert.equal(requestIdReuse.status, 409);
    assert.equal(requestIdReuse.body.error, "speko_release_approval_request_id_reused");
    const detail = await request(app).get(`${path}/${preview.body.release_id}`).set("x-admin-token", token);
    assert.equal(detail.body.release.approval.status, "approved");

    const anonymousHistory = await request(app).get(`${approvalPath}s`);
    assert([401, 403].includes(anonymousHistory.status));
    const rejected = await request(app).post(approvalPath).set("x-admin-token", reviewerToken).send({
      decision: "rejected", manifest_digest: preview.body.digest, rejection_reason: "Review found a gap",
    }).set("x-request-id", "release-rejection-request-1");
    assert.equal(rejected.status, 201);
    const latestHistory = await request(app).get(`${approvalPath}s?limit=1`).set("x-admin-token", token);
    assert.equal(latestHistory.status, 200);
    assert.equal(latestHistory.body.approvals.length, 1);
    assert.equal(latestHistory.body.approvals[0].status, "rejected");
    assert.equal(latestHistory.body.approvals[0].rejection_reason, "Review found a gap");
    assert.deepEqual(latestHistory.body.pagination, { limit: 1, offset: 0, total: 2, has_more: true });
    const earlierHistory = await request(app).get(`${approvalPath}s?limit=1&offset=1`).set("x-admin-token", token);
    assert.equal(earlierHistory.body.approvals[0].status, "approved");
    assert.equal(earlierHistory.body.pagination.has_more, false);
  });

  it("deploys an approved release using exact operator-attested evidence and correlates lifecycle events", async () => {
    lifecycleAuditEntries = [];
    __testables.setReleaseTestLiveVersion(3);
    const reportId = await addOperatorPass("release-deploy-operator-report");
    const preview = await request(app).post("/admin/speko/agents/agent_1/releases")
      .set("x-admin-token", token).send({});
    assert.equal(preview.status, 201);
    const approval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    const deployment = await request(app).post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", token).send({ confirm_live_deploy: "agent_1", confirmed_draft_version_number: 4,
        release_gate: { release_id: preview.body.release_id, evaluation_report_id: reportId,
          reviewed_draft_version_number: 4, draft_diff_reviewed: true, simulated_test_reviewed: true,
          failure_paths_reviewed: true, rollback_ready: true } });
    assert.equal(deployment.status, 200, JSON.stringify(deployment.body));
    const relatedEvents = lifecycleAuditEntries.filter((event) => event.details.release_id === preview.body.release_id);
    assert.deepEqual(relatedEvents.map((event) => event.status), ["started", "succeeded"]);
    assert.ok(relatedEvents.every((event) => event.details.manifest_digest === preview.body.digest));
    assert.ok(relatedEvents.every((event) => event.details.operation_id === deployment.body.operation_id));
    assert.equal(relatedEvents.at(-1).details.provider_version_history_verified, true);
  });

  it("blocks deployment when an approval draft-version binding does not match the release", async () => {
    const preview = await createPreviewWithOperatorPass("release-wrong-approval-binding-report");
    const approval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    await new Promise((resolve, reject) => database.run(
      "UPDATE speko_agent_release_approvals SET draft_version = 3 WHERE id = ?",
      [approval.body.approval.id], (error) => error ? reject(error) : resolve()));
    const providerCallsBefore = __testables.getReleaseTestDeployCalls();
    const deployment = await request(app).post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", token).send({ confirm_live_deploy: "agent_1", confirmed_draft_version_number: 4,
        release_gate: { release_id: preview.body.release_id } });
    assert.equal(deployment.status, 409);
    assert.equal(deployment.body.error, "speko_release_approval_binding_mismatch");
    assert.equal(__testables.getReleaseTestDeployCalls(), providerCallsBefore);
  });

  it("blocks deployment when a linked call script changes after release approval", async () => {
    __testables.setReleaseTestLinkedCallScripts([{
      id: 43, name: "Billing", version: 2, lifecycle_state: "approved",
      speko_agent_id: "agent_1", speko_agent_version: 3,
    }]);
    const preview = await createPreviewWithOperatorPass("release-deploy-linked-script-drift");
    const approval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    __testables.setReleaseTestLinkedCallScripts([{
      id: 43, name: "Billing", version: 3, lifecycle_state: "approved",
      speko_agent_id: "agent_1", speko_agent_version: 3,
    }]);
    const deployCallsBefore = __testables.getReleaseTestDeployCalls();
    const deployment = await request(app).post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", token).send({ confirm_live_deploy: "agent_1", confirmed_draft_version_number: 4,
        release_gate: { release_id: preview.body.release_id } });
    assert.equal(deployment.status, 409);
    assert.equal(deployment.body.error, "speko_release_dependency_drift");
    assert.ok(deployment.body.dependency_drift.changes.some((change) => change.kind === "linked_call_scripts"));
    assert.equal(__testables.getReleaseTestDeployCalls(), deployCallsBefore);
    __testables.setReleaseTestLinkedCallScripts([]);
  });

  it("keeps deployment outcome unknown when the resulting live version is absent from refreshed history", async () => {
    __testables.setReleaseTestLiveVersion(3);
    __testables.setReleaseTestOmittedVersionHistoryEntry(5);
    const preview = await createPreviewWithOperatorPass("release-deploy-missing-history-report");
    const approval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    const deployment = await request(app).post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", token).send({ confirm_live_deploy: "agent_1", confirmed_draft_version_number: 4,
        release_gate: { release_id: preview.body.release_id } });
    assert.equal(deployment.status, 202);
    assert.equal(deployment.body.uncertain, true);
    assert.equal(deployment.body.observed_live_version, 5);
    const operation = await new Promise((resolve, reject) => database.get(
      "SELECT status, provider_version, observed_live_version FROM speko_agent_release_operations WHERE id = ?",
      [deployment.body.operation_id], (error, row) => error ? reject(error) : resolve(row || null)));
    assert.deepEqual(operation, { status: "outcome_unknown", provider_version: 5, observed_live_version: 5 });
    assert.equal(lifecycleAuditEntries.at(-1).details.provider_version_history_verified, false);
    await new Promise((resolve, reject) => database.run(
      "UPDATE speko_agent_release_operations SET status = 'failed' WHERE id = ?",
      [deployment.body.operation_id], (error) => error ? reject(error) : resolve()));
    __testables.setReleaseTestOmittedVersionHistoryEntry(null);
  });

  it("blocks deployment before the provider write when its started audit event cannot be persisted", async () => {
    __testables.setReleaseTestLiveVersion(3);
    const preview = await createPreviewWithOperatorPass("release-deploy-start-audit-failure");
    const approval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    const deployCallsBefore = __testables.getReleaseTestDeployCalls();
    __testables.setReleaseTestLifecycleAuditFailureStatus("started");
    const deployment = await request(app).post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", token).send({ confirm_live_deploy: "agent_1", confirmed_draft_version_number: 4,
        release_gate: { release_id: preview.body.release_id } });
    __testables.setReleaseTestLifecycleAuditFailureStatus(null);
    assert.equal(deployment.status, 503);
    assert.equal(deployment.body.error, "speko_agent_deploy_audit_unavailable");
    assert.equal(__testables.getReleaseTestDeployCalls(), deployCallsBefore);
    const operation = await new Promise((resolve, reject) => database.get(
      "SELECT status, error_code FROM speko_agent_release_operations WHERE id = ?",
      [deployment.body.operation_id], (error, row) => error ? reject(error) : resolve(row || null)));
    assert.deepEqual(operation, { status: "failed", error_code: "speko_agent_deploy_audit_unavailable" });
  });

  it("marks deployment uncertain when the provider succeeds but completion audit persistence fails", async () => {
    __testables.setReleaseTestLiveVersion(3);
    const preview = await createPreviewWithOperatorPass("release-deploy-completion-audit-failure");
    const approval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    __testables.setReleaseTestLifecycleAuditFailureStatus("succeeded");
    const deployment = await request(app).post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", token).send({ confirm_live_deploy: "agent_1", confirmed_draft_version_number: 4,
        release_gate: { release_id: preview.body.release_id } });
    __testables.setReleaseTestLifecycleAuditFailureStatus(null);
    assert.equal(deployment.status, 202);
    assert.equal(deployment.body.uncertain, true);
    assert.equal(deployment.body.error, "speko_agent_deploy_audit_write_failed");
    const operation = await new Promise((resolve, reject) => database.get(
      "SELECT status, provider_version, observed_live_version, error_code FROM speko_agent_release_operations WHERE id = ?",
      [deployment.body.operation_id], (error, row) => error ? reject(error) : resolve(row || null)));
    assert.deepEqual(operation, { status: "outcome_unknown", provider_version: 5, observed_live_version: 5,
      error_code: "speko_agent_deploy_audit_write_failed" });
    await new Promise((resolve, reject) => database.run(
      "UPDATE speko_agent_release_operations SET status = 'failed' WHERE id = ?",
      [deployment.body.operation_id], (error) => error ? reject(error) : resolve()));
  });

  it("imports documented CLI eval runs as unverified case evidence without promoting them to release-gate evidence", async () => {
    await new Promise((resolve, reject) => database.run(
      "DELETE FROM service_health_logs WHERE service_name = 'speko_agent_evaluation'",
      (error) => error ? reject(error) : resolve()));
    const preview = await request(app).post("/admin/speko/agents/agent_1/releases")
      .set("x-admin-token", token).send({});
    const base = `/admin/speko/agents/agent_1/releases/${preview.body.release_id}/evaluation-evidence`;
    const cliOutput = {
      runs: [
        { id: "run-client-claim", eval_id: "case-client-claim", status: "passed", version_number: 4,
          result: { reason: "do not persist this provider response" } },
        { id: "run-client-queued", eval_id: "case-queued", status: "queued", version_number: 4 },
        { id: "run-client-complete", eval_id: "case-complete", status: "complete", version_number: 4 },
      ],
      unfinished: [], never_claimed: false,
    };
    const imported = await request(app).post(base).set("x-admin-token", reviewerToken).send({
      manifest_digest: preview.body.digest, ...cliOutput,
    });
    assert.equal(imported.status, 201, JSON.stringify(imported.body));
    assert.equal(imported.body.verification_status, "incomplete");
    assert.equal(imported.body.verified_by_speko, false);
    assert.equal(imported.body.accepted_for_release_gate, false);
    assert.deepEqual(imported.body.imported, [
      { evaluation_run_id: "run-client-claim", test_case_id: "case-client-claim", outcome: "passed" },
      { evaluation_run_id: "run-client-queued", test_case_id: "case-queued", outcome: "incomplete" },
      { evaluation_run_id: "run-client-complete", test_case_id: "case-complete", outcome: "inconclusive" },
    ]);
    const replayed = await request(app).post(base).set("x-admin-token", reviewerToken).send({
      manifest_digest: preview.body.digest, ...cliOutput,
    });
    assert.equal(replayed.status, 200);
    assert.equal(replayed.body.replayed.length, 3);
    const importedEvents = await new Promise((resolve, reject) => database.get(`SELECT COUNT(*) AS total
      FROM speko_agent_release_events WHERE release_id = ? AND event_type = 'evaluation_evidence_imported'`,
    [preview.body.release_id], (error, row) => error ? reject(error) : resolve(Number(row?.total || 0))));
    assert.equal(importedEvents, 1);
    const wrongVersion = await request(app).post(base).set("x-admin-token", reviewerToken).send({
      manifest_digest: preview.body.digest,
      runs: [{ id: "run-wrong-version", eval_id: "case-client-claim", status: "passed", version_number: 3 }],
    });
    assert.equal(wrongVersion.status, 409);
    assert.equal(wrongVersion.body.error, "speko_release_evaluation_version_mismatch");
    const unverifiedApproval = await request(app).post(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}/approval`)
      .set("x-admin-token", reviewerToken).send({ decision: "approved", manifest_digest: preview.body.digest });
    assert.equal(unverifiedApproval.status, 422);
    assert.equal(unverifiedApproval.body.error, "speko_release_operator_attestation_required");
    const row = await new Promise((resolve, reject) => database.get(
      "SELECT verification_status, outcome, evidence_json FROM speko_agent_release_evaluations WHERE evaluation_run_id = 'run-client-claim'",
      (error, result) => error ? reject(error) : resolve(result || null)));
    assert.equal(row.verification_status, "incomplete");
    assert.equal(row.outcome, "passed");
    assert.equal(row.evidence_json.includes("do not persist this provider response"), false);
  });

  it("reconciles an uncertain operation only when the provider reports the expected live version", async () => {
    const preview = await request(app).post("/admin/speko/agents/agent_1/releases")
      .set("x-admin-token", token).send({});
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
    assert.equal(result.body.operation.provider_version_history_verified, true);
  });

  it("keeps deployment reconciliation unresolved when refreshed provider history omits the expected version", async () => {
    __testables.setReleaseTestLiveToolName("reconciliation-history-tool");
    const preview = await request(app).post("/admin/speko/agents/agent_1/releases")
      .set("x-admin-token", token).send({});
    __testables.setReleaseTestLiveToolName("tool");
    await new Promise((resolve, reject) => database.run(`INSERT INTO speko_agent_release_operations
      (id, release_id, agent_id, manifest_digest, draft_version, operation_type, status, provider_version)
      VALUES ('op-history-missing', ?, 'agent_1', ?, 4, 'deploy', 'outcome_unknown', 5)`,
    [preview.body.release_id, preview.body.digest], (error) => error ? reject(error) : resolve()));
    __testables.setReleaseTestLiveVersion(5);
    __testables.setReleaseTestOmittedVersionHistoryEntry(5);
    const path = `/admin/speko/agents/agent_1/releases/${preview.body.release_id}/operations/op-history-missing/reconcile`;
    const result = await request(app).post(path).set("x-admin-token", token).send({});
    assert.equal(result.status, 200);
    assert.equal(result.body.operation.status, "reconciliation_required");
    assert.equal(result.body.operation.reconciliation_outcome, "unresolved");
    assert.equal(result.body.operation.provider_version_history_verified, false);
    const detail = await request(app).get(`/admin/speko/agents/agent_1/releases/${preview.body.release_id}`)
      .set("x-admin-token", token);
    const reconciliationEvent = detail.body.release.events.find((event) => event.event_type === "deployment_reconciled"
      && JSON.parse(event.details_json).operation_id === "op-history-missing");
    assert.equal(JSON.parse(reconciliationEvent.details_json).provider_version_history_verified, false);
    await new Promise((resolve, reject) => database.run(
      "UPDATE speko_agent_release_operations SET status = 'failed' WHERE id = 'op-history-missing'",
      (error) => error ? reject(error) : resolve()));
    __testables.setReleaseTestOmittedVersionHistoryEntry(null);
  });

  it("keeps reconciliation state unchanged if the release audit event cannot be appended", async () => {
    __testables.setReleaseTestLiveToolName("reconciliation-audit-failure-tool");
    const preview = await request(app).post("/admin/speko/agents/agent_1/releases")
      .set("x-admin-token", token).send({});
    __testables.setReleaseTestLiveToolName("tool");
    await new Promise((resolve, reject) => database.run(`INSERT INTO speko_agent_release_operations
      (id, release_id, agent_id, manifest_digest, draft_version, operation_type, status, provider_version)
      VALUES ('op-audit-failure', ?, 'agent_1', ?, 4, 'deploy', 'outcome_unknown', 5)`,
    [preview.body.release_id, preview.body.digest], (error) => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => database.run(`CREATE TRIGGER reject_deployment_reconciliation_event
      BEFORE INSERT ON speko_agent_release_events WHEN NEW.event_type = 'deployment_reconciled'
      BEGIN SELECT RAISE(FAIL, 'audit unavailable'); END`, (error) => error ? reject(error) : resolve()));
    __testables.setReleaseTestLiveVersion(5);
    const path = `/admin/speko/agents/agent_1/releases/${preview.body.release_id}/operations/op-audit-failure/reconcile`;
    const result = await request(app).post(path).set("x-admin-token", token).send({});
    assert.equal(result.status, 502);
    const operation = await new Promise((resolve, reject) => database.get(
      "SELECT status FROM speko_agent_release_operations WHERE id = 'op-audit-failure'",
      (error, row) => error ? reject(error) : resolve(row || null)));
    assert.deepEqual(operation, { status: "outcome_unknown" });
    await new Promise((resolve, reject) => database.run("DROP TRIGGER reject_deployment_reconciliation_event",
      (error) => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => database.run(
      "UPDATE speko_agent_release_operations SET status = 'failed' WHERE id = 'op-audit-failure'",
      (error) => error ? reject(error) : resolve()));
  });

  it("atomically appends approval invalidation and its release audit event after dependency drift", async () => {
    const path = "/admin/speko/agents/agent_1/releases";
    const preview = await createPreviewWithOperatorPass();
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

  it("keeps rollback outcome unknown when the resulting live version is absent from refreshed history", async () => {
    __testables.setReleaseTestLiveVersion(3);
    __testables.setReleaseTestOmittedVersionHistoryEntry(6);
    const rollback = await request(app).post("/admin/speko/agents/agent_1/rollback")
      .set("x-admin-token", token)
      .set("x-request-id", "rollback-missing-history")
      .send({ target_version_number: 2, confirm_live_rollback: "agent_1:2" });
    assert.equal(rollback.status, 202);
    assert.equal(rollback.body.uncertain, true);
    assert.equal(rollback.body.observed_live_version, 6);
    const operation = await new Promise((resolve, reject) => database.get(
      "SELECT status, provider_version, observed_live_version FROM speko_agent_release_operations WHERE id = ?",
      ["rollback-missing-history"], (error, row) => error ? reject(error) : resolve(row || null)));
    assert.deepEqual(operation, { status: "outcome_unknown", provider_version: 6, observed_live_version: 6 });
    assert.equal(lifecycleAuditEntries.at(-1).details.provider_version_history_verified, false);
    await new Promise((resolve, reject) => database.run(
      "UPDATE speko_agent_release_operations SET status = 'failed' WHERE id = ?",
      ["rollback-missing-history"], (error) => error ? reject(error) : resolve()));
    __testables.setReleaseTestOmittedVersionHistoryEntry(null);
  });

  it("blocks rollback before the provider write when its started audit event cannot be persisted", async () => {
    const rollbackCallsBefore = __testables.getReleaseTestRollbackCalls();
    __testables.setReleaseTestLifecycleAuditFailureStatus("started");
    const rollback = await request(app).post("/admin/speko/agents/agent_1/rollback")
      .set("x-admin-token", token).set("x-request-id", "rollback-start-audit-failure")
      .send({ target_version_number: 2, confirm_live_rollback: "agent_1:2" });
    __testables.setReleaseTestLifecycleAuditFailureStatus(null);
    assert.equal(rollback.status, 503);
    assert.equal(rollback.body.error, "speko_agent_rollback_audit_unavailable");
    assert.equal(__testables.getReleaseTestRollbackCalls(), rollbackCallsBefore);
    const operation = await new Promise((resolve, reject) => database.get(
      "SELECT status, error_code FROM speko_agent_release_operations WHERE id = ?",
      ["rollback-start-audit-failure"], (error, row) => error ? reject(error) : resolve(row || null)));
    assert.deepEqual(operation, { status: "failed", error_code: "speko_agent_rollback_audit_unavailable" });
  });

  it("marks rollback uncertain when the provider succeeds but completion audit persistence fails", async () => {
    __testables.setReleaseTestLiveVersion(3);
    __testables.setReleaseTestLifecycleAuditFailureStatus("succeeded");
    const rollback = await request(app).post("/admin/speko/agents/agent_1/rollback")
      .set("x-admin-token", token).set("x-request-id", "rollback-completion-audit-failure")
      .send({ target_version_number: 2, confirm_live_rollback: "agent_1:2" });
    __testables.setReleaseTestLifecycleAuditFailureStatus(null);
    assert.equal(rollback.status, 202);
    assert.equal(rollback.body.uncertain, true);
    assert.equal(rollback.body.error, "speko_agent_rollback_audit_write_failed");
    const operation = await new Promise((resolve, reject) => database.get(
      "SELECT status, provider_version, observed_live_version, error_code FROM speko_agent_release_operations WHERE id = ?",
      ["rollback-completion-audit-failure"], (error, row) => error ? reject(error) : resolve(row || null)));
    assert.deepEqual(operation, { status: "outcome_unknown", provider_version: 6, observed_live_version: 6,
      error_code: "speko_agent_rollback_audit_write_failed" });
    await new Promise((resolve, reject) => database.run(
      "UPDATE speko_agent_release_operations SET status = 'failed' WHERE id = ?",
      ["rollback-completion-audit-failure"], (error) => error ? reject(error) : resolve()));
  });

  it("marks an uncertain rollback reconciled using the existing operator reconciliation route", async () => {
    const rollbackCallsBefore = __testables.getReleaseTestRollbackCalls();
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
    assert.equal(__testables.getReleaseTestRollbackCalls(), rollbackCallsBefore + 1);
    const unverified = await request(app).post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
      .set("x-admin-token", token)
      .send({ related_request_id: "rollback-op-uncertain", outcome: "confirmed_succeeded", observed_live_version: 6 });
    assert.equal(unverified.status, 409);
    assert.equal(unverified.body.error, "speko_rollback_reconciliation_unverified");
    const notApplied = await request(app).post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
      .set("x-admin-token", token)
      .send({ related_request_id: "rollback-op-uncertain", outcome: "confirmed_not_applied", observed_live_version: 5 });
    assert.equal(notApplied.status, 409);
    assert.equal(notApplied.body.error, "speko_rollback_not_applied_unverifiable");
    __testables.setReleaseTestRollbackVerificationFails(false);
    const reconciled = await request(app).post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
      .set("x-admin-token", token)
      .send({ related_request_id: "rollback-op-uncertain", outcome: "confirmed_succeeded", observed_live_version: 6 });
    assert.equal(reconciled.status, 201);
    const after = await request(app).get("/admin/speko/agents/agent_1/operations").set("x-admin-token", token);
    assert.equal(after.body.operations[0].status, "succeeded");
    assert.equal(after.body.operations[0].observed_live_version, 6);
  });

  it("keeps rollback operation unresolved when reconciliation audit persistence fails", async () => {
    __testables.setReleaseTestRollbackVerificationFails(true);
    const started = await request(app).post("/admin/speko/agents/agent_1/rollback")
      .set("x-admin-token", token).set("x-request-id", "rollback-reconcile-audit-failure")
      .send({ target_version_number: 3, confirm_live_rollback: "agent_1:3" });
    assert.equal(started.status, 202);
    __testables.setReleaseTestRollbackVerificationFails(false);
    __testables.setReleaseTestLifecycleAuditFailureStatus("reconciled");
    const failedReconciliation = await request(app).post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
      .set("x-admin-token", token)
      .send({ related_request_id: "rollback-reconcile-audit-failure", outcome: "confirmed_succeeded", observed_live_version: 6 });
    __testables.setReleaseTestLifecycleAuditFailureStatus(null);
    assert.equal(failedReconciliation.status, 503);
    const operations = await request(app).get("/admin/speko/agents/agent_1/operations").set("x-admin-token", token);
    assert.equal(operations.body.operations.find((operation) => operation.id === "rollback-reconcile-audit-failure").status,
      "outcome_unknown");
    const recovered = await request(app).post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
      .set("x-admin-token", token)
      .send({ related_request_id: "rollback-reconcile-audit-failure", outcome: "confirmed_succeeded", observed_live_version: 6 });
    assert.equal(recovered.status, 201);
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

  it("fails closed when rollback preview cannot inspect durable operation state", async () => {
    const originalGet = database.get;
    database.get = undefined;
    try {
      const response = await request(app).get("/admin/speko/agents/agent_1/rollback-preview/2")
        .set("x-admin-token", token);
      assert.equal(response.status, 503);
      assert.equal(response.body.error, "speko_agent_operation_state_unavailable");
    } finally {
      database.get = originalGet;
    }
  });

  it("includes draft updates in operation history and blocks rollback preview while one is unresolved", async () => {
    const id = await addActiveDraftUpdateOperation("history-active-draft-update");
    try {
      const history = await request(app).get("/admin/speko/agents/agent_1/operations?limit=100")
        .set("x-admin-token", token);
      assert.equal(history.status, 200);
      const draftOperation = history.body.operations.find((operation) => operation.id === id);
      assert.ok(draftOperation);
      assert.equal(draftOperation.operation_type, "draft_update");
      assert.equal(draftOperation.status, "outcome_unknown");

      const activeHistory = await request(app).get("/admin/speko/agents/agent_1/operations?active_only=1&limit=100")
        .set("x-admin-token", token);
      assert.equal(activeHistory.status, 200);
      assert.ok(activeHistory.body.operations.some((operation) => operation.id === id));
      assert.ok(activeHistory.body.operations.every((operation) =>
        ["requested", "validating", "in_progress", "outcome_unknown", "reconciliation_required"].includes(operation.status)));
      const invalidFilter = await request(app).get("/admin/speko/agents/agent_1/operations?active_only=yes")
        .set("x-admin-token", token);
      assert.equal(invalidFilter.status, 400);

      const preview = await request(app).get("/admin/speko/agents/agent_1/rollback-preview/2")
        .set("x-admin-token", token);
      assert.equal(preview.status, 200);
      assert.equal(preview.body.preview.blocked, true);
      assert.equal(preview.body.preview.active_operation.id, id);
      assert.equal(preview.body.preview.active_operation.operation_type, "draft_update");
    } finally {
      await finishDraftUpdateOperation(id);
    }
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
      async listAgentVersions() { return [{ version_number: 2 }, { version_number: 6 }]; },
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
