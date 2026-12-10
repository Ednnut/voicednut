"use strict";

const EVIDENCE_STATUSES = new Set(["ready", "blocked", "unknown"]);
const READINESS_BLOCKERS = new Set([
  "speko_not_configured",
  "live_provider_evidence_unknown",
  "capability_evidence_failed",
  "capability_evidence_stale",
  "capability_evidence_unknown",
  "agent_tool_mode_unverified",
  "agent_tool_runtime_not_ready",
  "agent_tool_runtime_unknown",
  "operational_summary_unavailable",
  "outbound_attempts_pending_or_unknown",
  "webhook_inbox_backlog",
  "webhook_dead_letters_open",
  "webhook_gap_reconciliation_failed_recent",
  "call_reconciler_not_scheduled",
  "call_reconciler_heartbeat_unknown",
  "call_reconciler_heartbeat_stale",
  "call_reconciler_last_run_failed",
]);

function summarizeEvidence(record, { nowMs, maxAgeMs }) {
  const status = EVIDENCE_STATUSES.has(String(record?.status || ""))
    ? String(record.status)
    : "unknown";
  const checkedMs = typeof record?.checked_at === "string"
    ? Date.parse(record.checked_at)
    : NaN;
  const ageMs = Number.isFinite(checkedMs) ? nowMs - checkedMs : NaN;
  const stale = Number.isFinite(ageMs) && ageMs > maxAgeMs;
  const future = Number.isFinite(ageMs) && ageMs < 0;
  const effectiveStatus = stale || future ? "unknown" : status;
  return {
    status: effectiveStatus,
    checked_at: Number.isFinite(checkedMs) && !future
      ? new Date(checkedMs).toISOString()
      : null,
    age_seconds: Number.isFinite(ageMs) && ageMs >= 0
      ? Math.floor(ageMs / 1000)
      : null,
    freshness: stale ? "stale" : future ? "unknown" : Number.isFinite(ageMs) ? "fresh" : "unknown",
  };
}

function buildSpekoRolloutGate(options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const maxAgeMs = Number.isFinite(options.maxAgeMs)
    ? Math.max(1000, options.maxAgeMs)
    : 24 * 60 * 60 * 1000;
  const evidence = options.evidence || {};
  const checks = {
    staging_acceptance: summarizeEvidence(evidence.staging_acceptance, { nowMs, maxAgeMs }),
    migration_readiness: summarizeEvidence(evidence.migration_readiness, { nowMs, maxAgeMs }),
    backward_compatibility: summarizeEvidence(evidence.backward_compatibility, { nowMs, maxAgeMs }),
    rollback_readiness: summarizeEvidence(evidence.rollback_readiness, { nowMs, maxAgeMs }),
  };
  const readiness = options.readiness && typeof options.readiness === "object"
    ? options.readiness
    : null;
  const readinessBlockers = Array.isArray(readiness?.blockers)
    ? readiness.blockers
      .filter((code) => READINESS_BLOCKERS.has(String(code || "")))
      .slice(0, 12)
      .map((code) => String(code))
    : [];
  checks.operational_readiness = {
    status: !readiness ? "unknown" : readinessBlockers.length ? "blocked" : "ready",
    checked_at: new Date(nowMs).toISOString(),
    freshness: "current_report",
    blocker_count: readinessBlockers.length,
  };
  const blockers = Object.entries(checks)
    .filter(([, value]) => value.status !== "ready" || value.freshness === "stale")
    .map(([key, value]) => `${key}_${value.freshness === "stale" ? "stale" : value.status}`);
  if (readinessBlockers.length) blockers.push("operational_readiness_blocked");
  return {
    status: blockers.length ? "blocked" : "ready_for_separate_approval",
    mode: "report_only",
    production_release_authorized: false,
    production_actions_performed: false,
    checks,
    operational_blockers: readinessBlockers,
    blockers: blockers.slice(0, 8),
  };
}

module.exports = { buildSpekoRolloutGate };
