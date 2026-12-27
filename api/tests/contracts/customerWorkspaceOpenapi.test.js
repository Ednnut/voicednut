"use strict";

const assert = require("node:assert/strict");
const Ajv = require("ajv");
const contract = require("../../contracts/customer-workspace.openapi.json");
const { createCustomerAccountRouter } = require("../../routes/customerAccountRoutes");

describe("customer workspace OpenAPI contract", () => {
  const ajv = new Ajv({ allErrors: true, schemaId: "auto" });
  ajv.addSchema(contract, "customer-workspace");

  it("matches the existing profile and member routes registered by the API", () => {
    assert.equal(contract.openapi, "3.1.0");
    assert.deepEqual(Object.keys(contract.paths).sort(), ["/me", "/organization/members"]);
    const router = createCustomerAccountRouter({
      getDb: () => null,
      sessionSecret: "customer-contract-test-session-secret",
      agentService: { versionManager: {} },
      customerStagingCallService: {},
      customerKnowledgeService: {},
    });
    const registered = router.stack
      .filter((layer) => layer.route && contract.paths[layer.route.path])
      .map((layer) => ({ path: layer.route.path, methods: Object.keys(layer.route.methods).filter((method) => layer.route.methods[method]) }))
      .sort((left, right) => left.path.localeCompare(right.path));
    const documented = Object.entries(contract.paths)
      .flatMap(([path, operation]) => Object.keys(operation).map((method) => ({ path, method: method.toLowerCase() })))
      .map(({ path, method }) => ({ path, methods: [method] }))
      .sort((left, right) => left.path.localeCompare(right.path));
    assert.deepEqual(registered, documented);
  });

  it("validates profile, member, and update envelopes against the documented schemas", () => {
    const profile = {
      success: true,
      user: { id: "user-1", email: "person@example.test", display_name: "Ada User", status: "active" },
      organization: { id: "workspace-1", name: "Example Workspace", status: "active", role: "owner", created_at: null },
      memberships: [{ id: "workspace-1", name: "Example Workspace", status: "active", role: "owner", created_at: null }],
      features: { staging_test_calls_available: false },
      request_id: null,
    };
    const validateProfile = ajv.getSchema("customer-workspace#/components/schemas/CustomerProfileResponse");
    assert.equal(validateProfile(profile), true);
    assert.equal(validateProfile({ ...profile, features: { staging_test_calls_available: "false" } }), false);

    const validateMembers = ajv.getSchema("customer-workspace#/components/schemas/CustomerMembersResponse");
    assert.equal(validateMembers({
      success: true,
      members: [{ id: "user-1", email: "person@example.test", display_name: "Ada User", status: "active", role: "owner", created_at: "2026-01-01T00:00:00.000Z" }],
      request_id: "request-1",
    }), true);
    assert.equal(validateMembers({ success: true, members: [{ id: "user-1", role: "admin" }], request_id: null }), false);

    const validateUpdate = ajv.getSchema("customer-workspace#/components/schemas/UpdateCustomerProfileRequest");
    assert.equal(validateUpdate({ display_name: "Ada Lovelace" }), true);
    assert.equal(validateUpdate({ display_name: "A", extra: true }), false);
    assert.equal(validateUpdate({ display_name: "Ada Lovelace", extra: true }), true, "the current handler ignores unknown body keys");

    const validateAddMember = ajv.getSchema("customer-workspace#/components/schemas/AddCustomerMemberRequest");
    assert.equal(validateAddMember({ email: "member@example.test" }), true);
    assert.equal(validateAddMember({ email: "invalid" }), false);
  });
});
