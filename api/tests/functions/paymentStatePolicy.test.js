const assert = require("node:assert/strict");
const {
  PAYMENT_STATES,
  normalizePaymentState,
  normalizePaymentResult,
  resolveCurrentPaymentState,
  canTransitionPaymentState,
} = require("../../functions/paymentStatePolicy");

describe("payment state policy", () => {
  it("normalizes provider and legacy state/result aliases", () => {
    assert.equal(normalizePaymentState("in progress"), PAYMENT_STATES.ACTIVE);
    assert.equal(normalizePaymentState("pending"), PAYMENT_STATES.REQUESTED);
    assert.equal(normalizePaymentState("unexpected", "fallback"), "fallback");
    assert.equal(normalizePaymentResult(" APPROVED "), "success");
    assert.equal(normalizePaymentResult("declined"), "failed");
    assert.equal(normalizePaymentResult("reviewing"), "reviewing");
    assert.equal(normalizePaymentResult(""), "unknown");
  });

  it("derives the persisted-compatible state from legacy call fields", () => {
    assert.equal(resolveCurrentPaymentState({}), PAYMENT_STATES.READY);
    assert.equal(resolveCurrentPaymentState({ payment_enabled: false }), PAYMENT_STATES.DISABLED);
    assert.equal(resolveCurrentPaymentState({ payment_in_progress: true }), PAYMENT_STATES.ACTIVE);
    assert.equal(resolveCurrentPaymentState({ payment_last_result: { result: "approved" } }), PAYMENT_STATES.COMPLETED);
    assert.equal(resolveCurrentPaymentState({ payment_last_result: { result: "declined" } }), PAYMENT_STATES.FAILED);
    assert.equal(resolveCurrentPaymentState({ payment_state: "pending" }), PAYMENT_STATES.REQUESTED);
  });

  it("allows only declared lifecycle transitions and idempotent same-state writes", () => {
    assert.equal(canTransitionPaymentState("ready", "requested"), true);
    assert.equal(canTransitionPaymentState("requested", "active"), true);
    assert.equal(canTransitionPaymentState("active", "completed"), true);
    assert.equal(canTransitionPaymentState("completed", "requested"), true);
    assert.equal(canTransitionPaymentState("failed", "disabled"), true);
    assert.equal(canTransitionPaymentState("active", "requested"), false);
    assert.equal(canTransitionPaymentState("disabled", "completed"), false);
    assert.equal(canTransitionPaymentState("unknown", "ready"), false);
    assert.equal(canTransitionPaymentState("ready", "ready"), true);
  });
});
