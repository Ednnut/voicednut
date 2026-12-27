const assert = require("node:assert/strict");
const {
  CAPTURE_STATES,
  CAPTURE_EVENTS,
  CAPTURE_TRANSITIONS,
  resolveCaptureTransition,
} = require("../../functions/digitCaptureStatePolicy");

describe("digit capture state policy", () => {
  it("resolves every declared transition to the same target state", () => {
    Object.entries(CAPTURE_TRANSITIONS).forEach(([state, transitions]) => {
      Object.entries(transitions).forEach(([event, nextState]) => {
        assert.equal(resolveCaptureTransition(state, event), nextState);
      });
    });
  });

  it("preserves retry, fallback, terminal, and reset transitions", () => {
    assert.equal(
      resolveCaptureTransition(CAPTURE_STATES.COLLECTING, CAPTURE_EVENTS.PROMPT_RETRY),
      CAPTURE_STATES.RETRYING,
    );
    assert.equal(
      resolveCaptureTransition(CAPTURE_STATES.RETRYING, CAPTURE_EVENTS.FINAL_ATTEMPT_WARN),
      CAPTURE_STATES.FINAL_ATTEMPT,
    );
    assert.equal(
      resolveCaptureTransition(CAPTURE_STATES.COLLECTING, CAPTURE_EVENTS.FALLBACK),
      CAPTURE_STATES.FALLBACK_CHANNEL,
    );
    assert.equal(
      resolveCaptureTransition(CAPTURE_STATES.WAITING, CAPTURE_EVENTS.COMPLETE),
      CAPTURE_STATES.COMPLETED,
    );
    assert.equal(
      resolveCaptureTransition(CAPTURE_STATES.COMPLETED, CAPTURE_EVENTS.RESET),
      CAPTURE_STATES.IDLE,
    );
  });

  it("rejects undeclared state/event pairs", () => {
    assert.equal(resolveCaptureTransition(CAPTURE_STATES.IDLE, CAPTURE_EVENTS.COMPLETE), undefined);
    assert.equal(resolveCaptureTransition("unknown", CAPTURE_EVENTS.START_COLLECT), undefined);
    assert.equal(resolveCaptureTransition(CAPTURE_STATES.WAITING, "unknown"), undefined);
  });
});
