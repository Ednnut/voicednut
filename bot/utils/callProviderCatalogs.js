function normalizeSpekoAgentCatalog(data = {}) {
  const agents = Array.isArray(data?.agents) ? data.agents : null;
  if (!agents) throw new Error('Speko returned an invalid agent catalogue response.');
  const normalized = agents
    .map((agent) => ({
      id: String(agent?.id || '').trim(),
      label: String(agent?.name || agent?.id || '').trim(),
    }))
    .filter((agent) => agent.id);
  return {
    agents: normalized,
    defaultAgentId: String(data?.default_agent_id || '').trim(),
  };
}

function normalizeSpekoVoiceCatalog(data = {}) {
  const voices = data?.voices?.voices;
  if (!Array.isArray(voices)) throw new Error('Speko returned an invalid voice catalogue response.');
  return voices
    .map((entry) => ({
      id: String(entry?.id || '').trim(),
      label: String(entry?.name || entry?.id || '').trim(),
      description: String(entry?.vendor || '').trim(),
      gender: 'unknown',
      style: 'balanced',
    }))
    .filter((entry) => entry.id);
}

module.exports = { normalizeSpekoAgentCatalog, normalizeSpekoVoiceCatalog };
