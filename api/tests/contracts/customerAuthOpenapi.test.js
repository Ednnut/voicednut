"use strict";

const assert = require("node:assert/strict");
const Ajv = require("ajv");
const contract = require("../../contracts/customer-auth.openapi.json");
const { createCustomerAccountRouter } = require("../../routes/customerAccountRoutes");

describe("customer authentication OpenAPI contract", () => {
  const ajv = new Ajv({ allErrors: true, schemaId: "auto" });
  ajv.addSchema(contract, "customer-auth");

  it("documents public account flows and authenticated session lifecycle routes", () => {
    assert.equal(contract.openapi, "3.1.0");
    assert.equal(contract.servers[0].url, "/api/customer");
    assert.deepEqual(Object.keys(contract.paths).sort(), [
      "/email/verification/resend",
      "/email/verify",
      "/login",
      "/logout",
      "/password/forgot",
      "/password/reset",
      "/register",
      "/workspace/switch",
    ]);
    const router = createCustomerAccountRouter({
      getDb: () => null,
      sessionSecret: "customer-contract-test-session-secret",
      agentService: { versionManager: {} },
      customerStagingCallService: {},
      customerKnowledgeService: {},
    });
    const registeredAuthRoutes = router.stack
      .filter((layer) => layer.route && contract.paths[layer.route.path])
      .map((layer) => ({ path: layer.route.path, methods: Object.keys(layer.route.methods).filter((method) => layer.route.methods[method]) }))
      .sort((left, right) => left.path.localeCompare(right.path));
    const documentedAuthRoutes = Object.entries(contract.paths)
      .map(([path, operation]) => ({ path, methods: Object.keys(operation).map((method) => method.toLowerCase()) }))
      .sort((left, right) => left.path.localeCompare(right.path));
    assert.deepEqual(registeredAuthRoutes, documentedAuthRoutes, "OpenAPI auth routes must match the mounted customer router");
    const anonymousPaths = new Set([
      "/email/verification/resend", "/email/verify", "/login", "/password/forgot", "/password/reset", "/register",
    ]);
    for (const [path, operation] of Object.entries(contract.paths)) {
      assert.deepEqual(Object.keys(operation), ["post"], `${path} should document its existing POST method`);
      if (anonymousPaths.has(path)) {
        assert.equal(operation.post.security.length, 0, `${path} is an anonymous authentication route`);
        assert.equal(operation.post.requestBody.required, true);
        assert.ok(operation.post.responses["429"], `${path} must document the authentication rate limit`);
      } else {
        assert.deepEqual(operation.post.security, [{ customerBearer: [] }], `${path} requires an authenticated customer session`);
      }
    }
    assert.equal(contract.paths["/logout"].post.requestBody, undefined);
    assert.equal(contract.paths["/workspace/switch"].post.requestBody.required, true);
    assert.ok(contract.paths["/logout"].post.responses["401"]);
    assert.ok(contract.paths["/workspace/switch"].post.responses["403"]);
    for (const schemaName of [
      "RegistrationRequest", "EmailRequest", "TokenRequest", "PasswordResetRequest", "LoginRequest",
      "WorkspaceSwitchRequest", "RegistrationResponse", "MessageResponse", "LogoutResponse", "WorkspaceSwitchResponse",
      "CustomerUser", "CustomerOrganization", "SessionResponse", "ErrorResponse",
    ]) {
      assert.equal(typeof ajv.getSchema(`customer-auth#/components/schemas/${schemaName}`), "function");
    }
  });

  it("validates success envelopes and rejects malformed request/response shapes", () => {
    const validateRegistration = ajv.getSchema("customer-auth#/components/schemas/RegistrationRequest");
    assert.equal(validateRegistration({ email: "person@example.test", password: "correct-horse-battery", display_name: "Ada User", organization_name: "Example Workspace" }), true);
    assert.equal(validateRegistration({ email: "person@example.test", password: "short", display_name: "A", organization_name: "Example Workspace" }), false);

    const validateLogin = ajv.getSchema("customer-auth#/components/schemas/LoginRequest");
    assert.equal(validateLogin({ email: "person@example.test", password: "passphrase", organization_id: "workspace-1" }), true);
    assert.equal(validateLogin({ email: "not-an-email", password: "passphrase" }), false);

    const validateSession = ajv.getSchema("customer-auth#/components/schemas/SessionResponse");
    assert.equal(validateSession({
      success: true,
      token_type: "Bearer",
      token: "fixture-session-token",
      expires_in: 3600,
      expires_at: 1800000000,
      user: { id: "user-1", email: "person@example.test", display_name: "Ada User", status: "active" },
      organization: { id: "workspace-1", name: "Example Workspace", status: "active", role: "owner", created_at: null },
      memberships: [],
      request_id: null,
    }), true);
    assert.equal(validateSession({ success: true, token: "", request_id: null }), false);

    const validateError = ajv.getSchema("customer-auth#/components/schemas/ErrorResponse");
    assert.equal(validateError({ success: false, error: "validation_error", message: "Invalid request", request_id: null }), true);
    assert.equal(validateError({ success: false, error: "customer_rate_limit_unavailable", request_id: null }), true);
    assert.equal(validateError({ success: true, error: "validation_error", message: "Invalid request", request_id: null }), false);

    const validateLogout = ajv.getSchema("customer-auth#/components/schemas/LogoutResponse");
    assert.equal(validateLogout({ success: true, revoked: true, request_id: null }), true);
    assert.equal(validateLogout({ success: true, revoked: "true", request_id: null }), false);

    const validateWorkspaceRequest = ajv.getSchema("customer-auth#/components/schemas/WorkspaceSwitchRequest");
    assert.equal(validateWorkspaceRequest({ organization_id: "workspace-1" }), true);
    assert.equal(validateWorkspaceRequest({ organization_id: "" }), false);
    const validateWorkspaceResponse = ajv.getSchema("customer-auth#/components/schemas/WorkspaceSwitchResponse");
    assert.equal(validateWorkspaceResponse({
      success: true, token_type: "Bearer", token: "fixture-session-token", expires_in: 3600,
      expires_at: 1800000000, organization: { id: "workspace-1", name: "Example Workspace", status: "active", role: "owner", created_at: null }, request_id: null,
    }), true);
    assert.equal(validateWorkspaceResponse({ success: true, token: "fixture-session-token", organization: { id: "workspace-1" }, request_id: null }), false);
  });
});
