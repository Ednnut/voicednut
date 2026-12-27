"use strict";

const TERMINAL_CALL_STATUSES = new Set([
  "completed",
  "failed",
  "busy",
  "no-answer",
  "canceled",
  "cancelled",
  "ended",
  "expired",
]);

function createAuthorizationError(code, status) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function isCustomerOwnedCall(call) {
  return (
    call?.customer_owned_call === true ||
    (call?.organization_id !== null && call?.organization_id !== undefined) ||
    (call?.customer_agent_id !== null && call?.customer_agent_id !== undefined)
  );
}

function isTerminalCall(call) {
  const status = String(call?.status || call?.call_status || "").trim().toLowerCase();
  return TERMINAL_CALL_STATUSES.has(status);
}

function createDenyAllFunctionSystem(functionSystem = {}) {
  return {
    context: functionSystem?.context || {},
    functions: [],
    implementations: {},
  };
}

function createPersistedCallToolAuthorizer({ getCall } = {}) {
  return async function authorizePersistedCallTool({ callSid } = {}) {
    const normalizedCallSid = String(callSid || "").trim();
    if (!normalizedCallSid || typeof getCall !== "function") {
      throw createAuthorizationError("tool_authorization_unavailable", 503);
    }

    let call;
    try {
      call = await getCall(normalizedCallSid);
    } catch (_error) {
      throw createAuthorizationError("tool_authorization_unavailable", 503);
    }

    if (!call) {
      throw createAuthorizationError("tool_call_not_found", 403);
    }
    if (isCustomerOwnedCall(call)) {
      throw createAuthorizationError("customer_call_tools_disabled", 403);
    }
    if (isTerminalCall(call)) {
      throw createAuthorizationError("tool_call_terminal", 403);
    }
    return call;
  };
}

module.exports = {
  createPersistedCallToolAuthorizer,
  createDenyAllFunctionSystem,
  isCustomerOwnedCall,
  isTerminalCall,
};
