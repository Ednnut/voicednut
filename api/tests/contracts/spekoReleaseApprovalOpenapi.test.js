"use strict";

const assert = require("node:assert/strict");
const Ajv = require("ajv");
const contract = require("../../contracts/speko-release-approval.openapi.json");
const { app, __testables } = require("../../app");

describe("SPEKO release approval OpenAPI contract", () => {
  const ajv = new Ajv({ allErrors: true, schemaId: "auto" });
  ajv.addSchema(contract, "speko-release-approval");

  it("documents the existing named-scope route and stable operation contract", () => {
    assert.equal(contract.openapi, "3.1.0");
    assert.deepEqual(Object.keys(contract.paths).sort(), [
      "/admin/speko/agents/{agentId}/releases/{releaseId}/approval",
      "/admin/speko/agents/{agentId}/releases/{releaseId}/approvals",
      "/admin/speko/agents/{agentId}/releases/{releaseId}/operations",
    ].sort());
    const stack = app._router?.stack || app.router?.stack || [];
    const approvalRoute = stack.find((layer) => layer.route?.path === "/admin/speko/agents/:agentId/releases/:releaseId/approval" && layer.route.methods?.post)?.route;
    const historyRoute = stack.find((layer) => layer.route?.path === "/admin/speko/agents/:agentId/releases/:releaseId/approvals" && layer.route.methods?.get)?.route;
    const operationRoute = stack.find((layer) => layer.route?.path === "/admin/speko/agents/:agentId/releases/:releaseId/operations" && layer.route.methods?.get)?.route;
    assert.ok(approvalRoute);
    assert.ok(historyRoute);
    assert.ok(operationRoute);
    assert.equal(operationRoute.stack[0]?.handle?.name, "requireAdminToken");
    assert.ok(approvalRoute.stack.some((layer) => layer.handle.requiredNamedAdminScope === "speko:release:approve"));
    assert.equal(contract.paths[Object.keys(contract.paths)[0]].post.operationId, "recordSpekoReleaseApproval");
    assert.equal(contract.paths["/admin/speko/agents/{agentId}/releases/{releaseId}/approval"].post.security[0].AdminToken.length, 0);
    assert.equal(contract.paths["/admin/speko/agents/{agentId}/releases/{releaseId}/approvals"].get.operationId, "listSpekoReleaseApprovals");
    assert.equal(contract.paths["/admin/speko/agents/{agentId}/releases/{releaseId}/operations"].get.operationId, "listSpekoReleaseOperations");
  });

  it("validates request, recorded-decision, and idempotent-replay shapes", () => {
    const validateRequest = ajv.getSchema("speko-release-approval#/components/schemas/ReleaseApprovalRequest");
    const digest = `sha256:${"a".repeat(64)}`;
    assert.equal(validateRequest({ decision: "approved", manifest_digest: digest }), true);
    assert.equal(validateRequest({ decision: "rejected", manifest_digest: digest, rejection_reason: "Review failed" }), true);
    assert.equal(validateRequest({ decision: "rejected", manifest_digest: digest }), false);
    assert.equal(validateRequest({ decision: "approved", manifest_digest: digest, extra: true }), false);

    const approval = {
      id: "approval-1", status: "approved", manifest_digest: digest,
      approver_id: "operator-2", approver_source: "named_admin_token", deployment_triggered: false,
    };
    assert.equal(ajv.getSchema("speko-release-approval#/components/schemas/ReleaseApprovalResponse")({ success: true, approval }), true);
    assert.equal(ajv.getSchema("speko-release-approval#/components/schemas/ReleaseApprovalReplayResponse")({ success: true, replayed: true, approval }), true);
    assert.equal(ajv.getSchema("speko-release-approval#/components/schemas/ReleaseApprovalResponse")({ success: true, approval: { ...approval, deployment_triggered: true } }), false);

    const validateHistory = ajv.getSchema("speko-release-approval#/components/schemas/ReleaseApprovalHistoryResponse");
    assert.equal(validateHistory({
      success: true,
      release_id: "release-1",
      approvals: [{
        id: "approval-1", status: "approved", manifest_digest: digest, draft_version: 2,
        dependency_fingerprint: "b".repeat(64), approver_id: "operator-2", approver_source: "named_admin_token",
        rejection_reason: null, created_at: "2026-12-27T00:00:00.000Z",
      }],
      pagination: { limit: 20, offset: 0, total: 1, has_more: false },
    }), true);

    const validateOperations = ajv.getSchema("speko-release-approval#/components/schemas/ReleaseOperationHistoryResponse");
    assert.equal(validateOperations({
      success: true,
      release_id: "release-1",
      operations: [{
        id: "operation-1", release_id: "release-1", agent_id: "agent-1", manifest_digest: digest,
        draft_version: 2, target_version: null, actor_id: "operator-2", operation_type: "deploy",
        status: "succeeded", provider_version: "provider-version-1", observed_live_version: 7,
        error_code: null, requested_at: "2026-12-27T00:00:00.000Z", completed_at: "2026-12-27T00:00:01.000Z",
      }],
      pagination: { limit: 100, offset: 0, total: 1, has_more: false },
    }), true);
  });

  it("returns only persisted operations for the requested release with bounded paging", async () => {
    const stack = app._router?.stack || app.router?.stack || [];
    const route = stack.find((layer) => layer.route?.path === "/admin/speko/agents/:agentId/releases/:releaseId/operations" && layer.route.methods?.get)?.route;
    const handler = route.stack.at(-1).handle;
    const operation = {
      id: "operation-1", release_id: "release-1", agent_id: "agent-1", operation_type: "deploy", status: "succeeded",
    };
    const statements = [];
    __testables.setDbForTests({ db: {
      all(sql, values, callback) {
        statements.push({ sql, values });
        callback(null, [operation]);
      },
      get(sql, values, callback) {
        statements.push({ sql, values });
        callback(null, { total: 3 });
      },
    } });
    let responseBody;
    let responseStatus = 200;
    const response = {
      set() { return this; },
      status(code) { responseStatus = code; return this; },
      json(body) { responseBody = body; return this; },
    };
    try {
      await handler({ params: { agentId: "agent-1", releaseId: "release-1" }, query: { limit: "5", offset: "1" } }, response);
    } finally {
      __testables.setDbForTests(null);
    }
    assert.equal(responseStatus, 200);
    assert.deepEqual(responseBody, {
      success: true,
      release_id: "release-1",
      operations: [operation],
      pagination: { limit: 5, offset: 1, total: 3, has_more: true },
    });
    assert.deepEqual(statements.map((item) => item.values), [
      ["agent-1", "release-1", 5, 1],
      ["agent-1", "release-1"],
    ]);
  });
});
