"use strict";

function count(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function buildReconcilerHeartbeat(reconciler, { configured, nowMs }) {
  const intervalMs = Math.max(30000, Number(reconciler?.interval_ms) || 120000);
  const maxAgeMs = Math.max(300000, intervalMs * 3);
  const startedAt = typeof reconciler?.last_started_at === "string"
    ? reconciler.last_started_at
    : typeof reconciler?.lastStartedAt === "string" ? reconciler.lastStartedAt : null;
  const completedAt = typeof reconciler?.last_completed_at === "string"
    ? reconciler.last_completed_at
    : typeof reconciler?.lastCompletedAt === "string" ? reconciler.lastCompletedAt : null;
  const timestamps = [startedAt, completedAt]
    .map((value) => value ? Date.parse(value) : NaN)
    .filter(Number.isFinite);
  const lastActivityMs = timestamps.length ? Math.max(...timestamps) : null;
  const ageMs = lastActivityMs === null ? null : nowMs - lastActivityMs;
  const monitored = configured && reconciler?.enabled === true && reconciler?.scheduled === true;
  const status = !monitored
    ? "unknown"
    : ageMs === null || ageMs < 0
      ? "unknown"
      : ageMs > maxAgeMs
        ? "stale"
        : "fresh";

  return {
    status,
    last_activity_at: lastActivityMs === null
      ? null
      : new Date(lastActivityMs).toISOString(),
    age_seconds: ageMs === null || ageMs < 0 ? null : Math.floor(ageMs / 1000),
    max_age_seconds: Math.floor(maxAgeMs / 1000),
  };
}

function buildSpekoReleaseReadiness(options = {}) {
  const operations = options.operations;
  const capabilityEvidence = options.capabilityEvidence && typeof options.capabilityEvidence === "object"
    ? options.capabilityEvidence
    : null;
  const rolloutGate = options.rolloutGate && typeof options.rolloutGate === "object"
    ? options.rolloutGate
    : null;
  const reconciler = options.reconciler || {};
  const configured = options.configured === true;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const agentToolsEnabled = options.agentToolsEnabled === true;
  const runtime = options.agentToolRuntime && typeof options.agentToolRuntime === "object"
    ? options.agentToolRuntime
    : null;
  const outboundPending = count(operations?.outbound_attempts?.pending);
  const inbox = {
    pending: count(operations?.webhook_inbox?.pending),
    processing: count(operations?.webhook_inbox?.processing),
    retry: count(operations?.webhook_inbox?.retry),
    dead_letter: count(operations?.webhook_inbox?.dead_letter),
  };
  const sequenceGaps = {
    period_hours: 24,
    observed: count(operations?.sequence_gaps?.observed),
    reconciliation_failures: count(operations?.sequence_gaps?.reconciliation_failures),
    last_observed_at: typeof operations?.sequence_gaps?.last_observed_at === "string"
      ? operations.sequence_gaps.last_observed_at
      : null,
  };
  const blockers = [];
  const reconcilerHeartbeat = buildReconcilerHeartbeat(reconciler, { configured, nowMs });

  if (!configured) blockers.push("speko_not_configured");
  blockers.push("live_provider_evidence_unknown");
  if (capabilityEvidence?.failed_count > 0) blockers.push("capability_evidence_failed");
  if (capabilityEvidence?.stale_count > 0) blockers.push("capability_evidence_stale");
  if (capabilityEvidence?.unknown_count > 0) blockers.push("capability_evidence_unknown");
  if (agentToolsEnabled) blockers.push("agent_tool_mode_unverified");
  if (agentToolsEnabled && runtime?.status !== "ready") {
    blockers.push(runtime ? "agent_tool_runtime_not_ready" : "agent_tool_runtime_unknown");
  }
  if (!operations) blockers.push("operational_summary_unavailable");
  if (outboundPending > 0) blockers.push("outbound_attempts_pending_or_unknown");
  if (inbox.pending + inbox.processing + inbox.retry > 0) blockers.push("webhook_inbox_backlog");
  if (inbox.dead_letter > 0) blockers.push("webhook_dead_letters_open");
  if (sequenceGaps.reconciliation_failures > 0) blockers.push("webhook_gap_reconciliation_failed_recent");
  if (configured && reconciler.scheduled !== true) blockers.push("call_reconciler_not_scheduled");
  if (configured && reconciler.enabled === true && reconciler.scheduled === true) {
    if (reconcilerHeartbeat.status === "unknown") blockers.push("call_reconciler_heartbeat_unknown");
    if (reconcilerHeartbeat.status === "stale") blockers.push("call_reconciler_heartbeat_stale");
  }
  if (reconciler.last_error_code || reconciler.lastErrorCode) blockers.push("call_reconciler_last_run_failed");

  return {
    status: blockers.length ? "blocked" : "staging_evidence_required",
    provider_evidence: "unknown",
    capability_evidence: capabilityEvidence ? {
      status: capabilityEvidence.status,
      verified_count: count(capabilityEvidence.verified_count),
      failed_count: count(capabilityEvidence.failed_count),
      stale_count: count(capabilityEvidence.stale_count),
      unknown_count: count(capabilityEvidence.unknown_count),
      entries: Array.isArray(capabilityEvidence.entries)
        ? capabilityEvidence.entries.slice(0, 7)
        : [],
    } : null,
    rollout_gate: rolloutGate ? {
      status: ["blocked", "ready_for_separate_approval"].includes(rolloutGate.status)
        ? rolloutGate.status
        : "blocked",
      mode: "report_only",
      production_release_authorized: false,
      production_actions_performed: false,
      checks: rolloutGate.checks && typeof rolloutGate.checks === "object"
        ? rolloutGate.checks
        : {},
      operational_blockers: Array.isArray(rolloutGate.operational_blockers)
        ? rolloutGate.operational_blockers.slice(0, 12)
        : [],
      blockers: Array.isArray(rolloutGate.blockers)
        ? rolloutGate.blockers.slice(0, 8)
        : [],
    } : null,
    live_verified: false,
    agent_tool_evidence: agentToolsEnabled ? "unknown" : "disabled",
    agent_tool_runtime: {
      status: !agentToolsEnabled
        ? "disabled"
        : runtime?.status === "ready"
          ? "ready"
          : runtime?.status === "not_ready"
            ? "not_ready"
            : "unknown",
      evidence: "configuration_only",
      live_verified: false,
      selected_agent_tool_availability: "unknown",
      simulation_mode: "unknown",
      checks: Array.isArray(runtime?.checks)
        ? runtime.checks.map((check) => ({
          key: String(check?.key || "unknown").slice(0, 40),
          ready: check?.ready === true,
          status: String(check?.status || "unknown").slice(0, 40),
        })).slice(0, 8)
        : [],
    },
    blockers,
    outbound_attempts: { pending_or_unknown: outboundPending },
    webhook_inbox: inbox,
    sequence_gaps: sequenceGaps,
    reconciler: {
      enabled: reconciler.enabled === true,
      scheduled: reconciler.scheduled === true,
      running: reconciler.running === true,
      last_completed_at: typeof reconciler.last_completed_at === "string"
        ? reconciler.last_completed_at
        : typeof reconciler.lastCompletedAt === "string"
          ? reconciler.lastCompletedAt
          : null,
      last_error: reconciler.last_error_code || reconciler.lastErrorCode ? "failed" : null,
      heartbeat: reconcilerHeartbeat,
    },
  };
}

module.exports = { buildSpekoReleaseReadiness };
