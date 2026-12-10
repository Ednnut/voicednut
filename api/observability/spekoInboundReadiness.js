"use strict";

const MAX_PHONE_NUMBER_ROWS = 1000;

function buildSpekoInboundAssignmentEvidence({
  phoneNumbers,
  inboundPhoneNumber,
  expectedAgentId,
  checkedAt = new Date().toISOString(),
  nowMs = Date.now(),
} = {}) {
  const expectedNumber = String(inboundPhoneNumber || "").trim();
  const agentId = String(expectedAgentId || "").trim();
  const checkedMs = typeof checkedAt === "string" ? Date.parse(checkedAt) : NaN;
  const checked = Number.isFinite(checkedMs) ? new Date(checkedMs).toISOString() : null;
  const ageMs = Number.isFinite(checkedMs) && Number.isFinite(nowMs) ? nowMs - checkedMs : NaN;
  const ageSeconds = Number.isFinite(ageMs) && ageMs >= 0 ? Math.floor(ageMs / 1000) : null;
  const freshness = !Number.isFinite(ageMs) || ageMs < 0
    ? "unknown"
    : ageMs > 24 * 60 * 60 * 1000
      ? "stale"
      : "fresh";
  if (!Array.isArray(phoneNumbers) || phoneNumbers.length > MAX_PHONE_NUMBER_ROWS || phoneNumbers.some((row) =>
    !row || !/^\+[1-9]\d{1,14}$/.test(String(row.e164 || "")) ||
    (row.agentId !== null && typeof row.agentId !== "string")) ||
      !/^\+[1-9]\d{1,14}$/.test(expectedNumber) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(agentId) || !checked || freshness !== "fresh") {
    return {
      status: "unknown",
      source: "read_only_speko_phone_number_catalog",
      checked_at: checked,
      age_seconds: ageSeconds,
      freshness,
      reason: freshness === "stale" ? "assignment_evidence_stale" : "assignment_evidence_unavailable",
    };
  }

  const matches = phoneNumbers.filter((row) => row?.e164 === expectedNumber);
  if (matches.length !== 1) {
    return {
      status: "failed",
      source: "read_only_speko_phone_number_catalog",
      checked_at: checked,
      age_seconds: ageSeconds,
      freshness,
      reason: matches.length > 1 ? "number_assignment_ambiguous" : "number_not_found",
    };
  }
  const assignedAgentId = matches[0]?.agentId;
  if (assignedAgentId === agentId) {
    return {
      status: "verified",
      source: "read_only_speko_phone_number_catalog",
      checked_at: checked,
      age_seconds: ageSeconds,
      freshness,
      reason: "number_agent_assignment_matches",
    };
  }
  return {
    status: "failed",
    source: "read_only_speko_phone_number_catalog",
    checked_at: checked,
    age_seconds: ageSeconds,
    freshness,
    reason: assignedAgentId ? "number_agent_assignment_mismatch" : "number_agent_unassigned",
  };
}

function buildSpekoInboundReadiness(options = {}) {
  const checks = {
    provider_enabled: options.providerEnabled === true,
    inbound_enabled: options.inboundEnabled === true,
    agent_configured: options.agentConfigured === true,
    number_configured: options.numberConfigured === true,
    route_configured_locally: options.routeConfigured === true,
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

module.exports = {
  buildSpekoInboundAssignmentEvidence,
  buildSpekoInboundReadiness,
};
