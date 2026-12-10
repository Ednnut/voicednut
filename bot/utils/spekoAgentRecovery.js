'use strict';

const STALE_AGENT_CHECKS = new Set([
  'agent:speko_agent_not_found',
  'agent_version:speko_agent_version_not_found',
]);

function isStaleAgentSelection(checks) {
  return Array.isArray(checks) && checks.some((check) =>
    check?.ready === false && STALE_AGENT_CHECKS.has(`${check.key}:${check.code}`)
  );
}

function isStaleAgentVersion(checks) {
  return Array.isArray(checks) && checks.some((check) =>
    check?.ready === false && check.key === 'agent_version' &&
    check.code === 'speko_agent_version_not_found'
  );
}

/**
 * Run Speko preflight once, allowing a single agent reselection only when the
 * API explicitly reports a stale agent or pinned agent version. This helper
 * never submits a call; callers must require the returned data.success === true.
 */
async function preflightWithSpekoAgentRecovery({ runPreflight, selectAgent, payload, script = {} }) {
  if (typeof runPreflight !== 'function' || typeof selectAgent !== 'function' || !payload) {
    throw new TypeError('Speko preflight recovery requires preflight, selection, and payload handlers.');
  }

  let response;
  try {
    response = await runPreflight(payload);
  } catch (error) {
    const data = error?.response?.data;
    if (!isStaleAgentSelection(data?.checks)) throw error;
    response = { data };
  }

  let data = response?.data || response;
  const checks = Array.isArray(data?.checks) ? data.checks : [];
  if (data?.success === true || !isStaleAgentSelection(checks)) {
    return { data, recovered: false };
  }

  const staleVersion = isStaleAgentVersion(checks);
  const selectionScript = staleVersion
    ? { ...script, speko_agent_version: null }
    : script;
  const selected = await selectAgent({ script: selectionScript, staleVersion });
  if (!selected || !String(selected.speko_agent_id || '').trim()) {
    throw new Error('Speko agent reselection did not return an agent.');
  }

  // Keep every other call detail intact and clear old pins when a fresh agent
  // is selected. The selector may explicitly supply a new valid pin.
  payload.speko_agent_id = selected.speko_agent_id;
  payload.speko_agent_version = selected.speko_agent_version || null;
  response = await runPreflight(payload);
  data = response?.data || response;
  return { data, recovered: true };
}

module.exports = {
  isStaleAgentSelection,
  isStaleAgentVersion,
  preflightWithSpekoAgentRecovery,
};
