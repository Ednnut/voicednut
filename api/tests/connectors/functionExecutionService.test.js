const assert = require("node:assert/strict");
const {
  FunctionExecutionService,
  getProviderFunctionManifest,
} = require("../../functions/FunctionExecutionService");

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
});
