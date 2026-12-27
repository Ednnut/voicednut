"use strict";

function normalizeInteractionIndex(value) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
    return null;
  }
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric >= 0 && numeric <= 100000
    ? numeric
    : null;
}

class AssistantResponseTimingTracker {
  constructor(options = {}) {
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
    this.pendingByCall = new Map();
    this.completedByCall = new Map();
  }

  begin(options = {}) {
    const callSid = String(options.callSid || "").trim();
    const interactionIndex = normalizeInteractionIndex(options.interactionIndex);
    if (!callSid || interactionIndex === null) return false;
    const completed = this.completedByCall.get(callSid);
    if (completed?.has(interactionIndex)) return false;
    let pending = this.pendingByCall.get(callSid);
    if (!pending) {
      pending = new Map();
      this.pendingByCall.set(callSid, pending);
    }
    if (pending.has(interactionIndex)) return false;
    pending.set(interactionIndex, {
      startedAtMs: this.now(),
      provider: String(options.provider || "unknown").slice(0, 32),
      direction: options.direction === "inbound" ? "inbound" : "outbound",
      runtime: String(options.runtime || "legacy").slice(0, 32),
    });
    return true;
  }

  record(callSidValue, interactionIndexValue, runtime) {
    const callSid = String(callSidValue || "").trim();
    const interactionIndex = normalizeInteractionIndex(interactionIndexValue);
    if (!callSid || interactionIndex === null) return null;
    const pending = this.pendingByCall.get(callSid);
    const timing = pending?.get(interactionIndex);
    if (!timing) return null;
    pending.delete(interactionIndex);
    if (pending.size === 0) this.pendingByCall.delete(callSid);
    let completed = this.completedByCall.get(callSid);
    if (!completed) {
      completed = new Set();
      this.completedByCall.set(callSid, completed);
    }
    completed.add(interactionIndex);
    return {
      callSid,
      interactionIndex,
      elapsedMs: Math.max(0, this.now() - timing.startedAtMs),
      provider: timing.provider,
      direction: timing.direction,
      runtime: String(runtime || timing.runtime).slice(0, 32),
    };
  }

  finalize(callSidValue) {
    const callSid = String(callSidValue || "").trim();
    if (!callSid) return [];
    const pending = this.pendingByCall.get(callSid);
    const missing = pending
      ? [...pending.entries()].map(([interactionIndex, timing]) => ({
          callSid,
          interactionIndex,
          provider: timing.provider,
          direction: timing.direction,
          runtime: timing.runtime,
        }))
      : [];
    this.pendingByCall.delete(callSid);
    this.completedByCall.delete(callSid);
    return missing;
  }

  clear(callSidValue) {
    const callSid = String(callSidValue || "").trim();
    if (!callSid) return;
    this.pendingByCall.delete(callSid);
    this.completedByCall.delete(callSid);
  }
}

module.exports = { AssistantResponseTimingTracker };
