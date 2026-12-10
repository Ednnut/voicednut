"use strict";

const { isSpekoAgentToolWebhookSecret } = require("../providers/telephony/spekoWebhookSecurity");

function buildSpekoAgentToolRuntimeReadiness(options = {}) {
  let callbackUrlValid = false;
  try {
    const callback = new URL(String(options.callbackUrl || ""));
    callbackUrlValid = callback.protocol === "https:" &&
      !callback.username && !callback.password &&
      callback.pathname.replace(/\/$/, "") === "/webhook/speko/tools";
  } catch {
    callbackUrlValid = false;
  }

  const secretConfigured = isSpekoAgentToolWebhookSecret(options.secret);
  const checks = [
    { key: "enabled", ready: options.enabled === true, status: options.enabled === true ? "ready" : "disabled" },
    {
      key: "signature_secret",
      ready: secretConfigured,
      status: secretConfigured ? "ready" : "missing",
    },
    { key: "callback_url", ready: callbackUrlValid, status: callbackUrlValid ? "ready" : "invalid_or_unconfigured" },
    { key: "runtime", ready: options.runtimeAvailable === true, status: options.runtimeAvailable === true ? "ready" : "unavailable" },
  ];
  const ready = checks.every((check) => check.ready);
  return {
    status: ready ? "ready" : "not_ready",
    evidence: "configuration_only",
    live_verified: false,
    selected_agent_tool_availability: "unknown",
    simulation_mode: "unknown",
    checks,
  };
}

module.exports = { buildSpekoAgentToolRuntimeReadiness };
