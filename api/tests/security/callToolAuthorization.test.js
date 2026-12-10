const assert = require("node:assert/strict");
const {
  createPersistedCallToolAuthorizer,
  createDenyAllFunctionSystem,
  isCustomerOwnedCall,
} = require("../../core/callToolAuthorization");
const { __testables } = require("../../app");

describe("persisted call tool authorization", () => {
  afterEach(() => {
    __testables.setDbForTests(null);
  });

  it("recognizes workspace- and agent-owned calls and removes every tool on hydration", async () => {
    assert.equal(isCustomerOwnedCall({ organization_id: "org_1" }), true);
    assert.equal(isCustomerOwnedCall({ customer_agent_id: "agent_1" }), true);
    assert.equal(isCustomerOwnedCall({ organization_id: null, customer_agent_id: null }), false);

    __testables.setDbForTests({
      getCall: async () => ({
        call_sid: "customer-hydrated-call",
        provider: "twilio",
        prompt: "Customer prompt",
        first_message: "Hello",
        organization_id: "org_1",
        customer_agent_id: "agent_1",
      }),
      getLatestCallState: async () => null,
    });

    const hydrated = await __testables.hydrateCallConfigFromDb("customer-hydrated-call");

    assert.equal(hydrated.callConfig.customer_owned_call, true);
    assert.equal(hydrated.callConfig.function_count, 0);
    assert.deepEqual(hydrated.functionSystem.functions, []);
    assert.deepEqual(hydrated.functionSystem.implementations, {});
  });

  it("rejects customer-owned and missing calls but preserves existing operator calls", async () => {
    const rows = new Map([
      ["customer-org", { call_sid: "customer-org", organization_id: "org_1" }],
      ["customer-agent", { call_sid: "customer-agent", customer_agent_id: "agent_1" }],
      ["operator", { call_sid: "operator", organization_id: null, customer_agent_id: null }],
    ]);
    const authorize = createPersistedCallToolAuthorizer({
      getCall: async (callSid) => rows.get(callSid) || null,
    });

    await assert.rejects(authorize({ callSid: "customer-org" }), {
      code: "customer_call_tools_disabled",
      status: 403,
    });
    await assert.rejects(authorize({ callSid: "customer-agent" }), {
      code: "customer_call_tools_disabled",
      status: 403,
    });
    await assert.rejects(authorize({ callSid: "missing" }), {
      code: "tool_call_not_found",
      status: 403,
    });
    assert.equal((await authorize({ callSid: "operator" })).call_sid, "operator");
  });

  it("fails closed when persisted ownership cannot be checked", async () => {
    const authorize = createPersistedCallToolAuthorizer({
      getCall: async () => { throw new Error("database unavailable"); },
    });
    await assert.rejects(authorize({ callSid: "call-1" }), {
      code: "tool_authorization_unavailable",
      status: 503,
    });

    const emptySystem = createDenyAllFunctionSystem({
      context: { industry: "customer" },
      functions: [{ function: { name: "operator_tool" } }],
      implementations: { operator_tool: async () => ({ ok: true }) },
    });
    assert.deepEqual(emptySystem, {
      context: { industry: "customer" },
      functions: [],
      implementations: {},
    });
  });
});
