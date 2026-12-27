const assert = require("node:assert/strict");
const {
  FunctionExecutionService,
  getProviderFunctionManifest,
  recordCallToolExecutionEvent,
  TOOL_OUTPUT_SECURITY_INSTRUCTION,
} = require("../../functions/FunctionExecutionService");
const { createPersistedCallToolAuthorizer } = require("../../core/callToolAuthorization");

const tools = [
  {
    type: "function",
    function: {
      name: "kb_search",
      description: "Search the knowledge base.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", minLength: 1 } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "crm_create_lead",
      parameters: {
        type: "object",
        properties: { fields: { type: "object", additionalProperties: true } },
        required: ["fields"],
      },
    },
  },
];

describe("provider-neutral function execution service", () => {
  it("gives Speko only the initial allowlisted read-only knowledge tools", () => {
    assert.deepEqual(
      getProviderFunctionManifest("speko", tools).map((tool) => tool.function.name),
      ["kb_search"],
    );
    assert.match(
      getProviderFunctionManifest("speko", tools)[0].function.description,
      new RegExp(TOOL_OUTPUT_SECURITY_INSTRUCTION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    assert.deepEqual(
      getProviderFunctionManifest("twilio", tools).map((tool) => tool.function.name),
      ["kb_search", "crm_create_lead"],
    );
    assert.deepEqual(getProviderFunctionManifest("unknown", tools), []);
  });

  it("validates arguments and executes through the shared handler with a bounded result", async () => {
    const service = new FunctionExecutionService({ provider: "speko", tools });
    const result = await service.execute({
      name: "kb_search",
      args: { query: "returns" },
      callSid: "call-1",
      handler: async ({ tool, args }) => ({ tool: tool.function.name, query: args.query }),
    });
    assert.deepEqual(result, { tool: "kb_search", query: "returns" });
    await assert.rejects(
      service.execute({ name: "kb_search", args: { query: "returns", extra: true }, handler: async () => ({}) }),
      { code: "tool_arguments_unknown_property" },
    );
    await assert.rejects(
      service.execute({ name: "crm_create_lead", args: { fields: {} }, handler: async () => ({}) }),
      { code: "tool_not_allowed", status: 403 },
    );
    const nativeService = new FunctionExecutionService({ provider: "twilio", tools });
    const nativeResult = await nativeService.execute({
      name: "crm_create_lead",
      args: { fields: { email: "person@example.test" } },
      callSid: "call-native",
      handler: async ({ tool }) => ({ tool: tool.function.name, accepted: true }),
    });
    assert.deepEqual(nativeResult, { tool: "crm_create_lead", accepted: true });
  });

  it("redacts common PII and credentials from structured and free-text tool output", async () => {
    const service = new FunctionExecutionService({ provider: "speko", tools });
    const result = await service.execute({
      name: "kb_search",
      args: { query: "privacy" },
      callSid: "call-redact",
      handler: async () => ({
        summary: "Contact alex@example.test, +12025550123, (202) 555-0123, or 202.555.0188. SSN 123-45-6789.",
        payment_reference: "4111 1111 1111 1111",
        customer_email: "alex@example.test",
        customer_name: "Alex Example",
        date_of_birth: "1980-01-02",
        bearer: "Bearer abcdefghijklmnop1234",
        public_note: "This harmless summary remains readable.",
      }),
    });

    assert.equal(result.summary,
      "Contact [REDACTED_EMAIL], [REDACTED_PHONE], [REDACTED_PHONE], or [REDACTED_PHONE]. SSN [REDACTED_SSN].");
    assert.equal(result.payment_reference, "[REDACTED_PAYMENT_CARD]");
    assert.equal(result.customer_email, "[REDACTED]");
    assert.equal(result.customer_name, "[REDACTED]");
    assert.equal(result.date_of_birth, "[REDACTED]");
    assert.equal(result.bearer, "Bearer [REDACTED_TOKEN]");
    assert.equal(result.public_note, "This harmless summary remains readable.");
    assert.doesNotMatch(JSON.stringify(result), /alex@example\.test|12025550123|202\) 555-0123|202\.555\.0188|123-45-6789|4111 1111 1111 1111|abcdefghijklmnop1234/);
  });

  it("returns a stable safe error for non-JSON-serializable tool output", async () => {
    const service = new FunctionExecutionService({ provider: "speko", tools });
    const circular = {};
    circular.self = circular;

    await assert.rejects(
      service.execute({
        name: "kb_search",
        args: { query: "serialization" },
        callSid: "call-invalid-result",
        handler: async () => circular,
      }),
      (error) => error.code === "tool_result_invalid" &&
        error.status === 502 &&
        error.message === "tool_result_invalid" &&
        !error.message.includes("circular"),
    );
  });

  it("does not propagate raw handler or authorization errors into tool output", async () => {
    const marker = "upstream connector detail with private value +15551234567";
    const handlerEvents = [];
    const service = new FunctionExecutionService({
      provider: "speko",
      tools,
      onExecutionEvent: async (event) => handlerEvents.push(event),
    });

    await assert.rejects(service.execute({
      name: "kb_search",
      args: { query: "error boundary" },
      callSid: "call-handler-error",
      handler: async () => { throw new Error(marker); },
    }), (error) => error.code === "tool_execution_failed" && error.message === "tool_execution_failed");
    assert.doesNotMatch(JSON.stringify(handlerEvents), /upstream connector detail|\+15551234567/);
    assert.equal(handlerEvents.at(-1).errorCode, "tool_execution_failed");
    const hostileError = new Proxy(Object.create(null), {
      get(_target, property) {
        if (property === "message") throw new Error(marker);
        return undefined;
      },
    });
    await assert.rejects(service.execute({
      name: "kb_search",
      args: { query: "hostile error object" },
      callSid: "call-hostile-error",
      handler: async () => { throw hostileError; },
    }), (error) => error.code === "tool_execution_failed" && error.message === "tool_execution_failed");

    const authorizationService = new FunctionExecutionService({
      provider: "speko",
      tools,
      authorizeExecution: async () => { throw new Error(marker); },
    });
    await assert.rejects(authorizationService.execute({
      name: "kb_search",
      args: { query: "authorization boundary" },
      callSid: "call-authorization-error",
      handler: async () => ({ result: "must not execute" }),
    }), (error) => error.code === "tool_execution_failed" && error.message === "tool_execution_failed");
  });

  it("enforces per-call execution budgets", async () => {
    const service = new FunctionExecutionService({ provider: "speko", tools, maxExecutions: 1 });
    await service.execute({ name: "kb_search", args: { query: "first" }, callSid: "call-2", handler: async () => null });
    await assert.rejects(
      service.execute({ name: "kb_search", args: { query: "second" }, callSid: "call-2", handler: async () => null }),
      { code: "tool_budget_exceeded", status: 429 },
    );
  });

  it("runs persisted-call authorization before invoking a tool handler", async () => {
    const handlerCalls = [];
    const service = new FunctionExecutionService({
      provider: "twilio",
      tools,
      authorizeExecution: async ({ callSid, name }) => {
        handlerCalls.push(`authorize:${callSid}:${name}`);
        const error = new Error("customer_call_tools_disabled");
        error.code = "customer_call_tools_disabled";
        error.status = 403;
        throw error;
      },
    });

    await assert.rejects(
      service.execute({
        name: "kb_search",
        args: { query: "returns" },
        callSid: "customer-call",
        handler: async () => handlerCalls.push("execute"),
      }),
      { code: "customer_call_tools_disabled", status: 403 },
    );
    assert.deepEqual(handlerCalls, ["authorize:customer-call:kb_search"]);
  });

  it("keeps customer-owned calls deny-all through the provider execution path", async () => {
    const rows = new Map([
      ["workspace-call", { call_sid: "workspace-call", organization_id: "workspace-a" }],
      ["agent-call", { call_sid: "agent-call", customer_agent_id: "agent-a" }],
      ["flagged-call", { call_sid: "flagged-call", customer_owned_call: true }],
    ]);
    const authorizeExecution = createPersistedCallToolAuthorizer({
      getCall: async (callSid) => rows.get(callSid) || null,
    });
    const executions = [];
    const auditEvents = [];
    const service = new FunctionExecutionService({
      provider: "twilio",
      tools,
      authorizeExecution,
      onExecutionEvent: async (event) => auditEvents.push(event),
    });

    for (const callSid of rows.keys()) {
      await assert.rejects(service.execute({
        name: "kb_search",
        args: { query: "customer-owned content" },
        callSid,
        handler: async () => {
          executions.push(callSid);
          return { result: "must not execute" };
        },
      }), { code: "customer_call_tools_disabled", status: 403 });
    }

    assert.deepEqual(executions, []);
    assert.deepEqual(auditEvents, []);
  });

  it("denies provider tool execution for persisted terminal calls before dispatch", async () => {
    const rows = new Map([
      ["completed-call", { call_sid: "completed-call", call_status: "completed" }],
      ["expired-call", { call_sid: "expired-call", call_status: "expired" }],
    ]);
    const authorizeExecution = createPersistedCallToolAuthorizer({
      getCall: async (callSid) => rows.get(callSid) || null,
    });
    const executions = [];
    const auditEvents = [];
    const service = new FunctionExecutionService({
      provider: "twilio",
      tools,
      authorizeExecution,
      onExecutionEvent: async (event) => auditEvents.push(event),
    });

    for (const callSid of rows.keys()) {
      await assert.rejects(service.execute({
        name: "kb_search",
        args: { query: "late callback" },
        callSid,
        handler: async () => {
          executions.push(callSid);
          return { result: "must not execute" };
        },
      }), { code: "tool_call_terminal", status: 403 });
    }

    assert.deepEqual(executions, []);
    assert.deepEqual(auditEvents, []);
  });

  it("records tool invocation lifecycle markers without arguments or result data", async () => {
    const recorded = [];
    const db = {
      updateCallState: async (callSid, state, data) => recorded.push({ callSid, state, data }),
    };
    const service = new FunctionExecutionService({
      provider: "speko",
      tools,
      onExecutionEvent: (event) => recordCallToolExecutionEvent(db, event),
    });
    await service.execute({
      name: "kb_search",
      args: { query: "private search query" },
      callSid: "tool-call-1",
      handler: async () => ({ privateResult: "not stored in timeline" }),
    });
    await assert.rejects(service.execute({
      name: "kb_search",
      args: { query: "another private query" },
      callSid: "tool-call-2",
      handler: async () => {
        const error = new Error("private handler detail");
        error.code = "tool_fixture_failed";
        throw error;
      },
    }), { code: "tool_execution_failed" });

    assert.deepEqual(recorded.map((entry) => [entry.callSid, entry.state]), [
      ["tool-call-1", "tool_invocation_started"],
      ["tool-call-1", "tool_invocation_completed"],
      ["tool-call-2", "tool_invocation_started"],
      ["tool-call-2", "tool_invocation_failed"],
    ]);
    const serialized = JSON.stringify(recorded);
    assert.doesNotMatch(serialized, /private search query|privateResult|private handler detail|another private query/);
    assert.match(serialized, /tool_execution_failed/);
  });
});
