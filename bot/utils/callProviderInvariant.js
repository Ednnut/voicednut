"use strict";

function assertSpekoExclusivePayload({
  exclusiveMode,
  providerSnapshot,
  payloadProvider,
} = {}) {
  if (exclusiveMode !== true) return;
  const snapshot = String(providerSnapshot || "").trim().toLowerCase();
  const payload = String(payloadProvider || "").trim().toLowerCase();
  if (snapshot !== "speko" || (payload && payload !== "speko")) {
    const error = new Error("Call provider changed during setup. No call was submitted; restart setup using Speko.");
    error.code = "speko_exclusive_mode_enabled";
    error.status = 409;
    error.userMessage = error.message;
    throw error;
  }
}

module.exports = { assertSpekoExclusivePayload };
