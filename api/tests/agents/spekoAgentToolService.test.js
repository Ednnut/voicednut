const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { connectorPackTools } = require("../../functions/ConnectorPacks");
const { FunctionExecutionService } = require("../../functions/FunctionExecutionService");
const {
  createSpekoAgentToolAllowlistResolver,
  createSpekoAgentToolHandler,
  isCustomerProviderToolsetAllowed,
  validateToolEnvelope,
} = require("../../functions/spekoAgentToolService");

function makeSignedRequest(payload, secret, overrides = {}) {
  const rawBody = JSON.stringify(payload);
  const webhookId = overrides.webhookId || payload.idempotency_key;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = crypto
    .createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(`${webhookId}.${timestamp}.${rawBody}`, "utf8")
    .digest("base64");
  return {
    rawBody,
    body: JSON.parse(rawBody),
    headers: {
      "webhook-id": webhookId,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,${signature}`,
    },
  };
}

function makeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function payload(overrides = {}) {
  return {
    tool: "kb_search",
    args: { query: "password reset", max_results: 2 },
    session_id: "session_123",
    tool_call_id: "tool_call_456",
    idempotency_key: "session_123:tool_call_456",
    ...overrides,
  };
}

describe("Speko agent tool callbacks", () => {
  const secret = "0123456789abcdef0123456789abcdef";

  function createHandler(options = {}) {
    const calls = { resolve: 0, reserve: 0, execute: 0, release: 0 };
    const handler = createSpekoAgentToolHandler({
      config: {
        speko: {
          enabled: true,
          agentToolsEnabled: true,
          agentToolWebhookSecret: secret,
          ...(options.spekoConfig || {}),
        },
      },
      customerKnowledgeToolsEnabled: options.customerKnowledgeToolsEnabled === true,
      hasCustomerKnowledgeToolAccess: options.hasCustomerKnowledgeToolAccess,
      executionService: options.executionService,
      getDb: () => options.db,
      resolveAllowedTools: options.resolveAllowedTools || (async () =>
        options.allowedTools || new Set(["kb_search", "runbook_lookup", "policy_lookup", "product_doc_lookup"])),
      resolveSessionCall: async () => {
        calls.resolve += 1;
        return options.call || {
          call_sid: "speko_internal_1",
          provider: "speko",
          speko_agent_id: "agent_1",
          status: "in-progress",
        };
      },
      shouldProcessToolCall: async () => {
        calls.reserve += 1;
        return options.reserved !== false;
      },
      releaseToolCall: async () => {
        calls.release += 1;
      },
      executeTool: async (input) => {
        calls.execute += 1;
        if (options.executeTool) return options.executeTool(input);
        return { status: "ok", source: "mock", result_count: 1 };
      },
    });
    return { handler, calls };
  }

  it("verifies the raw tool secret and dispatches only the configured read tool", async () => {
    const { handler, calls } = createHandler();
    const response = makeResponse();
    await handler(makeSignedRequest(payload(), secret), response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { status: "ok", source: "mock", result_count: 1 });
    assert.deepEqual(calls, { resolve: 1, reserve: 1, execute: 1, release: 0 });
  });

  it("records Speko tool lifecycle metadata without storing the tool query or result", async () => {
    const recorded = [];
    const { handler } = createHandler({
      db: {
        updateCallState: async (callSid, state, data) => recorded.push({ callSid, state, data }),
      },
      executeTool: async () => ({ result: "private tool output" }),
    });
    const response = makeResponse();
    await handler(makeSignedRequest(payload(), secret), response);

    assert.equal(response.statusCode, 200);
    assert.deepEqual(recorded.map((entry) => entry.state), [
      "tool_invocation_started",
      "tool_invocation_completed",
    ]);
    assert.deepEqual(recorded[0].data, {
      provider: "speko",
      tool: "kb_search",
      duration_ms: 0,
    });
    assert.doesNotMatch(JSON.stringify(recorded), /password reset|private tool output/);
  });

  it("resolves an allowlist only from the selected agent's installed Voicednut webhook tools", async () => {
    const requested = [];
    const resolveAllowedTools = createSpekoAgentToolAllowlistResolver({
      webhookUrl: "https://api.example.test/webhook/speko/tools",
      allowedNames: ["kb_search", "runbook_lookup", "policy_lookup", "product_doc_lookup"],
      listAgentTools: async (agentId, options) => {
        requested.push({ agentId, available: options.available, hasSignal: options.signal instanceof AbortSignal });
        return [
          { name: "kb_search", source: { kind: "webhook", url: "https://api.example.test/webhook/speko/tools/" } },
          { name: "runbook_lookup", source: { kind: "webhook", url: "https://other.example.test/webhook/speko/tools" } },
          { name: "crm_lookup_account", source: { kind: "webhook", url: "https://api.example.test/webhook/speko/tools" } },
          { name: "policy_lookup", source: { kind: "native", url: "https://api.example.test/webhook/speko/tools" } },
        ];
      },
    });

    const allowed = await resolveAllowedTools({ speko_agent_id: "agent_sales" });
    assert.deepEqual(requested, [{ agentId: "agent_sales", available: true, hasSignal: true }]);
    assert.deepEqual([...allowed], ["kb_search"]);
  });

  it("permits only the exact read-only knowledge webhook in staged customer tool preflight", () => {
    const webhookUrl = "https://api.example.test/webhook/speko/tools";
    assert.equal(isCustomerProviderToolsetAllowed([], { webhookUrl }), true);
    assert.equal(isCustomerProviderToolsetAllowed([
      { name: "kb_search", source: { kind: "webhook", url: `${webhookUrl}/` } },
    ], { webhookUrl }), false);
    assert.equal(isCustomerProviderToolsetAllowed([
      { name: "kb_search", source: { kind: "webhook", url: `${webhookUrl}/` } },
    ], { webhookUrl, knowledgeToolsEnabled: true }), true);
    assert.equal(isCustomerProviderToolsetAllowed([
      { name: "kb_search", source: { kind: "webhook", url: webhookUrl } },
      { name: "runbook_lookup", source: { kind: "webhook", url: webhookUrl } },
    ], { webhookUrl, knowledgeToolsEnabled: true }), false);
    assert.equal(isCustomerProviderToolsetAllowed([
      { name: "kb_search", source: { kind: "webhook", url: "https://other.example.test/tools" } },
    ], { webhookUrl, knowledgeToolsEnabled: true }), false);
    assert.equal(isCustomerProviderToolsetAllowed([
      { name: "kb_search", source: { kind: "native", url: webhookUrl } },
    ], { webhookUrl, knowledgeToolsEnabled: true }), false);
  });

  it("denies tools absent from the call's assigned agent before idempotency reservation", async () => {
    const denied = createHandler({ allowedTools: new Set(["runbook_lookup"]) });
    const response = makeResponse();

    await denied.handler(makeSignedRequest(payload(), secret), response);

    assert.equal(response.statusCode, 403);
    assert.deepEqual(response.body, { error: "speko_tool_not_allowed_for_agent" });
    assert.deepEqual(denied.calls, { resolve: 1, reserve: 0, execute: 0, release: 0 });
  });

  it("fails closed when the assigned agent tool list cannot be verified", async () => {
    const unavailable = createHandler({
      resolveAllowedTools: async () => { throw new Error("provider read unavailable"); },
    });
    const response = makeResponse();

    await unavailable.handler(makeSignedRequest(payload(), secret), response);

    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.body, { error: "speko_tool_agent_allowlist_unavailable" });
    assert.deepEqual(unavailable.calls, { resolve: 1, reserve: 0, execute: 0, release: 0 });
  });

  it("rejects invalid signatures, unknown tools, and extra argument properties before dispatch", async () => {
    const { handler, calls } = createHandler();
    const invalidSignature = makeSignedRequest(payload(), secret);
    invalidSignature.headers["webhook-signature"] = "v1,AAAA";
    const denied = makeResponse();
    await handler(invalidSignature, denied);
    assert.equal(denied.statusCode, 401);

    const unknownTool = makeResponse();
    await handler(
      makeSignedRequest(payload({ tool: "start_payment" }), secret),
      unknownTool,
    );
    assert.equal(unknownTool.statusCode, 403);

    const unknownArgs = makeResponse();
    await handler(
      makeSignedRequest(payload({ args: { query: "password reset", destination: "+15551234567" } }), secret),
      unknownArgs,
    );
    assert.equal(unknownArgs.statusCode, 400);
    assert.equal(calls.reserve, 0);
    assert.equal(calls.execute, 0);
  });

  it("fails closed when disabled, unsigned, or attached to a non-Speko or terminal call", async () => {
    const disabled = createHandler({ spekoConfig: { agentToolsEnabled: false } });
    const disabledResponse = makeResponse();
    await disabled.handler(makeSignedRequest(payload(), secret), disabledResponse);
    assert.equal(disabledResponse.statusCode, 404);
    assert.equal(disabled.calls.execute, 0);

    const missingSecret = createHandler({ spekoConfig: { agentToolWebhookSecret: "" } });
    const missingSecretResponse = makeResponse();
    await missingSecret.handler(makeSignedRequest(payload(), secret), missingSecretResponse);
    assert.equal(missingSecretResponse.statusCode, 401);
    assert.equal(missingSecret.calls.execute, 0);

    for (const call of [
      { call_sid: "twilio_call_1", provider: "twilio", status: "in-progress" },
      { call_sid: "speko_call_2", provider: "speko", status: "completed" },
      { call_sid: "speko_call_3", provider: "speko", status: "expired" },
    ]) {
      const unauthorized = createHandler({ call });
      const response = makeResponse();
      await unauthorized.handler(makeSignedRequest(payload(), secret), response);
      assert.equal(response.statusCode, 403);
      assert.equal(unauthorized.calls.reserve, 0);
      assert.equal(unauthorized.calls.execute, 0);
    }
  });

  it("denies tool execution for customer-owned calls before reserving or dispatching", async () => {
    for (const call of [
      {
        call_sid: "speko_customer_call_1",
        provider: "speko",
        status: "in-progress",
        organization_id: "org_customer_1",
      },
      {
        call_sid: "speko_customer_call_2",
        provider: "speko",
        status: "in-progress",
        customer_agent_id: "agent_customer_1",
      },
    ]) {
      const unauthorized = createHandler({ call });
      const response = makeResponse();

      await unauthorized.handler(makeSignedRequest(payload(), secret), response);

      assert.equal(response.statusCode, 403);
      assert.deepEqual(response.body, { error: "speko_tool_session_not_authorized" });
      assert.deepEqual(unauthorized.calls, { resolve: 1, reserve: 0, execute: 0, release: 0 });
    }
  });

  it("keeps customer knowledge tools default-off and requires an exact owned revision when enabled", async () => {
    const customerCall = {
      call_sid: "speko_customer_call_knowledge",
      provider: "speko",
      status: "in-progress",
      organization_id: "org_customer_1",
      customer_agent_id: "agent_customer_1",
      customer_agent_version_id: "version_customer_1",
    };
    const disabled = createHandler({ call: customerCall });
    const disabledResponse = makeResponse();
    await disabled.handler(makeSignedRequest(payload(), secret), disabledResponse);
    assert.equal(disabledResponse.statusCode, 403);
    assert.equal(disabled.calls.reserve, 0);

    let accessCall = null;
    const allowed = createHandler({
      call: customerCall,
      customerKnowledgeToolsEnabled: true,
      hasCustomerKnowledgeToolAccess: async (call) => {
        accessCall = call;
        return call.customer_agent_version_id === "version_customer_1";
      },
      executeTool: async ({ call, tool, args }) => ({
        workspace: call.organization_id,
        revision: call.customer_agent_version_id,
        tool,
        query: args.query,
      }),
    });
    const allowedResponse = makeResponse();
    await allowed.handler(makeSignedRequest(payload(), secret), allowedResponse);
    assert.equal(allowedResponse.statusCode, 200);
    assert.deepEqual(allowedResponse.body, {
      workspace: "org_customer_1",
      revision: "version_customer_1",
      tool: "kb_search",
      query: "password reset",
    });
    assert.equal(accessCall, customerCall);

    const wrongRevision = createHandler({
      call: customerCall,
      customerKnowledgeToolsEnabled: true,
      hasCustomerKnowledgeToolAccess: async () => false,
    });
    const wrongRevisionResponse = makeResponse();
    await wrongRevision.handler(makeSignedRequest(payload(), secret), wrongRevisionResponse);
    assert.equal(wrongRevisionResponse.statusCode, 403);
    assert.deepEqual(wrongRevision.calls, { resolve: 1, reserve: 0, execute: 0, release: 0 });
  });

  it("deduplicates Speko's stable idempotency key and releases failed work for retry", async () => {
    const duplicate = createHandler({ reserved: false });
    const duplicateResponse = makeResponse();
    await duplicate.handler(makeSignedRequest(payload(), secret), duplicateResponse);
    assert.equal(duplicateResponse.statusCode, 200);
    assert.equal(duplicateResponse.body.status, "duplicate");
    assert.equal(duplicate.calls.execute, 0);

    const failed = createHandler({ executeTool: async () => { throw new Error("mock failure"); } });
    const failedResponse = makeResponse();
    await failed.handler(makeSignedRequest(payload(), secret), failedResponse);
    assert.equal(failedResponse.statusCode, 502);
    assert.equal(failed.calls.release, 1);
  });

  it("rejects oversized callback bodies before call lookup or tool dispatch", async () => {
    const { handler, calls } = createHandler();
    const request = makeSignedRequest(payload(), secret);
    request.rawBody = "x".repeat((32 * 1024) + 1);
    const response = makeResponse();

    await handler(request, response);

    assert.equal(response.statusCode, 413);
    assert.deepEqual(response.body, { error: "speko_tool_payload_too_large" });
    assert.deepEqual(calls, { resolve: 0, reserve: 0, execute: 0, release: 0 });
  });

  it("bounds tool output and returns only a stable error code", async () => {
    const { handler, calls } = createHandler({
      executeTool: async () => ({ result: "private-result-".repeat(1000) }),
    });
    const response = makeResponse();

    await handler(makeSignedRequest(payload(), secret), response);

    assert.equal(response.statusCode, 502);
    assert.deepEqual(response.body, { error: "speko_tool_result_too_large" });
    assert.equal(calls.execute, 1);
    assert.equal(calls.release, 1);
    assert.doesNotMatch(JSON.stringify(response.body), /private-result/);
  });

  it("times out a stalled read tool and releases its idempotency reservation", async () => {
    const { handler, calls } = createHandler({
      executionService: new FunctionExecutionService({
        provider: "speko",
        tools: connectorPackTools,
        maxDurationMs: 150,
        maxResultBytes: 8 * 1024,
        maxExecutions: 8,
      }),
      executeTool: () => new Promise(() => {}),
    });
    const response = makeResponse();

    await handler(makeSignedRequest(payload(), secret), response);

    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.body, { error: "speko_tool_timeout" });
    assert.equal(calls.execute, 1);
    assert.equal(calls.release, 1);
  });

  it("enforces the documented session/call idempotency contract", () => {
    assert.throws(
      () => validateToolEnvelope(payload({ idempotency_key: "other" })),
      { code: "speko_tool_payload_invalid" },
    );
    assert.throws(
      () => validateToolEnvelope(payload({ tool: "crm_lookup_account" })),
      { code: "speko_tool_not_allowed", status: 403 },
    );
  });
});
