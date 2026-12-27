"use strict";

function parseNamedAdminTokens(rawValue, options = {}) {
  const actorPattern = options.actorPattern || /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
  if (!rawValue) return { tokens: {}, rejected: 0 };
  let parsed;
  try {
    parsed = JSON.parse(rawValue);
  } catch {
    return { tokens: {}, rejected: 1 };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { tokens: {}, rejected: 1 };
  }
  const tokens = {};
  const used = new Set(options.sharedToken ? [options.sharedToken] : []);
  let rejected = 0;
  for (const [actor, token] of Object.entries(parsed)) {
    if (!actorPattern.test(actor) || typeof token !== "string" || token.length < 32 || used.has(token)) {
      rejected += 1;
      continue;
    }
    tokens[actor] = token;
    used.add(token);
  }
  return { tokens, rejected };
}

function parseNamedAdminScopes(rawValue, options = {}) {
  if (!rawValue) return { scopes: {}, rejected: 0 };
  let parsed;
  try {
    parsed = JSON.parse(rawValue);
  } catch {
    return { scopes: {}, rejected: 1 };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { scopes: {}, rejected: 1 };
  }
  const actorPattern = options.actorPattern || /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
  const allowedActors = options.allowedActors ? new Set(options.allowedActors) : null;
  const scopes = {};
  let rejected = 0;
  for (const [actor, entries] of Object.entries(parsed)) {
    if (!actorPattern.test(actor) || (allowedActors && !allowedActors.has(actor)) || !Array.isArray(entries)) {
      rejected += 1;
      continue;
    }
    const validScopes = [...new Set(entries.filter((scope) => typeof scope === "string"
      && (scope === "*" || /^[a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*){1,3}$/.test(scope))))];
    if (validScopes.length !== entries.length || validScopes.length === 0) rejected += 1;
    if (validScopes.length) scopes[actor] = validScopes;
  }
  return { scopes, rejected };
}

module.exports = { parseNamedAdminScopes, parseNamedAdminTokens };
