"use strict";

const assert = require("node:assert/strict");
const Ajv = require("ajv");
const contract = require("../../contracts/speko-release-approval.openapi.json");
const { app } = require("../../app");

describe("SPEKO release approval OpenAPI contract", () => {
  const ajv = new Ajv({ allErrors: true, schemaId: "auto" });
  ajv.addSchema(contract, "speko-release-approval");

  it("documents the existing named-scope route and stable operation contract", () => {
    assert.equal(contract.openapi, "3.1.0");
    assert.deepEqual(Object.keys(contract.paths), ["/admin/speko/agents/{agentId}/releases/{releaseId}/approval"]);
    const path = "/admin/speko/agents/:agentId/releases/:releaseId/approval";
    const stack = app._router?.stack || app.router?.stack || [];
    const route = stack.find((layer) => layer.route?.path === path && layer.route.methods?.post)?.route;
    assert.ok(route);
    assert.ok(route.stack.some((layer) => layer.handle.requiredNamedAdminScope === "speko:release:approve"));
    assert.equal(contract.paths[Object.keys(contract.paths)[0]].post.operationId, "recordSpekoReleaseApproval");
    assert.equal(contract.paths[Object.keys(contract.paths)[0]].post.security[0].AdminToken.length, 0);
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
  });
});
