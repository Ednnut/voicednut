const crypto = require("node:crypto");
const { connectorPackTools } = require("../functions/ConnectorPacks");
const {
  FunctionExecutionService,
  SPEKO_INITIAL_TOOL_SET,
  recordCallToolExecutionEvent,
  validateFunctionArguments,
} = require("../functions/FunctionExecutionService");
const { verifySpekoAgentToolWebhook } = require("../providers/telephony/spekoWebhookSecurity");
const { isCustomerOwnedCall, isTerminalCall } = require("../core/callToolAuthorization");

const TOOL_TIMEOUT_MS = 3500;
const TOOL_ALLOWLIST_LOOKUP_TIMEOUT_MS = 1500;
const MAX_REQUEST_BYTES = 32 * 1024;
const MAX_RESULT_BYTES = 8 * 1024;
const ALLOWED_TOOL_NAMES = SPEKO_INITIAL_TOOL_SET;
const ALLOWED_ENVELOPE_KEYS = new Set([
  "tool",
  "args",
  "idempotency_key",
  "session_id",
  "tool_call_id",
]);

const functionExecutionService = new FunctionExecutionService({
  provider: "speko",
  tools: connectorPackTools,
  maxDurationMs: TOOL_TIMEOUT_MS,
  maxResultBytes: MAX_RESULT_BYTES,
  maxExecutions: 8,
});

function fail(code, status = 400) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function validateJsonValue(value, schema, path = "args", depth = 0) {
  try {
    validateFunctionArguments(value, schema, depth);
  } catch (error) {
    const codes = {
      tool_arguments_invalid: "speko_tool_arguments_invalid",
      tool_arguments_unknown_property: "speko_tool_arguments_unknown_property",
      tool_arguments_missing_property: "speko_tool_arguments_missing_property",
      tool_arguments_too_deep: "speko_tool_arguments_too_deep",
      tool_schema_invalid: "speko_tool_schema_invalid",
      tool_schema_unsupported: "speko_tool_schema_unsupported",
    };
    error.code = codes[error.code] || error.code;
    throw error;
  }
}

function validateToolEnvelope(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw fail("speko_tool_payload_invalid");
  }
  if (Object.keys(payload).some((key) => !ALLOWED_ENVELOPE_KEYS.has(key))) {
    throw fail("speko_tool_payload_invalid");
  }
  const toolName = String(payload.tool || "");
  if (!ALLOWED_TOOL_NAMES.has(toolName) || !functionExecutionService.getTool(toolName)) {
    throw fail("speko_tool_not_allowed", 403);
  }
  const sessionId = String(payload.session_id || "");
  const toolCallId = String(payload.tool_call_id || "");
  const idempotencyKey = String(payload.idempotency_key || "");
  if (
    !sessionId || sessionId.length > 256 ||
    !toolCallId || toolCallId.length > 256 ||
    !idempotencyKey || idempotencyKey.length > 600 ||
    idempotencyKey !== `${sessionId}:${toolCallId}`
  ) {
    throw fail("speko_tool_payload_invalid");
  }
  validateJsonValue(payload.args, functionExecutionService.getTool(toolName).function.parameters);
  return { toolName, sessionId, idempotencyKey };
}

function normalizeWebhookUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    return url.toString().replace(/\/$/, "");
  } catch (_error) {
    return null;
  }
}

function isCustomerProviderToolsetAllowed(tools, options = {}) {
  if (!Array.isArray(tools)) return false;
  if (options.knowledgeToolsEnabled !== true) return tools.length === 0;
  if (tools.length !== 1 || String(tools[0]?.name || "").trim() !== "kb_search") return false;
  const expectedWebhookUrl = normalizeWebhookUrl(options.webhookUrl);
  const source = tools[0]?.source && typeof tools[0].source === "object" ? tools[0].source : {};
  const sourceType = String(source.kind || source.type || "").trim().toLowerCase();
  return expectedWebhookUrl !== null && sourceType === "webhook" &&
    normalizeWebhookUrl(source.url) === expectedWebhookUrl;
}

function createSpekoAgentToolAllowlistResolver(options = {}) {
  const listAgentTools = options.listAgentTools;
  const expectedWebhookUrl = normalizeWebhookUrl(options.webhookUrl);
  const allowedNames = options.allowedNames instanceof Set
    ? options.allowedNames
    : new Set(Array.isArray(options.allowedNames) ? options.allowedNames : []);
  return async function resolveSpekoAgentToolAllowlist(call) {
    const agentId = String(call?.speko_agent_id || "").trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(agentId) || !expectedWebhookUrl || typeof listAgentTools !== "function") {
      throw fail("speko_tool_agent_allowlist_unavailable", 503);
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TOOL_ALLOWLIST_LOOKUP_TIMEOUT_MS);
    let rows;
    try {
      rows = await listAgentTools(agentId, { available: true, signal: controller.signal });
    } finally {
      clearTimeout(timeoutId);
    }
    if (!Array.isArray(rows)) throw fail("speko_tool_agent_allowlist_unavailable", 503);
    return new Set(rows.filter((tool) => {
      const source = tool?.source && typeof tool.source === "object" ? tool.source : {};
      const sourceType = String(source.kind || source.type || "").trim().toLowerCase();
      const sourceUrl = normalizeWebhookUrl(source.url);
      const name = String(tool?.name || "").trim();
      return sourceType === "webhook" && sourceUrl === expectedWebhookUrl && allowedNames.has(name);
    }).map((tool) => String(tool.name).trim()));
  };
}

function createSpekoAgentToolHandler(ctx = {}) {
  const executionService = ctx.executionService || functionExecutionService;
  return async function handleSpekoAgentTool(req, res) {
    const spekoConfig = ctx.config?.speko || {};
    const secret = String(spekoConfig.agentToolWebhookSecret || "");
    if (spekoConfig.agentToolsEnabled !== true || spekoConfig.enabled !== true) {
      return res.status(404).json({ error: "speko_agent_tools_disabled" });
    }
    if (Buffer.byteLength(String(req.rawBody || ""), "utf8") > MAX_REQUEST_BYTES) {
      return res.status(413).json({ error: "speko_tool_payload_too_large" });
    }
    if (!verifySpekoAgentToolWebhook({
      secret,
      headers: req.headers,
      rawBody: req.rawBody,
      toleranceSeconds: spekoConfig.webhookToleranceSeconds,
    })) {
      return res.status(401).json({ error: "invalid_speko_tool_signature" });
    }

    let payload;
    try {
      payload = JSON.parse(String(req.rawBody || ""));
    } catch (_error) {
      return res.status(400).json({ error: "speko_tool_payload_invalid" });
    }

    let envelope;
    try {
      envelope = validateToolEnvelope(payload);
      const webhookId = String(req.headers?.["webhook-id"] || "");
      if (!webhookId || webhookId !== envelope.idempotencyKey) {
        throw fail("speko_tool_idempotency_mismatch");
      }
    } catch (error) {
      return res.status(error.status || 400).json({ error: error.code || "speko_tool_payload_invalid" });
    }

    if (typeof ctx.resolveSessionCall !== "function" || typeof ctx.shouldProcessToolCall !== "function") {
      return res.status(503).json({ error: "speko_tool_runtime_unavailable" });
    }

    let call;
    try {
      call = await ctx.resolveSessionCall(envelope.sessionId);
    } catch (_error) {
      return res.status(503).json({ error: "speko_tool_call_lookup_failed" });
    }
    const customerOwned = isCustomerOwnedCall(call);
    if (
      !call ||
      String(call.provider || "").toLowerCase() !== "speko" ||
      isTerminalCall(call) ||
      (customerOwned && ctx.customerKnowledgeToolsEnabled !== true)
    ) {
      return res.status(403).json({ error: "speko_tool_session_not_authorized" });
    }
    if (customerOwned && [call.organization_id, call.customer_agent_id, call.customer_agent_version_id]
      .some((value) => typeof value !== "string" || !value.trim())) {
      return res.status(403).json({ error: "speko_tool_session_not_authorized" });
    }

    if (typeof ctx.resolveAllowedTools !== "function") {
      return res.status(503).json({ error: "speko_tool_agent_allowlist_unavailable" });
    }
    let allowedTools;
    try {
      allowedTools = await ctx.resolveAllowedTools(call);
    } catch (_error) {
      return res.status(503).json({ error: "speko_tool_agent_allowlist_unavailable" });
    }
    if (!(allowedTools instanceof Set) || !allowedTools.has(envelope.toolName)) {
      return res.status(403).json({ error: "speko_tool_not_allowed_for_agent" });
    }
    if (customerOwned) {
      if (envelope.toolName !== "kb_search") {
        return res.status(403).json({ error: "speko_tool_not_allowed_for_agent" });
      }
      if (typeof ctx.hasCustomerKnowledgeToolAccess !== "function") {
        return res.status(503).json({ error: "speko_tool_agent_allowlist_unavailable" });
      }
      try {
        if (await ctx.hasCustomerKnowledgeToolAccess(call) !== true) {
          return res.status(403).json({ error: "speko_tool_not_allowed_for_agent" });
        }
      } catch (_error) {
        return res.status(503).json({ error: "speko_tool_agent_allowlist_unavailable" });
      }
    }

    let reserved = false;
    try {
      reserved = await ctx.shouldProcessToolCall(envelope.idempotencyKey);
    } catch (_error) {
      return res.status(503).json({ error: "speko_tool_idempotency_unavailable" });
    }
    if (!reserved) {
      return res.status(200).json({ status: "duplicate", idempotency_key: envelope.idempotencyKey });
    }

    try {
      if (typeof ctx.executeTool !== "function") throw fail("speko_tool_runtime_unavailable", 503);
      const result = await executionService.execute({
        name: envelope.toolName,
        args: payload.args,
        callSid: call.call_sid,
        onExecutionEvent: (event) => {
          const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
          return recordCallToolExecutionEvent(db, event);
        },
        handler: ({ callSid, tool, args }) => ctx.executeTool({
          call,
          callSid,
          tool: tool.function.name,
          args,
        }),
      });
      const serialized = JSON.stringify(result === undefined ? null : result);
      if (Buffer.byteLength(serialized, "utf8") > MAX_RESULT_BYTES) {
        throw fail("speko_tool_result_too_large", 502);
      }
      console.info("speko_agent_tool_completed", {
        tool: envelope.toolName,
        call_id_hash: crypto.createHash("sha256").update(call.call_sid).digest("hex").slice(0, 12),
        idempotency_key_present: true,
      });
      return res.status(200).json(JSON.parse(serialized));
    } catch (error) {
      await ctx.releaseToolCall?.(envelope.idempotencyKey).catch(() => {});
      const spekoCodes = {
        tool_not_allowed: "speko_tool_not_allowed",
        tool_timeout: "speko_tool_timeout",
        tool_budget_exceeded: "speko_tool_budget_exceeded",
        tool_runtime_unavailable: "speko_tool_runtime_unavailable",
        tool_result_too_large: "speko_tool_result_too_large",
      };
      console.warn("speko_agent_tool_failed", {
        tool: envelope.toolName,
        code: spekoCodes[error?.code] || error?.code || "speko_tool_execution_failed",
      });
      return res.status(error.status || 503).json({
        error: spekoCodes[error?.code] || error.code || "speko_tool_execution_failed",
      });
    } finally {
    }
  };
}

module.exports = {
  ALLOWED_TOOL_NAMES,
  createSpekoAgentToolHandler,
  createSpekoAgentToolAllowlistResolver,
  isCustomerProviderToolsetAllowed,
  normalizeWebhookUrl,
  validateJsonValue,
  validateToolEnvelope,
  functionExecutionService,
};
