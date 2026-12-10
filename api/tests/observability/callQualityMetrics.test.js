const assert = require("node:assert/strict");
const Database = require("../../db/db");
const {
  recordFirstAssistantAudioMetric,
} = require("../../observability/callQualityMetrics");

describe("call quality metrics", () => {
  it("records first assistant audio once with bounded, non-PII dimensions and SLO signal", async () => {
    const writes = [];
    const health = [];
    const database = {
      async addCallMetricOnce(...args) {
        writes.push(args);
        return { inserted: true };
      },
      async logServiceHealth(...args) {
        health.push(args);
      },
    };

    await recordFirstAssistantAudioMetric(database, {
      callSid: "call-quality-test",
      elapsedMs: 12034.9,
      thresholdMs: 12000,
      provider: "speko",
      direction: "inbound",
      runtime: "voice_agent",
    });

    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0], [
      "call-quality-test",
      "first_assistant_audio_ms",
      12034,
      {
        provider: "speko",
        direction: "inbound",
        runtime: "voice_agent",
        threshold_ms: 12000,
      },
    ]);
    assert.equal(health.length, 1);
    assert.deepEqual(health[0], ["call_slo", "degraded", {
      call_sid: "call-quality-test",
      metric: "first_assistant_audio_ms",
      value: 12034,
      threshold_ms: 12000,
    }]);
  });

  it("skips duplicate metric SLO alerts and ignores invalid timing data", async () => {
    const writes = [];
    const health = [];
    const database = {
      async addCallMetricOnce(...args) {
        writes.push(args);
        return { inserted: false };
      },
      async logServiceHealth(...args) { health.push(args); },
    };
    await recordFirstAssistantAudioMetric(database, {
      callSid: "call-quality-test",
      elapsedMs: 13000,
      thresholdMs: 12000,
    });
    await recordFirstAssistantAudioMetric(database, {
      callSid: "",
      elapsedMs: 1,
    });
    assert.equal(writes.length, 1);
    assert.equal(health.length, 0);
  });

  it("records transcript write failures without persisting transcript content or error text", async () => {
    const metrics = [];
    const database = Object.create(Database.prototype);
    database.db = {
      prepare() {
        return {
          run(_values, callback) {
            queueMicrotask(() => callback(new Error("sensitive database detail")));
          },
          finalize() {},
        };
      },
    };
    database.addCallMetric = async (...args) => { metrics.push(args); };

    await assert.rejects(database.addTranscript({
      call_sid: "call-transcript-test",
      speaker: "user",
      message: "private transcript text",
      interaction_count: 1,
    }), /sensitive database detail/);
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(metrics.length, 1);
    assert.deepEqual(metrics[0], [
      "call-transcript-test",
      "transcript_persistence_failure",
      1,
      {
        failure_scope: "transcript_write",
        speaker: "user",
      },
    ]);
    assert.doesNotMatch(JSON.stringify(metrics), /private transcript text|sensitive database detail/);
  });
});
