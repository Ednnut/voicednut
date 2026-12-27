const assert = require("node:assert/strict");
const { AssistantResponseTimingTracker } = require("../../observability/assistantResponseTiming");

describe("assistant response timing tracker", () => {
  it("records only the first audio event for a response interaction", () => {
    let now = 100;
    const tracker = new AssistantResponseTimingTracker({ now: () => now });
    assert.equal(tracker.begin({
      callSid: "call-turn-1",
      interactionIndex: 3,
      provider: "twilio",
      direction: "inbound",
      runtime: "tts",
    }), true);
    now = 250;
    assert.deepEqual(tracker.record("call-turn-1", 3, "tts"), {
      callSid: "call-turn-1",
      interactionIndex: 3,
      elapsedMs: 150,
      provider: "twilio",
      direction: "inbound",
      runtime: "tts",
    });
    assert.equal(tracker.record("call-turn-1", 3, "tts"), null);
    assert.deepEqual(tracker.finalize("call-turn-1"), []);
  });

  it("preserves a turn through repeated stream setup and finalizes only missing turns", () => {
    let now = 1000;
    const tracker = new AssistantResponseTimingTracker({ now: () => now });
    assert.equal(tracker.begin({ callSid: "call-turn-2", interactionIndex: 4, provider: "plivo" }), true);
    now = 1200;
    assert.equal(tracker.begin({ callSid: "call-turn-2", interactionIndex: 4, provider: "plivo" }), false);
    assert.equal(tracker.begin({ callSid: "call-turn-2", interactionIndex: 5, provider: "plivo" }), true);
    assert.deepEqual(tracker.record("call-turn-2", 4, "tts"), {
      callSid: "call-turn-2",
      interactionIndex: 4,
      elapsedMs: 200,
      provider: "plivo",
      direction: "outbound",
      runtime: "tts",
    });
    assert.deepEqual(tracker.finalize("call-turn-2"), [{
      callSid: "call-turn-2",
      interactionIndex: 5,
      provider: "plivo",
      direction: "outbound",
      runtime: "legacy",
    }]);
    assert.deepEqual(tracker.finalize("call-turn-2"), []);
  });

  it("rejects invalid call or interaction identifiers", () => {
    const tracker = new AssistantResponseTimingTracker();
    assert.equal(tracker.begin({ callSid: "", interactionIndex: 1 }), false);
    assert.equal(tracker.begin({ callSid: "call", interactionIndex: -1 }), false);
    for (const interactionIndex of [null, undefined, "", "   "]) {
      assert.equal(tracker.begin({ callSid: "call", interactionIndex }), false);
      assert.equal(tracker.record("call", interactionIndex, "tts"), null);
    }
    assert.equal(tracker.begin({ callSid: "call", interactionIndex: 0 }), true);
    assert.equal(tracker.record("call", 0, "tts").interactionIndex, 0);
    assert.equal(tracker.record("call", 0, "tts"), null);
    assert.deepEqual(tracker.finalize(""), []);
  });
});
