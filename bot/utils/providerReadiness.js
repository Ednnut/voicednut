const SPEKO_RELEASE_BLOCKER_LABELS = Object.freeze({
  speko_not_configured: 'Speko is not configured',
  live_provider_evidence_unknown: 'live provider evidence is unverified',
  capability_evidence_failed: 'a capability check failed',
  capability_evidence_stale: 'stale capability evidence',
  capability_evidence_unknown: 'capability evidence is unknown',
  agent_tool_mode_unverified: 'agent tool mode is unverified',
  agent_tool_runtime_not_ready: 'agent tool callback runtime is not ready',
  agent_tool_runtime_unknown: 'agent tool callback runtime is unknown',
  operational_summary_unavailable: 'operational summary is unavailable',
  outbound_attempts_pending_or_unknown: 'outbound attempts need reconciliation',
  webhook_inbox_backlog: 'webhook inbox has pending work',
  webhook_dead_letters_open: 'webhook dead letters need review',
  webhook_gap_reconciliation_failed_recent: 'recent webhook gap reconciliation failed',
  call_reconciler_not_scheduled: 'call reconciler is not scheduled',
  call_reconciler_heartbeat_unknown: 'call reconciler heartbeat is unknown',
  call_reconciler_heartbeat_stale: 'call reconciler heartbeat is stale',
  call_reconciler_last_run_failed: 'last call reconciliation failed',
});

function formatSpekoReleaseBlockers(blockers) {
  if (!Array.isArray(blockers) || blockers.length === 0) return '';
  const labels = blockers.map((code) => SPEKO_RELEASE_BLOCKER_LABELS[String(code || '')] || 'other readiness blocker');
  const visible = labels.slice(0, 3);
  const remaining = labels.length - visible.length;
  return `; blockers: ${visible.join('; ')}${remaining > 0 ? `; +${remaining} more` : ''}`;
}

function formatSpekoRolloutGate(gate) {
  if (!gate || typeof gate !== 'object') return '';
  const status = gate.status === 'ready_for_separate_approval' ? 'ready for separate approval' : 'blocked';
  const labels = {
    staging_acceptance: 'staging acceptance',
    migration_readiness: 'migration readiness',
    backward_compatibility: 'backward compatibility',
    rollback_readiness: 'rollback readiness',
    operational_readiness: 'operational readiness',
  };
  const checks = Object.entries(labels)
    .map(([key, label]) => {
      const check = gate.checks?.[key];
      if (!check || typeof check !== 'object') return null;
      const state = ['ready', 'blocked', 'unknown'].includes(check.status) ? check.status : 'unknown';
      const freshness = check.freshness === 'stale' ? ', stale' : '';
      return `${label} ${state}${freshness}`;
    })
    .filter(Boolean)
    .slice(0, 5);
  const blockerLabel = formatSpekoReleaseBlockers(gate.operational_blockers);
  return `; production rollout gate ${status} (report only${checks.length ? `; ${checks.join('; ')}` : ''})${blockerLabel}`;
}

function buildCallReadinessMap(status = {}) {
  const callReadiness = status.providers?.call?.readiness || {};
  const spekoReady = typeof callReadiness.speko === 'boolean'
    ? callReadiness.speko
    : typeof status.speko_ready === 'boolean'
      ? status.speko_ready
      : null;
  return {
    twilio: typeof callReadiness.twilio === 'boolean' ? callReadiness.twilio : !!status.twilio_ready,
    plivo: typeof callReadiness.plivo === 'boolean' ? callReadiness.plivo : !!status.plivo_ready,
    vonage: typeof callReadiness.vonage === 'boolean' ? callReadiness.vonage : !!status.vonage_ready,
    speko: spekoReady,
  };
}

function getProviderReadiness(status = {}, channel, provider) {
  const normalizedProvider = String(provider || '').toLowerCase();
  const readiness = status.providers?.[channel]?.readiness || {};
  if (typeof readiness[normalizedProvider] === 'boolean') {
    return readiness[normalizedProvider];
  }
  if (channel === 'call') {
    const callReadiness = buildCallReadinessMap(status);
    if (typeof callReadiness[normalizedProvider] === 'boolean') {
      return callReadiness[normalizedProvider];
    }
  }
  return null;
}

function formatSpekoReadiness(status = {}) {
  const readiness = status.speko_readiness;
  if (!readiness || readiness.evidence !== 'configuration_only') return null;
  const state = readiness.status === 'configured' ? 'configured' : 'not configured';
  const hasEvidenceAge = readiness.evidence_age_seconds !== null &&
    readiness.evidence_age_seconds !== undefined && readiness.evidence_age_seconds !== '';
  const age = hasEvidenceAge ? Number(readiness.evidence_age_seconds) : null;
  const ageLabel = age !== null && Number.isFinite(age) && age >= 0
    ? `; evidence checked ${Math.floor(age)}s ago`
    : '';
  const release = status.speko_release_readiness || readiness.release_readiness;
  const rawBlockerCount = Array.isArray(release?.blockers) ? release.blockers.length : 0;
  const blockerCount = rawBlockerCount > 99 ? '99+' : String(rawBlockerCount);
  const releaseLabel = release && typeof release === 'object'
    ? `; release gate ${String(release.status || 'unknown').replace(/[^a-z_]/gi, '').slice(0, 24)} (${blockerCount} blockers; provider evidence ${String(release.provider_evidence || 'unknown').replace(/[^a-z_]/gi, '').slice(0, 24)})`
    : '';
  const blockerLabel = formatSpekoReleaseBlockers(release?.blockers);
  const gaps = release?.sequence_gaps && typeof release.sequence_gaps === 'object'
    ? `; webhook gaps (${Math.max(1, Math.min(24, Number(release.sequence_gaps.period_hours) || 24))}h): ${Math.max(0, Number(release.sequence_gaps.observed) || 0)} observed, ${Math.max(0, Number(release.sequence_gaps.reconciliation_failures) || 0)} reconciliation failures`
    : '';
  const heartbeat = release?.reconciler?.heartbeat;
  const heartbeatAge = Number(heartbeat?.age_seconds);
  const heartbeatLabel = heartbeat && typeof heartbeat === 'object'
    ? `; reconciler heartbeat ${String(heartbeat.status || 'unknown').replace(/[^a-z_]/gi, '').slice(0, 16)}${Number.isFinite(heartbeatAge) && heartbeatAge >= 0 ? ` (${Math.floor(heartbeatAge)}s ago)` : ''}`
    : '';
  const toolRuntime = release?.agent_tool_runtime && typeof release.agent_tool_runtime === 'object'
    ? `; agent-tool runtime ${String(release.agent_tool_runtime.status || 'unknown').replace(/[^a-z_]/gi, '').slice(0, 20)} (configuration only; selected-agent availability and simulation unknown)`
    : '';
  const rolloutGate = release?.rollout_gate && typeof release.rollout_gate === 'object'
    ? formatSpekoRolloutGate(release.rollout_gate)
    : '';
  const evidenceLedger = status.speko_capability_evidence;
  const evidenceLabel = evidenceLedger && typeof evidenceLedger === 'object'
    ? `; capability evidence ${Math.max(0, Number(evidenceLedger.verified_count) || 0)} verified, ${Math.max(0, Number(evidenceLedger.failed_count) || 0)} failed, ${Math.max(0, Number(evidenceLedger.stale_count) || 0)} stale, ${Math.max(0, Number(evidenceLedger.unknown_count) || 0)} unknown`
    : '';
  return `Speko: ${state}; live verification not performed${ageLabel}${releaseLabel}${blockerLabel}${gaps}${heartbeatLabel}${toolRuntime}${rolloutGate}${evidenceLabel}`;
}

function formatSpekoModelCatalogStatus(status) {
  switch (String(status || '').toLowerCase()) {
    case 'valid':
      return 'configured model allowlist entries found in Router catalogs; voice/language/transport compatibility not verified';
    case 'partially_verified':
      return 'model allowlist partially checked; voice/language/transport compatibility not verified';
    case 'invalid':
      return 'configured model allowlist entries need review';
    case 'unavailable':
      return 'not verified (catalog unavailable)';
    default:
      return 'not verified';
  }
}

function formatSpekoInboundReadiness(status) {
  if (!status || status.evidence !== 'configuration_only') return null;
  const state = status.status === 'configured_locally'
    ? 'configuration complete locally'
    : 'local configuration incomplete';
  const routeMapping = status.checks?.route_configured_locally === false
    ? '; local number-to-route mapping is missing'
    : '';
  return `Speko inbound: ${state}${routeMapping}; provider number-to-agent assignment ${status.provider_route_assignment === 'verified' ? 'verified' : 'unverified'}`;
}

function formatSpekoToolReadiness(data = {}) {
  const evidence = data.evidence && typeof data.evidence === 'object' ? data.evidence : {};
  const status = ['verified', 'partial', 'unknown'].includes(evidence.status)
    ? evidence.status
    : 'unknown';
  const missing = Array.isArray(evidence.missing_tools)
    ? evidence.missing_tools
      .filter((name) => /^[a-zA-Z0-9_.-]{1,80}$/.test(String(name || '')))
      .slice(0, 8)
      .map((name) => String(name))
    : [];
  const unavailable = Array.isArray(evidence.unavailable_tools)
    ? evidence.unavailable_tools
      .filter((name) => /^[a-zA-Z0-9_.-]{1,80}$/.test(String(name || '')))
      .slice(0, 8)
      .map((name) => String(name))
    : [];
  const unverified = Array.isArray(evidence.unverified_tools)
    ? evidence.unverified_tools
      .filter((name) => /^[a-zA-Z0-9_.-]{1,80}$/.test(String(name || '')))
      .slice(0, 8)
      .map((name) => String(name))
    : [];
  const runtimeStatus = ['ready', 'not_ready', 'unknown'].includes(data.tool_runtime?.status)
    ? data.tool_runtime.status
    : 'unknown';
  const simulationMode = ['safe', 'unsafe', 'unknown'].includes(evidence.simulation_mode)
    ? evidence.simulation_mode
    : 'unknown';
  const checkedAt = typeof evidence.checked_at === 'string' && Number.isFinite(Date.parse(evidence.checked_at))
    ? evidence.checked_at.slice(0, 32)
    : 'not checked';
  const ageSeconds = Number(evidence.age_seconds);
  const simulationAge = Number(evidence.simulation_age_seconds);
  const agentId = /^[A-Za-z0-9_-]{1,128}$/.test(String(data.agent_id || ''))
    ? String(data.agent_id)
    : 'unknown';
  const perToolEvidence = Array.isArray(evidence.tool_evidence)
    ? evidence.tool_evidence
      .filter((tool) => /^[a-zA-Z0-9_.-]{1,80}$/.test(String(tool?.name || '')))
      .slice(0, 8)
      .map((tool) => {
        const availability = ['available', 'unavailable', 'missing'].includes(tool.availability)
          ? tool.availability
          : 'unknown';
        const simulation = [
          'mock', 'live', 'default_live_for_evaluations', 'unknown',
        ].includes(tool.simulation_mode)
          ? tool.simulation_mode
          : 'unknown';
        return `${tool.name} (${availability}; simulation ${simulation})`;
      })
    : [];
  const lines = [
    `Selected agent: ${agentId}`,
    `Selected-agent tool catalog: ${status}`,
    `Callback runtime: ${runtimeStatus}`,
    `Simulation mode: ${simulationMode}`,
    `Evaluation confirmation: ${evidence.evaluation_allowed === true ? 'allowed by catalog evidence' : 'blocked'}`,
    `Checked at: ${checkedAt}`,
    `Catalog evidence age: ${Number.isFinite(ageSeconds) && ageSeconds >= 0 ? `${Math.floor(ageSeconds)}s` : 'unknown'}`,
    `Simulation evidence age: ${Number.isFinite(simulationAge) && simulationAge >= 0 ? `${Math.floor(simulationAge)}s` : 'unknown'}`,
  ];
  if (missing.length) lines.push(`Missing expected tools: ${missing.join(', ')}`);
  if (unavailable.length) lines.push(`Unavailable tools: ${unavailable.join(', ')}`);
  if (unverified.length) lines.push(`Unverified tools: ${unverified.join(', ')}`);
  if (perToolEvidence.length) lines.push(`Per-tool evidence: ${perToolEvidence.join('; ')}`);
  return `Speko staging tool evidence\n${lines.join('\n')}`;
}

function formatSpekoInboundAssignment(data = {}) {
  const evidence = data.provider_assignment && typeof data.provider_assignment === 'object'
    ? data.provider_assignment
    : {};
  const status = ['verified', 'failed', 'unknown'].includes(evidence.status)
    ? evidence.status
    : 'unknown';
  const reasonLabels = {
    number_agent_assignment_matches: 'configured number is assigned to the selected agent',
    number_not_found: 'configured number was not found in the provider catalog',
    number_assignment_ambiguous: 'provider catalog returned an ambiguous number assignment',
    number_agent_unassigned: 'provider number has no agent assignment',
    number_agent_assignment_mismatch: 'provider number is assigned to a different agent',
    assignment_evidence_unavailable: 'provider assignment could not be verified',
    assignment_evidence_stale: 'provider assignment evidence is stale',
  };
  const reason = reasonLabels[evidence.reason] || 'provider assignment is unverified';
  const ageSeconds = Number(evidence.age_seconds);
  const checkedAt = typeof evidence.checked_at === 'string' && Number.isFinite(Date.parse(evidence.checked_at))
    ? evidence.checked_at.slice(0, 32)
    : 'not checked';
  const localRoute = data.local_route_configured === true
    ? 'configured'
    : data.local_route_configured === false
      ? 'missing'
      : 'unknown';
  return [
    'Speko staging inbound assignment',
    `Local number-to-route mapping: ${localRoute}`,
    `Provider number-to-agent assignment: ${status} (${reason})`,
    `Checked at: ${checkedAt}`,
    `Evidence age: ${Number.isFinite(ageSeconds) && ageSeconds >= 0 ? `${Math.floor(ageSeconds)}s` : 'unknown'}`,
  ].join('\n');
}

module.exports = {
  buildCallReadinessMap,
  getProviderReadiness,
  formatSpekoReadiness,
  formatSpekoReleaseBlockers,
  formatSpekoRolloutGate,
  formatSpekoModelCatalogStatus,
  formatSpekoInboundReadiness,
  formatSpekoToolReadiness,
  formatSpekoInboundAssignment,
};
