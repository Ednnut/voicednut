'use strict';

const PROVIDERS = new Set(['speko', 'twilio', 'plivo', 'vonage']);

function safeText(value, limit = 160) {
  return typeof value === 'string' ? value.slice(0, limit) : '';
}

function safeCatalogItem(item, kind) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const result = {};
  for (const key of kind === 'agent'
    ? ['id', 'name', 'label', 'version', 'version_number', 'purpose', 'description', 'language', 'readiness', 'voice_model', 'model', 'script_name', 'evaluation_status']
    : ['id', 'name', 'label', 'version', 'purpose', 'description', 'business_id', 'speko_agent_id', 'speko_agent_version', 'agent_id', 'agent_version', 'flow_type']) {
    const value = item[key];
    if (typeof value === 'string' || typeof value === 'number') result[key] = typeof value === 'string' ? safeText(value, 240) : value;
  }
  for (const key of ['tools', 'knowledge', 'objective_tags']) {
    if (Array.isArray(item[key])) {
      result[key] = item[key].slice(0, 20).map((value) => {
        if (typeof value === 'string') return safeText(value, 80);
        if (value && typeof value === 'object') return safeText(value.name || value.label || value.id, 80);
        return '';
      }).filter(Boolean);
    }
  }
  return result.id == null ? null : result;
}

function normalizeCallCatalogCache(value, now = Date.now()) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const provider = safeText(value.provider, 32).toLowerCase();
  const cachedAt = Number(value.cachedAt);
  const source = value.callOptions;
  if (!PROVIDERS.has(provider) || !Number.isFinite(cachedAt) || !source || typeof source !== 'object') return null;
  if (cachedAt > now || now - cachedAt > 24 * 60 * 60 * 1000) return null;
  const page = (input, kind) => ({
    items: (Array.isArray(input?.items) ? input.items : []).slice(0, 100)
      .map((item) => safeCatalogItem(item, kind)).filter(Boolean),
    total: Math.max(0, Math.min(10000, Number(input?.total) || 0)),
    next_cursor: typeof input?.next_cursor === 'string' ? input.next_cursor.slice(0, 64) : null,
    ...(kind === 'agent' ? {
      default_agent_id: typeof input?.default_agent_id === 'string' ? input.default_agent_id.slice(0, 128) : null,
      stale: input?.stale === true,
    } : {}),
  });
  const safeReferences = (items) => (Array.isArray(items) ? items : []).slice(0, 20).map((item) => {
    if (typeof item === 'string' || typeof item === 'number') return item;
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const reference = {};
    for (const key of ['id', 'agent_id', 'script_id', 'name', 'type']) {
      if (typeof item[key] === 'string' || typeof item[key] === 'number') {
        reference[key] = typeof item[key] === 'string' ? safeText(item[key], 128) : item[key];
      }
    }
    return Object.keys(reference).length ? reference : null;
  }).filter(Boolean);
  const safeCapabilities = source.capabilities && typeof source.capabilities === 'object' && !Array.isArray(source.capabilities)
    ? Object.fromEntries(Object.entries(source.capabilities).slice(0, 40).filter(([, value]) =>
      typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string').map(([key, value]) => [
      safeText(key, 80), typeof value === 'string' ? safeText(value, 160) : value,
    ]))
    : {};
  const safeCallerIds = (Array.isArray(source.caller_ids) ? source.caller_ids : []).slice(0, 20).map((item) => {
    if (typeof item === 'string') return safeText(item, 32);
    if (!item || typeof item !== 'object') return null;
    return {
      id: safeText(item.id, 32), number: safeText(item.number, 32),
      provider: safeText(item.provider, 32), default: item.default === true,
    };
  }).filter(Boolean);
  const preferences = source.operator_preferences && typeof source.operator_preferences === 'object'
    ? source.operator_preferences
    : {};
  return {
    provider,
    cachedAt,
    callOptions: {
      success: true,
      provider,
      active_provider: provider,
      readiness: 'unknown',
      caller_ids: safeCallerIds,
      quota: ['string', 'number'].includes(typeof source.quota) ? source.quota : null,
      capabilities: safeCapabilities,
      agents: page(source.agents, 'agent'),
      scripts: page(source.scripts, 'script'),
      recommended: source.recommended && typeof source.recommended === 'object'
        ? { agent_id: source.recommended.agent_id ?? null, script_id: source.recommended.script_id ?? null }
        : { agent_id: null, script_id: null },
      recent: safeReferences(source.recent),
      favorites: safeReferences(source.favorites),
      operator_preferences: {
        layout: preferences.layout === 'expanded' ? 'expanded' : 'compact',
        transcript_turns: Math.max(0, Math.min(5, Number(preferences.transcript_turns) || 3)),
        notification_level: safeText(preferences.notification_level || 'normal', 32),
        language: safeText(preferences.language || 'en', 32),
      },
      catalog_stale: true,
    },
  };
}

module.exports = { normalizeCallCatalogCache };
