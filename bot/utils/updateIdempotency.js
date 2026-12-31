'use strict';

const DEFAULT_TTL_MS = 5 * 60 * 1000;

function prune(history, now, ttlMs) {
  for (const [key, timestamp] of Object.entries(history || {})) {
    if (!timestamp || now - Number(timestamp) > ttlMs) delete history[key];
  }
}

function claimUpdate(ctx, kind, identity, ttlMs = DEFAULT_TTL_MS) {
  if (!ctx?.session) ctx.session = {};
  const history = ctx.session.updateIdempotency || {};
  const now = Date.now();
  prune(history, now, ttlMs);
  const key = `${String(kind || 'update')}:${String(identity || '')}`;
  if (!identity || history[key]) return { accepted: false, duplicate: true };
  history[key] = now;
  ctx.session.updateIdempotency = history;
  return { accepted: true, duplicate: false };
}

module.exports = { claimUpdate, prune, DEFAULT_TTL_MS };
