"use strict";

const MAX_REQUIRED_TOOLS = 24;
const MAX_PROVIDER_TOOLS = 256;
const TOOL_NAME_PATTERN = /^[a-zA-Z0-9_.-]{1,80}$/;

function normalizeToolRows(tools) {
  if (!Array.isArray(tools) || tools.length > MAX_PROVIDER_TOOLS) return null;
  const rows = new Map();
  for (const tool of tools) {
    const name = String(tool?.name || "").trim();
    if (!TOOL_NAME_PATTERN.test(name)) return null;
    if (rows.has(name)) return null;
    rows.set(name, tool);
  }
  return rows;
}

function normalizeRequiredTools(tools) {
  const rows = normalizeToolRows(tools);
  if (!rows || rows.size > MAX_REQUIRED_TOOLS) return null;
  return [...rows.keys()];
}

function buildSpekoAgentToolEvidence({
  requiredTools,
  registeredTools,
  availableTools,
  checkedAt = new Date().toISOString(),
  nowMs = Date.now(),
  maxAgeMs = 24 * 60 * 60 * 1000,
} = {}) {
  const required = normalizeRequiredTools(requiredTools);
  const registered = normalizeToolRows(registeredTools);
  const available = normalizeToolRows(availableTools);
  const checkedMs = typeof checkedAt === "string" ? Date.parse(checkedAt) : NaN;
  const checked = Number.isFinite(checkedMs) ? new Date(checkedMs).toISOString() : null;
  const ageMs = Number.isFinite(checkedMs) && Number.isFinite(nowMs) ? nowMs - checkedMs : NaN;
  const fresh = Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= maxAgeMs;
  const ageSeconds = Number.isFinite(ageMs) && ageMs >= 0 ? Math.floor(ageMs / 1000) : null;

  if (!required || required.length === 0 || !registered || !available || !checked || !fresh) {
    return {
      status: "unknown",
      source: "read_only_agent_tool_catalog",
      checked_at: checked,
      age_seconds: ageSeconds,
      freshness: Number.isFinite(ageMs) && ageMs > maxAgeMs ? "stale" : "unknown",
      missing_tools: [],
      unavailable_tools: [],
      unverified_tools: required || [],
      tool_evidence: [],
      selected_agent_tool_availability: "unknown",
      simulation_mode: "unknown",
      simulation_checked_at: null,
      simulation_age_seconds: null,
      evaluation_allowed: false,
    };
  }

  const missingTools = required.filter((name) => !registered.has(name));
  const unavailableTools = required.filter((name) => registered.has(name) && !available.has(name));
  const toolEvidence = required.map((name) => {
    const tool = registered.get(name);
    if (!tool) {
      return { name, availability: "missing", simulation_mode: "unknown" };
    }
    const availability = unavailableTools.includes(name) ? "unavailable" : "available";
    const simulationMode = tool.simulation?.mode;
    if (simulationMode === "mock") {
      return { name, availability, simulation_mode: "mock" };
    }
    if (simulationMode === "live") {
      return { name, availability, simulation_mode: "live" };
    }
    if (tool.simulation === undefined || tool.simulation === null) {
      return {
        name,
        availability,
        simulation_mode: "default_live_for_evaluations",
      };
    }
    return { name, availability, simulation_mode: "unknown" };
  });
  const simulationModes = toolEvidence.map((tool) => tool.simulation_mode);
  const simulationMode = simulationModes.includes("live") ||
    simulationModes.includes("default_live_for_evaluations")
    ? "unsafe"
    : simulationModes.length === required.length && simulationModes.every((mode) => mode === "mock")
      ? "safe"
      : "unknown";
  const status = missingTools.length || unavailableTools.length ? "partial" : "verified";
  const evaluationAllowed = status === "verified" && simulationMode === "safe";

  return {
    status,
    source: "read_only_agent_tool_catalog",
    checked_at: checked,
    age_seconds: ageSeconds,
    freshness: "fresh",
    missing_tools: missingTools,
    unavailable_tools: unavailableTools,
    unverified_tools: [],
    tool_evidence: toolEvidence,
    selected_agent_tool_availability: status === "verified" ? "verified" : "partial",
    simulation_mode: simulationMode,
    simulation_checked_at: checked,
    simulation_age_seconds: ageSeconds,
    evaluation_allowed: evaluationAllowed,
  };
}

module.exports = { buildSpekoAgentToolEvidence };
