"use strict";

const API_CONTRACT_VERSION = "1.0.0";
const API_CAPABILITIES = Object.freeze([
  "health",
  "readiness",
  "provider_status",
  "outbound_call",
  "call_timeline",
  "call_options",
  "provider_catalog",
  "operator_preferences",
  "telemetry",
  "slo_metrics",
]);

function createApiMetaHandler(options = {}) {
  const apiVersion = String(options.apiVersion || "unknown");
  return function handleApiMeta(_req, res) {
    res.set("Cache-Control", "no-store");
    return res.json({
      success: true,
      contract_version: API_CONTRACT_VERSION,
      api_version: apiVersion,
      capabilities: [...API_CAPABILITIES],
    });
  };
}

function registerApiMetaRoute(app, options = {}) {
  if (typeof options.requireOutboundAuthorization !== "function") {
    throw new TypeError("API metadata route requires outbound authorization");
  }
  app.get(
    "/api/v1/meta",
    options.requireOutboundAuthorization,
    createApiMetaHandler(options),
  );
}

module.exports = { API_CAPABILITIES, API_CONTRACT_VERSION, createApiMetaHandler, registerApiMetaRoute };
