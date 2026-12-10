const assert = require("node:assert/strict");
const { buildSpekoReleaseReadiness } = require("../../observability/spekoReleaseReadiness");
const {
  buildSpekoInboundAssignmentEvidence,
  buildSpekoInboundReadiness,
} = require("../../observability/spekoInboundReadiness");
const { buildSpekoAgentToolRuntimeReadiness } = require("../../observability/spekoAgentToolReadiness");
const { buildSpekoAgentToolEvidence } = require("../../observability/spekoAgentToolEvidence");
const { buildSpekoRolloutGate } = require("../../observability/spekoRolloutGate");
const {
  buildSpekoCapabilityEvidenceLedger,
  purgeSpekoCapabilityEvidence,
} = require("../../observability/spekoCapabilityEvidenceLedger");
const {
  buildSpekoWebhookTriage,
  isReplaySafeEventType,
} = require("../../observability/spekoWebhookTriage");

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
      routeConfigured: true,
    });

    assert.equal(readiness.status, "configured_locally");
    assert.equal(readiness.evidence, "configuration_only");
    assert.equal(readiness.live_verified, false);
    assert.equal(readiness.provider_route_assignment, "unknown");
    assert.equal(readiness.checks.route_configured_locally, true);
    assert.equal(JSON.stringify(readiness).includes("+1"), false);
  });

  it("keeps local route mapping diagnostics separate from provider number assignment", () => {
    const readiness = buildSpekoInboundReadiness({
      providerEnabled: true,
      inboundEnabled: true,
      agentConfigured: true,
      numberConfigured: true,
      routeConfigured: false,
    });
    assert.equal(readiness.status, "incomplete");
    assert.equal(readiness.checks.route_configured_locally, false);
    assert.equal(readiness.provider_route_assignment, "unknown");
    assert.equal(readiness.live_verified, false);
  });

  it("reports selected-agent availability and evaluation simulation evidence separately", () => {
    const nowMs = Date.parse("2026-12-10T12:00:00.000Z");
    const verified = buildSpekoAgentToolEvidence({
      requiredTools: [{ name: "lookup_customer" }, { name: "create_note" }],
      registeredTools: [
        { name: "lookup_customer", simulation: { mode: "mock", response: "ignored" } },
        { name: "create_note", simulation: { mode: "mock" } },
      ],
      availableTools: [{ name: "lookup_customer" }, { name: "create_note" }],
      checkedAt: "2026-12-10T11:59:00.000Z",
      nowMs,
    });
    assert.equal(verified.status, "verified");
    assert.equal(verified.age_seconds, 60);
    assert.equal(verified.freshness, "fresh");
    assert.equal(verified.selected_agent_tool_availability, "verified");
    assert.equal(verified.simulation_mode, "safe");
    assert.equal(verified.evaluation_allowed, true);
    assert.doesNotMatch(JSON.stringify(verified), /ignored/);

    const partial = buildSpekoAgentToolEvidence({
      requiredTools: [{ name: "lookup_customer" }, { name: "create_note" }],
      registeredTools: [
        { name: "lookup_customer", simulation: { mode: "mock" } },
        { name: "create_note", simulation: { mode: "mock" } },
      ],
      availableTools: [{ name: "lookup_customer" }],
      checkedAt: "2026-12-10T11:59:00.000Z",
      nowMs,
    });
    assert.equal(partial.status, "partial");
    assert.deepEqual(partial.unavailable_tools, ["create_note"]);
    assert.equal(partial.evaluation_allowed, false);

    const unsafeDefault = buildSpekoAgentToolEvidence({
      requiredTools: [{ name: "lookup_customer" }],
      registeredTools: [{ name: "lookup_customer" }],
      availableTools: [{ name: "lookup_customer" }],
      checkedAt: "2026-12-10T11:59:00.000Z",
      nowMs,
    });
    assert.equal(unsafeDefault.simulation_mode, "unsafe");
    assert.equal(unsafeDefault.tool_evidence[0].simulation_mode, "default_live_for_evaluations");
    assert.equal(unsafeDefault.evaluation_allowed, false);

    const stale = buildSpekoAgentToolEvidence({
      requiredTools: [{ name: "lookup_customer" }],
      registeredTools: [{ name: "lookup_customer", simulation: { mode: "mock" } }],
      availableTools: [{ name: "lookup_customer" }],
      checkedAt: "2026-12-09T11:59:00.000Z",
      nowMs,
    });
    assert.equal(stale.status, "unknown");
    assert.equal(stale.freshness, "stale");
    assert.equal(stale.simulation_mode, "unknown");
  });

  it("verifies inbound agent assignment only from a well-shaped provider catalog", () => {
    const common = {
      inboundPhoneNumber: "+12015550123",
      expectedAgentId: "agent_expected",
      checkedAt: "2026-12-10T11:59:00.000Z",
      nowMs: Date.parse("2026-12-10T12:00:00.000Z"),
    };
    const matching = buildSpekoInboundAssignmentEvidence({
      ...common,
      phoneNumbers: [{ e164: "+12015550123", agentId: "agent_expected" }],
    });
    assert.equal(matching.status, "verified");
    assert.equal(matching.reason, "number_agent_assignment_matches");
    assert.equal(matching.age_seconds, 60);

    const missing = buildSpekoInboundAssignmentEvidence({ ...common, phoneNumbers: [] });
    assert.equal(missing.status, "failed");
    assert.equal(missing.reason, "number_not_found");

    const unassigned = buildSpekoInboundAssignmentEvidence({
      ...common,
      phoneNumbers: [{ e164: "+12015550123", agentId: null }],
    });
    assert.equal(unassigned.status, "failed");
    assert.equal(unassigned.reason, "number_agent_unassigned");

    const mismatch = buildSpekoInboundAssignmentEvidence({
      ...common,
      phoneNumbers: [{ e164: "+12015550123", agentId: "agent_other" }],
    });
    assert.equal(mismatch.status, "failed");
    assert.equal(mismatch.reason, "number_agent_assignment_mismatch");
    assert.doesNotMatch(JSON.stringify(mismatch), /agent_other|12015550123/);

    const malformed = buildSpekoInboundAssignmentEvidence({
      ...common,
      phoneNumbers: [{ e164: "+12015550123" }],
    });
    assert.equal(malformed.status, "unknown");

    const duplicate = buildSpekoInboundAssignmentEvidence({
      ...common,
      phoneNumbers: [
        { e164: "+12015550123", agentId: "agent_expected" },
        { e164: "+12015550123", agentId: "agent_expected" },
      ],
    });
    assert.equal(duplicate.status, "failed");
    assert.equal(duplicate.reason, "number_assignment_ambiguous");

    const stale = buildSpekoInboundAssignmentEvidence({
      ...common,
      phoneNumbers: [{ e164: "+12015550123", agentId: "agent_expected" }],
      checkedAt: "2026-12-08T11:59:00.000Z",
    });
    assert.equal(stale.status, "unknown");
    assert.equal(stale.freshness, "stale");
  });

  it("requires fresh positive staging, migration, compatibility, and rollback evidence", () => {
    const nowMs = Date.parse("2026-12-10T12:00:00.000Z");
    const gate = buildSpekoRolloutGate({
      nowMs,
      maxAgeMs: 60 * 60 * 1000,
      evidence: {
        staging_acceptance: { status: "ready", checked_at: "2026-12-10T11:59:00.000Z" },
        migration_readiness: { status: "ready", checked_at: "2026-12-10T11:59:00.000Z" },
        backward_compatibility: { status: "ready", checked_at: "2026-12-10T11:59:00.000Z" },
        rollback_readiness: { status: "ready", checked_at: "2026-12-10T11:59:00.000Z" },
      },
      readiness: { blockers: [] },
    });
    assert.equal(gate.status, "ready_for_separate_approval");
    assert.equal(gate.production_release_authorized, false);
    assert.equal(gate.production_actions_performed, false);

    const missing = buildSpekoRolloutGate({ nowMs });
    assert.equal(missing.status, "blocked");
    assert.deepEqual(missing.blockers, [
      "staging_acceptance_unknown",
      "migration_readiness_unknown",
      "backward_compatibility_unknown",
      "rollback_readiness_unknown",
      "operational_readiness_unknown",
    ]);
  });

  it("blocks stale rollout evidence and operational blockers without exposing source details", () => {
    const nowMs = Date.parse("2026-12-10T12:00:00.000Z");
    const gate = buildSpekoRolloutGate({
      nowMs,
      maxAgeMs: 60 * 60 * 1000,
      evidence: {
        staging_acceptance: { status: "ready", checked_at: "2026-12-10T09:00:00.000Z" },
        migration_readiness: { status: "ready", checked_at: "2026-12-10T11:59:00.000Z" },
        backward_compatibility: { status: "ready", checked_at: "2026-12-10T11:59:00.000Z" },
        rollback_readiness: { status: "ready", checked_at: "2026-12-10T11:59:00.000Z" },
      },
      readiness: { blockers: ["webhook_dead_letters_open", "private_provider_payload"] },
    });
    assert.equal(gate.status, "blocked");
    assert.equal(gate.checks.staging_acceptance.status, "unknown");
    assert.equal(gate.checks.staging_acceptance.freshness, "stale");
    assert.equal(gate.checks.operational_readiness.status, "blocked");
    assert.deepEqual(gate.operational_blockers, ["webhook_dead_letters_open"]);
    assert.ok(gate.blockers.includes("staging_acceptance_stale"));
    assert.ok(gate.blockers.includes("operational_readiness_blocked"));
    assert.doesNotMatch(JSON.stringify(gate), /private_provider_payload/);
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

  it("builds a bounded capability evidence ledger and purges stale records", () => {
    const nowMs = Date.parse("2026-12-09T12:00:00.000Z");
    const ledger = buildSpekoCapabilityEvidenceLedger({
      outbound_voice: {
        source: "staging_live_acceptance",
        status: "verified",
        checked_at: "2026-12-09T11:59:00.000Z",
        reason: "check_succeeded",
      },
      inbound_voice: {
        source: "staging_live_acceptance",
        status: "verified",
        checked_at: "2026-12-08T11:59:00.000Z",
        reason: "check_succeeded",
      },
      agent_tools: {
        source: "staging_provider_fixture",
        status: "failed",
        checked_at: "not-a-date",
        reason: "check_failed",
      },
    }, { nowMs, maxAgeMs: 60 * 60 * 1000, retentionMs: 30 * 24 * 60 * 60 * 1000 });

    assert.equal(ledger.entries.length, 7);
    assert.equal(ledger.verified_count, 1);
    assert.equal(ledger.stale_count, 1);
    assert.equal(ledger.unknown_count, 5);
    const outbound = ledger.entries.find((entry) => entry.key === "outbound_voice");
    assert.equal(outbound.status, "verified");
    assert.equal(outbound.freshness, "fresh");
    assert.equal(outbound.age_seconds, 60);
    assert.doesNotMatch(JSON.stringify(ledger), /credential|secret|payload|phone/);

    const purged = purgeSpekoCapabilityEvidence([
      { checked_at: "2026-12-09T11:59:00.000Z" },
      { checked_at: "2026-10-01T11:59:00.000Z" },
      { checked_at: "2026-12-10T11:59:00.000Z" },
    ], { nowMs, retentionMs: 30 * 24 * 60 * 60 * 1000 });
    assert.deepEqual(purged, [{ checked_at: "2026-12-09T11:59:00.000Z" }]);
  });

  it("blocks fresh failed capability evidence in release and rollout readiness", () => {
    const nowMs = Date.parse("2026-12-10T12:00:00.000Z");
    const checkedAt = "2026-12-10T11:59:00.000Z";
    const verified = {
      source: "staging_live_acceptance",
      status: "verified",
      checked_at: checkedAt,
      reason: "check_succeeded",
    };
    const ledger = buildSpekoCapabilityEvidenceLedger({
      outbound_voice: verified,
      inbound_voice: verified,
      agent_tools: {
        source: "staging_provider_fixture",
        status: "failed",
        checked_at: checkedAt,
        reason: "check_failed",
      },
      tool_simulation: verified,
      webhook_lifecycle: verified,
      call_features: verified,
      reconciliation: verified,
    }, { nowMs });

    assert.equal(ledger.status, "blocked");
    assert.equal(ledger.verified_count, 6);
    assert.equal(ledger.failed_count, 1);
    assert.equal(ledger.stale_count, 0);
    assert.equal(ledger.unknown_count, 0);

    const readiness = buildSpekoReleaseReadiness({
      configured: true,
      capabilityEvidence: ledger,
      nowMs,
    });
    assert.ok(readiness.blockers.includes("capability_evidence_failed"));
    assert.equal(readiness.capability_evidence.failed_count, 1);

    const rolloutGate = buildSpekoRolloutGate({ readiness, nowMs });
    assert.equal(rolloutGate.checks.operational_readiness.status, "blocked");
    assert.ok(rolloutGate.operational_blockers.includes("capability_evidence_failed"));
  });

  it("triages webhook records and blocks replay for human-control event families", () => {
    const lifecycle = buildSpekoWebhookTriage({
      event_id: "evt_lifecycle_123",
      event_type: "call.status",
      status: "dead_letter",
      attempts: 8,
      last_error_code: "safe_processing_error",
      received_at: "2026-12-09T12:00:00.000Z",
      updated_at: "2026-12-09T12:01:00.000Z",
      next_attempt_at: null,
    });
    assert.equal(lifecycle.replay_eligible, true);
    assert.equal(lifecycle.replay_action, "explicit_admin_replay");
    assert.equal(isReplaySafeEventType("call.status"), true);

    const human = buildSpekoWebhookTriage({
      event_id: "evt_human_123",
      event_type: "human.call_control",
      status: "dead_letter",
      attempts: 3,
      last_error_code: "private:provider-detail",
      received_at: "2026-12-09T12:00:00.000Z",
    });
    assert.equal(human.replay_eligible, false);
    assert.equal(human.replay_action, "reconciliation_required");
    assert.equal(isReplaySafeEventType(human.event_type), false);
    assert.doesNotMatch(JSON.stringify([lifecycle, human]), /private:provider-detail|payload|phone/);
  });
});
