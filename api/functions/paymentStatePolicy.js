"use strict";

const PAYMENT_STATES = Object.freeze({
  DISABLED: "disabled",
  READY: "ready",
  REQUESTED: "requested",
  ACTIVE: "active",
  COMPLETED: "completed",
  FAILED: "failed",
});

const PAYMENT_STATE_ALIASES = Object.freeze({
  disabled: PAYMENT_STATES.DISABLED,
  ready: PAYMENT_STATES.READY,
  requested: PAYMENT_STATES.REQUESTED,
  pending: PAYMENT_STATES.REQUESTED,
  active: PAYMENT_STATES.ACTIVE,
  started: PAYMENT_STATES.ACTIVE,
  collecting: PAYMENT_STATES.ACTIVE,
  in_progress: PAYMENT_STATES.ACTIVE,
  completed: PAYMENT_STATES.COMPLETED,
  success: PAYMENT_STATES.COMPLETED,
  failed: PAYMENT_STATES.FAILED,
  error: PAYMENT_STATES.FAILED,
});

const PAYMENT_TRANSITIONS = Object.freeze({
  [PAYMENT_STATES.DISABLED]: new Set([PAYMENT_STATES.READY]),
  [PAYMENT_STATES.READY]: new Set([
    PAYMENT_STATES.REQUESTED,
    PAYMENT_STATES.ACTIVE,
    PAYMENT_STATES.COMPLETED,
    PAYMENT_STATES.FAILED,
    PAYMENT_STATES.DISABLED,
  ]),
  [PAYMENT_STATES.REQUESTED]: new Set([
    PAYMENT_STATES.ACTIVE,
    PAYMENT_STATES.COMPLETED,
    PAYMENT_STATES.FAILED,
    PAYMENT_STATES.READY,
    PAYMENT_STATES.DISABLED,
  ]),
  [PAYMENT_STATES.ACTIVE]: new Set([
    PAYMENT_STATES.COMPLETED,
    PAYMENT_STATES.FAILED,
    PAYMENT_STATES.READY,
    PAYMENT_STATES.DISABLED,
  ]),
  [PAYMENT_STATES.COMPLETED]: new Set([
    PAYMENT_STATES.REQUESTED,
    PAYMENT_STATES.READY,
    PAYMENT_STATES.DISABLED,
  ]),
  [PAYMENT_STATES.FAILED]: new Set([
    PAYMENT_STATES.REQUESTED,
    PAYMENT_STATES.READY,
    PAYMENT_STATES.DISABLED,
  ]),
});

const PAYMENT_TERMINAL_STATES = new Set([
  PAYMENT_STATES.COMPLETED,
  PAYMENT_STATES.FAILED,
  PAYMENT_STATES.DISABLED,
]);

function normalizePaymentState(state, fallback = PAYMENT_STATES.READY) {
  const key = String(state || "").trim().toLowerCase().replace(/\s+/g, "_");
  return PAYMENT_STATE_ALIASES[key] || fallback;
}

function normalizePaymentResult(value = "") {
  const normalized = String(value || "").trim().toLowerCase();
  if (!normalized) return "unknown";
  if (["success", "successful", "approved"].includes(normalized)) return "success";
  if (["failed", "failure", "declined", "error"].includes(normalized)) return "failed";
  return normalized;
}

function resolveCurrentPaymentState(callConfig = {}) {
  if (callConfig?.payment_state) {
    return normalizePaymentState(callConfig.payment_state, PAYMENT_STATES.READY);
  }
  const hasExplicitEnabledFlag = Object.prototype.hasOwnProperty.call(callConfig || {}, "payment_enabled");
  if (hasExplicitEnabledFlag && callConfig?.payment_enabled !== true) return PAYMENT_STATES.DISABLED;
  if (callConfig?.payment_in_progress === true) return PAYMENT_STATES.ACTIVE;
  const lastResult = normalizePaymentResult(callConfig?.payment_last_result?.result || "");
  if (lastResult === "success") return PAYMENT_STATES.COMPLETED;
  if (lastResult === "failed") return PAYMENT_STATES.FAILED;
  return PAYMENT_STATES.READY;
}

function canTransitionPaymentState(previousState, nextState) {
  const previous = normalizePaymentState(previousState, null);
  const target = normalizePaymentState(nextState, null);
  if (!previous || !target) return false;
  if (previous === target) return true;
  return PAYMENT_TRANSITIONS[previous]?.has(target) === true;
}

module.exports = {
  PAYMENT_STATES,
  PAYMENT_TRANSITIONS,
  PAYMENT_TERMINAL_STATES,
  normalizePaymentState,
  normalizePaymentResult,
  resolveCurrentPaymentState,
  canTransitionPaymentState,
};
