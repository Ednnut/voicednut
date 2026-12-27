"use strict";

const assert = require("node:assert/strict");
const Ajv = require("ajv");
const contract = require("../../contracts/customer-agents.openapi.json");
const { createCustomerAccountRouter } = require("../../routes/customerAccountRoutes");

describe("customer agent OpenAPI contract", () => {
  const ajv = new Ajv({ allErrors: true, schemaId: "auto" });
  ajv.addSchema(contract, "customer-agents");

  it("matches the editor, revision, publication, rollback, archive, and staging-call routes", () => {
    assert.equal(contract.openapi, "3.1.0");
    const router = createCustomerAccountRouter({
      getDb: () => null,
      sessionSecret: "customer-contract-test-session-secret",
      agentService: { versionManager: {} },
      customerStagingCallService: {},
      customerKnowledgeService: {},
    });
    const documentedPaths = Object.keys(contract.paths).map((path) => path.replaceAll("{agentId}", ":agentId"));
    const registered = router.stack
      .filter((layer) => layer.route && documentedPaths.includes(layer.route.path))
      .map((layer) => ({ path: layer.route.path, method: Object.keys(layer.route.methods).find((method) => layer.route.methods[method]) }))
      .sort((left, right) => `${left.path}:${left.method}`.localeCompare(`${right.path}:${right.method}`));
    const documented = Object.entries(contract.paths)
      .flatMap(([path, operations]) => Object.keys(operations).filter((method) => ["get", "post", "put", "patch", "delete"].includes(method)).map((method) => ({ path: path.replaceAll("{agentId}", ":agentId"), method })))
      .sort((left, right) => `${left.path}:${left.method}`.localeCompare(`${right.path}:${right.method}`));
    assert.deepEqual(registered, documented);
  });

  it("validates agent and immutable revision response shapes and template-variable requests", () => {
    const configuration = {
      schema_version: 1,
      identity: { name: "Reception", description: null },
      context: { business_id: null },
      instructions: { system_prompt: "Help callers", greeting: "Hello" },
      objectives: { tags: [], profile: null },
      voice: { model_preference: null },
      workflows: {
        digit_capture: { supported: null, requires_otp: false, expected_length: null, allow_terminator: false, terminator_char: null },
        payment: { supported: null, enabled: false, connector: null, amount: null, currency: null, description: null, policy: null, messages: { start: null, success: null, failure: null, retry: null } },
      },
    };
    const variable = { name: "customer_name", type: "string", description: "Caller name", required: false, source: "runtime" };
    const agent = {
      id: "agent-1", organization_id: "workspace-1", name: "Reception", description: null,
      system_prompt: "Help callers", first_message: "Hello", status: "active", created_by: "user-1",
      created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
      version_number: 1, published_version_number: null, published_at: null, has_unpublished_changes: 1,
      template_variables: [variable], agent_configuration: configuration, agent_configuration_v2: null,
    };
    const validateAgentResponse = ajv.getSchema("customer-agents#/components/schemas/CustomerAgentResponse");
    assert.equal(validateAgentResponse({ success: true, agent, request_id: null }), true);
    assert.equal(validateAgentResponse({ success: true, agent: { ...agent, agent_configuration: { ...configuration, extra: true } }, request_id: null }), false);

    const validateVersions = ajv.getSchema("customer-agents#/components/schemas/CustomerAgentVersionsResponse");
    assert.equal(validateVersions({
      success: true,
      versions: [{
        id: "version-1", version_number: 1, name: "Reception", description: null, system_prompt: "Help callers",
        first_message: "Hello", created_by: "user-1", created_at: "2026-01-01T00:00:00.000Z",
        rollback_of_version: null, published_at: null, is_published: 0, template_variables: [variable],
        knowledge_bases: [], agent_configuration: configuration, agent_configuration_v2: null,
      }],
      request_id: null,
    }), true);

    const validateCreate = ajv.getSchema("customer-agents#/components/schemas/CreateCustomerAgentRequest");
    assert.equal(validateCreate({ name: "Reception", system_prompt: "Help callers", first_message: "Hello", template_variables: [{ name: "customer_name", type: "string", required: false }] }), true);
    assert.equal(validateCreate({ name: "Reception", system_prompt: "Help callers", first_message: "Hello", unexpected: true }), false);

    const preview = {
      agent_id: "agent-1", version_id: "version-1", version_number: 1, valid: true,
      system_prompt: "Help Ari", first_message: "Hello Ari", issues: [],
      resolved_variable_names: ["customer_name"], unresolved_secret_references: [],
    };
    const validatePreview = ajv.getSchema("customer-agents#/components/schemas/CustomerAgentPreviewResponse");
    assert.equal(validatePreview({ success: true, preview, request_id: null }), true);
    assert.equal(validatePreview({
      success: false,
      preview: { ...preview, valid: false, issues: [{ code: "required_variable_missing", name: "customer_name", path: "system_prompt" }, { code: "template_variable_reference_invalid", reference: "bad-name", path: "first_message" }] },
      request_id: null,
    }), true);
    const validatePreviewRequest = ajv.getSchema("customer-agents#/components/schemas/CustomerAgentPreviewRequest");
    assert.equal(validatePreviewRequest({ version: 2, values: { customer_name: "Ari", age: 30 } }), true);
    assert.equal(validatePreviewRequest({ values: { customer_name: { expression: "unsafe" } } }), false);
    const validateTestCallRequest = ajv.getSchema("customer-agents#/components/schemas/CustomerAgentTestCallRequest");
    assert.equal(validateTestCallRequest({ number: "+15551234567", variables: { customer_name: "Ari", is_returning: false } }), true);
    assert.equal(validateTestCallRequest({ number: "+15551234567", variables: { customer_name: ["Ari"] } }), false);
  });

  it("requires the current ETag and idempotency key on their guarded operations", () => {
    const updateParameters = contract.paths["/agents/{agentId}"].patch.parameters;
    assert(updateParameters.some((parameter) => parameter.$ref === "#/components/parameters/CustomerAgentIfMatch"));
    const etag = contract.components.parameters.CustomerAgentIfMatch;
    assert.equal(etag.required, true);
    assert.equal(new RegExp(etag.schema.pattern).test('"customer-agent:agent-1:v2"'), true);
    assert.equal(new RegExp(etag.schema.pattern).test('"customer-agent:agent-1:v0"'), false);
    const testCall = contract.paths["/agents/{agentId}/test-call"].post;
    assert.equal(testCall.parameters.some((parameter) => parameter.name === "Idempotency-Key" && parameter.required), true);
  });
});
