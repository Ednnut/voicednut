"use strict";

function buildSpekoInboundReadiness(options = {}) {
  const checks = {
    provider_enabled: options.providerEnabled === true,
    inbound_enabled: options.inboundEnabled === true,
    agent_configured: options.agentConfigured === true,
    number_configured: options.numberConfigured === true,
  };
  const configuredLocally = Object.values(checks).every(Boolean);
  return {
    status: configuredLocally ? "configured_locally" : "incomplete",
    evidence: "configuration_only",
    live_verified: false,
    provider_route_assignment: "unknown",
    checks,
  };
}

module.exports = { buildSpekoInboundReadiness };
