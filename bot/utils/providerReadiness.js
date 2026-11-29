const SPEKO_RELEASE_BLOCKER_LABELS = Object.freeze({
  speko_not_configured: 'Speko is not configured',
  live_provider_evidence_unknown: 'live provider evidence is unverified',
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
  return `Speko: ${state}; live verification not performed${ageLabel}${releaseLabel}${blockerLabel}${gaps}${heartbeatLabel}${toolRuntime}`;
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
  return `Speko inbound: ${state}; provider number-to-agent assignment ${status.provider_route_assignment === 'verified' ? 'verified' : 'unverified'}`;
}

module.exports = {
  buildCallReadinessMap,
  getProviderReadiness,
  formatSpekoReadiness,
  formatSpekoReleaseBlockers,
  formatSpekoModelCatalogStatus,
  formatSpekoInboundReadiness,
};
