const assert = require("node:assert/strict");
const { buildSpekoReleaseReadiness } = require("../services/spekoReleaseReadiness");
const { buildSpekoInboundReadiness } = require("../services/spekoInboundReadiness");
const { buildSpekoAgentToolRuntimeReadiness } = require("../services/spekoAgentToolReadiness");

describe("Speko release readiness summary", () => {
  it("keeps provider evidence unknown even when local counters are clear", () => {
    const readiness = buildSpekoReleaseReadiness({
      configured: true,
      operations: {
        outbound_attempts: { pending: 0 },
        webhook_inbox: { pending: 0, processing: 0, retry: 0, dead_letter: 0 },
        sequence_gaps: { observed: 0, reconciliation_failures: 0 },
      },
      reconciler: {
        scheduled: true,
        enabled: true,
        last_completed_at: "2026-11-24T11:59:00.000Z",
      },
      nowMs: Date.parse("2026-11-24T12:00:00.000Z"),
    });

    assert.equal(readiness.status, "blocked");
    assert.equal(readiness.provider_evidence, "unknown");
    assert.equal(readiness.live_verified, false);
    assert.deepEqual(readiness.blockers, ["live_provider_evidence_unknown"]);
  });

  it("blocks missing, invalid, future, and stale reconciler heartbeats", () => {
    const nowMs = Date.parse("2026-11-24T12:00:00.000Z");
    const base = {
      configured: true,
      operations: {
        outbound_attempts: { pending: 0 },
        webhook_inbox: { pending: 0, processing: 0, retry: 0, dead_letter: 0 },
        sequence_gaps: { observed: 0, reconciliation_failures: 0 },
      },
      reconciler: { enabled: true, scheduled: true, interval_ms: 120000 },
      nowMs,
    };
    const unknown = buildSpekoReleaseReadiness({ ...base, reconciler: { ...base.reconciler } });
    assert.equal(unknown.reconciler.heartbeat.status, "unknown");
    assert.ok(unknown.blockers.includes("call_reconciler_heartbeat_unknown"));

    const invalid = buildSpekoReleaseReadiness({
      ...base,
      reconciler: { ...base.reconciler, last_completed_at: "not-a-date" },
    });
    assert.equal(invalid.reconciler.heartbeat.status, "unknown");
    assert.ok(invalid.blockers.includes("call_reconciler_heartbeat_unknown"));

    const future = buildSpekoReleaseReadiness({
      ...base,
      reconciler: { ...base.reconciler, last_completed_at: "2026-11-24T12:01:00.000Z" },
    });
    assert.equal(future.reconciler.heartbeat.status, "unknown");
    assert.equal(future.reconciler.heartbeat.age_seconds, null);
    assert.ok(future.blockers.includes("call_reconciler_heartbeat_unknown"));

    const stale = buildSpekoReleaseReadiness({
      ...base,
      reconciler: { ...base.reconciler, last_completed_at: "2026-11-24T11:50:00.000Z" },
    });
    assert.equal(stale.reconciler.heartbeat.status, "stale");
    assert.equal(stale.reconciler.heartbeat.age_seconds, 600);
    assert.equal(stale.reconciler.heartbeat.max_age_seconds, 360);
    assert.ok(stale.blockers.includes("call_reconciler_heartbeat_stale"));

    const fresh = buildSpekoReleaseReadiness({
      ...base,
      reconciler: { ...base.reconciler, last_completed_at: "2026-11-24T11:59:00.000Z" },
    });
    assert.equal(fresh.reconciler.heartbeat.status, "fresh");
    assert.equal(fresh.reconciler.heartbeat.age_seconds, 60);
    assert.ok(!fresh.blockers.includes("call_reconciler_heartbeat_stale"));
  });

  it("reports bounded operational blockers without exposing row data", () => {
    const readiness = buildSpekoReleaseReadiness({
      configured: true,
      agentToolsEnabled: true,
      operations: {
        outbound_attempts: { pending: 2 },
        webhook_inbox: { pending: 1, processing: 1, retry: 0, dead_letter: 3 },
        sequence_gaps: { observed: 4, reconciliation_failures: 2, last_observed_at: "2026-11-24 10:00:00" },
      },
      reconciler: { scheduled: false, last_error_code: "private_provider_detail" },
    });

    assert.deepEqual(readiness.blockers, [
      "live_provider_evidence_unknown",
      "agent_tool_mode_unverified",
      "agent_tool_runtime_unknown",
      "outbound_attempts_pending_or_unknown",
      "webhook_inbox_backlog",
      "webhook_dead_letters_open",
      "webhook_gap_reconciliation_failed_recent",
      "call_reconciler_not_scheduled",
      "call_reconciler_last_run_failed",
    ]);
    assert.equal(readiness.outbound_attempts.pending_or_unknown, 2);
    assert.equal(readiness.webhook_inbox.dead_letter, 3);
    assert.deepEqual(readiness.sequence_gaps, {
      period_hours: 24,
      observed: 4,
      reconciliation_failures: 2,
      last_observed_at: "2026-11-24 10:00:00",
    });
    assert.doesNotMatch(JSON.stringify(readiness), /private_provider_detail/);
  });

  it("reports inbound configuration separately from provider route assignment", () => {
    const readiness = buildSpekoInboundReadiness({
      providerEnabled: true,
      inboundEnabled: true,
      agentConfigured: true,
      numberConfigured: true,
    });

    assert.equal(readiness.status, "configured_locally");
    assert.equal(readiness.evidence, "configuration_only");
    assert.equal(readiness.live_verified, false);
    assert.equal(readiness.provider_route_assignment, "unknown");
    assert.equal(JSON.stringify(readiness).includes("+1"), false);
  });

  it("keeps incomplete inbound configuration distinct from unknown external assignment", () => {
    const readiness = buildSpekoInboundReadiness({ inboundEnabled: true, numberConfigured: true });
    assert.equal(readiness.status, "incomplete");
    assert.equal(readiness.checks.provider_enabled, false);
    assert.equal(readiness.checks.agent_configured, false);
    assert.equal(readiness.provider_route_assignment, "unknown");
  });

  it("reports local agent-tool runtime configuration without claiming selected-agent or simulation readiness", () => {
    const runtime = buildSpekoAgentToolRuntimeReadiness({
      enabled: true,
      secret: "0123456789abcdef0123456789abcdef",
      callbackUrl: "https://api.example.test/webhook/speko/tools",
      runtimeAvailable: true,
    });
    assert.equal(runtime.status, "ready");
    assert.equal(runtime.evidence, "configuration_only");
    assert.equal(runtime.live_verified, false);
    assert.equal(runtime.selected_agent_tool_availability, "unknown");
    assert.equal(runtime.simulation_mode, "unknown");

    const blocked = buildSpekoAgentToolRuntimeReadiness({
      enabled: true,
      secret: "0123456789abcdef0123456789abcdef",
      callbackUrl: "https://user:secret@api.example.test/webhook/speko/tools?token=hidden",
      runtimeAvailable: true,
    });
    assert.equal(blocked.status, "not_ready");
    assert.equal(blocked.checks.find((check) => check.key === "callback_url").status, "invalid_or_unconfigured");
    assert.doesNotMatch(JSON.stringify([runtime, blocked]), /0123456789|user:secret|token=hidden/);
  });

  it("keeps simulation evidence unknown even when local tool runtime checks pass", () => {
    const runtime = buildSpekoAgentToolRuntimeReadiness({
      enabled: true,
      secret: "0123456789abcdef0123456789abcdef",
      callbackUrl: "https://api.example.test/webhook/speko/tools",
      runtimeAvailable: true,
    });
    const readiness = buildSpekoReleaseReadiness({
      configured: true,
      agentToolsEnabled: true,
      agentToolRuntime: runtime,
      operations: {
        outbound_attempts: { pending: 0 },
        webhook_inbox: { pending: 0, processing: 0, retry: 0, dead_letter: 0 },
        sequence_gaps: { observed: 0, reconciliation_failures: 0 },
      },
      reconciler: { scheduled: true, enabled: true, last_completed_at: "2026-11-24T11:59:00.000Z" },
      nowMs: Date.parse("2026-11-24T12:00:00.000Z"),
    });
    assert.deepEqual(readiness.blockers, ["live_provider_evidence_unknown", "agent_tool_mode_unverified"]);
    assert.equal(readiness.agent_tool_runtime.status, "ready");
    assert.equal(readiness.agent_tool_runtime.evidence, "configuration_only");
    assert.equal(readiness.agent_tool_runtime.selected_agent_tool_availability, "unknown");
    assert.equal(readiness.agent_tool_runtime.simulation_mode, "unknown");
  });
});
