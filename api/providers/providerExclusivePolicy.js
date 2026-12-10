"use strict";

function normalizeCallProvider(value) {
  return String(value || "").trim().toLowerCase();
}

function assertSpekoExclusiveCallProvider({
  exclusiveMode,
  requestedProvider,
  activeProvider,
} = {}) {
  if (exclusiveMode !== true) {
    return normalizeCallProvider(requestedProvider || activeProvider);
  }

  const requested = normalizeCallProvider(requestedProvider);
  const active = normalizeCallProvider(activeProvider);
  if (requested && requested !== "speko") {
    const error = new Error("Speko exclusive mode is enabled; voice calls cannot use another provider.");
    error.code = "speko_exclusive_mode_enabled";
    error.status = 409;
    throw error;
  }
  if (active && active !== "speko") {
    const error = new Error("Speko exclusive mode is enabled; voice calls cannot use another provider.");
    error.code = "speko_exclusive_mode_enabled";
    error.status = 409;
    throw error;
  }
  return "speko";
}

module.exports = { assertSpekoExclusiveCallProvider };
