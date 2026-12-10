const { attachConnectorMetadataToTools } = require("./ConnectorRegistry");
const { getProviderToolCallingMode } = require("../providers/providerFlowPolicy");

const SPEKO_INITIAL_TOOL_SET = new Set([
  "kb_search",
  "runbook_lookup",
  "policy_lookup",
  "product_doc_lookup",
]);
const DEFAULT_TIMEOUT_MS = 3500;
const DEFAULT_RESULT_BYTES = 8 * 1024;

function createToolError(code, status = 400) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function validateFunctionArguments(value, schema, depth = 0) {
  if (depth > 12) throw createToolError("tool_arguments_too_deep");
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw createToolError("tool_schema_invalid", 500);
  }
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw createToolError("tool_arguments_invalid");
    }
    const properties = schema.properties || {};
    for (const [key, child] of Object.entries(value)) {
      if (!Object.hasOwn(properties, key)) {
        if (schema.additionalProperties === true) continue;
        if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
          validateFunctionArguments(child, schema.additionalProperties, depth + 1);
          continue;
        }
        throw createToolError("tool_arguments_unknown_property");
      }
    }
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) throw createToolError("tool_arguments_missing_property");
    }
    for (const [key, child] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) {
        validateFunctionArguments(child, properties[key], depth + 1);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        validateFunctionArguments(child, schema.additionalProperties, depth + 1);
      }
    }
  } else if (schema.type === "array") {
    if (!Array.isArray(value)) throw createToolError("tool_arguments_invalid");
    for (const child of value) validateFunctionArguments(child, schema.items, depth + 1);
  } else if (schema.type === "string") {
    if (typeof value !== "string" ||
        (schema.minLength !== undefined && value.length < schema.minLength) ||
        (schema.maxLength !== undefined && value.length > schema.maxLength)) {
      throw createToolError("tool_arguments_invalid");
    }
  } else if (schema.type === "integer") {
    if (!Number.isSafeInteger(value)) throw createToolError("tool_arguments_invalid");
  } else if (schema.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) throw createToolError("tool_arguments_invalid");
  } else if (schema.type === "boolean") {
    if (typeof value !== "boolean") throw createToolError("tool_arguments_invalid");
  } else if (schema.type === "null") {
    if (value !== null) throw createToolError("tool_arguments_invalid");
  } else {
    throw createToolError("tool_schema_unsupported", 500);
  }
  if (typeof value === "number" &&
      ((schema.minimum !== undefined && value < schema.minimum) ||
       (schema.maximum !== undefined && value > schema.maximum))) {
    throw createToolError("tool_arguments_invalid");
  }
  if (schema.enum && !schema.enum.some((entry) => entry === value)) {
    throw createToolError("tool_arguments_invalid");
  }
}

function getProviderFunctionManifest(provider, tools = [], options = {}) {
  const normalizedProvider = String(provider || "").trim().toLowerCase();
  const normalizedTools = attachConnectorMetadataToTools(tools);
  if (normalizedProvider === "speko") {
    return normalizedTools.filter((tool) => {
      const name = String(tool?.function?.name || "");
      return SPEKO_INITIAL_TOOL_SET.has(name) && tool.function?.connector?.class === "read";
    });
  }
  const mode = options.mode || getProviderToolCallingMode(normalizedProvider);
  if (mode === "native_runtime") {
    return normalizedTools;
  }
  return [];
}

class FunctionExecutionService {
  constructor(options = {}) {
    this.provider = String(options.provider || "").trim().toLowerCase();
    this.tools = getProviderFunctionManifest(this.provider, options.tools || [], options);
    this.maxDurationMs = Math.max(100, Math.min(30000, Number(options.maxDurationMs) || DEFAULT_TIMEOUT_MS));
    this.maxResultBytes = Math.max(256, Math.min(64 * 1024, Number(options.maxResultBytes) || DEFAULT_RESULT_BYTES));
    this.executionCounts = new Map();
    this.maxExecutions = Math.max(1, Math.min(32, Number(options.maxExecutions) || 8));
    this.authorizeExecution = typeof options.authorizeExecution === "function"
      ? options.authorizeExecution
      : null;
  }

  getTool(name) {
    const normalized = String(name || "").trim();
    return this.tools.find((tool) => tool.function?.name === normalized) || null;
  }

  validate(name, args) {
    const tool = this.getTool(name);
    if (!tool) throw createToolError("tool_not_allowed", 403);
    validateFunctionArguments(args, tool.function.parameters);
    return tool;
  }

  async execute({ name, args, callSid, handler }) {
    const tool = this.validate(name, args);
    if (this.authorizeExecution) {
      await this.authorizeExecution({ callSid, name, tool });
    }
    const count = this.executionCounts.get(String(callSid || "")) || 0;
    if (count >= this.maxExecutions) throw createToolError("tool_budget_exceeded", 429);
    if (!this.executionCounts.has(String(callSid || "")) && this.executionCounts.size >= 4096) {
      this.executionCounts.delete(this.executionCounts.keys().next().value);
    }
    this.executionCounts.set(String(callSid || ""), count + 1);
    if (typeof handler !== "function") throw createToolError("tool_runtime_unavailable", 503);
    const execution = Promise.resolve().then(() => handler({ callSid, tool, args }));
    // A timed-out write cannot be cancelled safely. Read-only calls are bounded here;
    // side-effecting handlers retain their own provider-specific timeout semantics.
    if (tool.function?.connector?.class !== "read") {
      const result = await execution;
      return this.serializeResult(result);
    }
    let timeoutId;
    const timeoutMs = Math.max(100, Math.min(
      this.maxDurationMs,
      Number(tool.function?.connector?.timeout_ms) || this.maxDurationMs,
    ));
    const timeout = new Promise((_resolve, reject) => {
      timeoutId = setTimeout(() => reject(createToolError("tool_timeout", 503)), timeoutMs);
    });
    try {
      return this.serializeResult(await Promise.race([execution, timeout]));
    } finally {
      clearTimeout(timeoutId);
    }
  }

  serializeResult(result) {
    const serialized = JSON.stringify(result === undefined ? null : result);
    if (Buffer.byteLength(serialized, "utf8") > this.maxResultBytes) {
      throw createToolError("tool_result_too_large", 502);
    }
    return JSON.parse(serialized);
  }
}

module.exports = {
  FunctionExecutionService,
  getProviderFunctionManifest,
  validateFunctionArguments,
  createToolError,
  SPEKO_INITIAL_TOOL_SET,
};
