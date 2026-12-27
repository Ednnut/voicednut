const assert = require("node:assert/strict");
const Database = require("../../db/db");
const {
  recordFirstAssistantAudioMetric,
  recordMissingFirstAssistantAudioMetric,
  recordVoiceResponseLatencyMetric,
  recordMissingVoiceResponseAudioMetric,
  recordTtsGenerationMetric,
  recordAsrConfidenceMetric,
  recordMissingAsrConfidenceMetric,
  recordToolExecutionLatencyMetric,
} = require("../../observability/callQualityMetrics");

describe("call quality metrics", () => {
  it("records bounded tool timing dimensions without arguments or error content", async () => {
    const writes = [];
    const database = { async addCallMetric(...args) { writes.push(args); } };
    await recordToolExecutionLatencyMetric(database, {
      callSid: "call-tool-metric",
      tool: "lookup_customer",
      provider: "TWILIO",
      outcome: "failure",
      elapsedMs: 300999.8,
      args: { phone: "+15551234567" },
      error: new Error("private provider details"),
    });
    assert.deepEqual(writes, [[
      "call-tool-metric",
      "tool_execution_latency_ms",
      300000,
      { provider: "twilio", tool: "lookup_customer", outcome: "failure" },
    ]]);
    await recordToolExecutionLatencyMetric(database, {
      callSid: "call-tool-metric",
      tool: "bad tool name",
      elapsedMs: -1,
    });
    assert.equal(writes.length, 1);
  });

  it("records a metadata-only missing-confidence marker", async () => {
    const writes = [];
    await recordMissingAsrConfidenceMetric({ async addCallMetric(...args) { writes.push(args); } }, {
      callSid: "call-asr-missing",
      provider: "twilio",
      sttProvider: "deepgram",
      direction: "outbound",
    });
    assert.deepEqual(writes, [[
      "call-asr-missing",
      "asr_confidence_missing",
      1,
      { provider: "twilio", stt_provider: "deepgram", direction: "outbound" },
    ]]);
  });
  it("records bounded ASR confidence without transcript content", async () => {
    const writes = [];
    const database = { async addCallMetric(...args) { writes.push(args); } };
    await recordAsrConfidenceMetric(database, {
      callSid: "call-asr-confidence",
      confidence: 0.87654,
      provider: "TWILIO",
      sttProvider: "DEEPGRAM",
      direction: "inbound",
      transcript: "private transcript text",
    });
    assert.deepEqual(writes, [[
      "call-asr-confidence",
      "asr_confidence",
      0.877,
      { provider: "twilio", stt_provider: "deepgram", direction: "inbound" },
    ]]);
    await recordAsrConfidenceMetric(database, { callSid: "call-asr-confidence", confidence: 1.1 });
    await recordAsrConfidenceMetric(database, { callSid: "call-asr-confidence", confidence: -0.1 });
    assert.equal(writes.length, 1);
  });
  it("records TTS generations with bounded dimensions and no error text", async () => {
    const writes = [];
    const database = { async addCallMetric(...args) { writes.push(args); } };
    await recordTtsGenerationMetric(database, {
      callSid: "call-tts-failure",
      provider: "TWILIO",
      direction: "inbound",
      runtime: "legacy",
      success: false,
      error: new Error("private provider diagnostic"),
    });
    assert.deepEqual(writes, [[
      "call-tts-failure",
      "voice_tts_generation",
      1,
      { provider: "twilio", direction: "inbound", runtime: "legacy", success: false },
    ]]);
  });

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

  it("records a bounded call-level missing-audio marker once", async () => {
    const writes = [];
    const database = {
      async addCallMetricOnce(...args) {
        writes.push(args);
        return { inserted: true };
      },
    };
    await recordMissingFirstAssistantAudioMetric(database, {
      callSid: "call-without-audio",
      provider: "P".repeat(80),
      direction: "inbound",
    });
    assert.deepEqual(writes, [[
      "call-without-audio",
      "first_assistant_audio_missing",
      1,
      { provider: "P".repeat(32), direction: "inbound" },
    ]]);
  });

  it("records per-turn response latency and missing-turn outcomes with bounded dimensions", async () => {
    const writes = [];
    const database = { async addCallMetric(...args) { writes.push(args); } };
    await recordVoiceResponseLatencyMetric(database, {
      callSid: "call-turn-metrics",
      interactionIndex: 4,
      elapsedMs: 801.8,
      provider: "twilio",
      direction: "inbound",
      runtime: "tts",
    });
    await recordMissingVoiceResponseAudioMetric(database, {
      callSid: "call-turn-metrics",
      interactionIndex: 5,
      provider: "twilio",
      direction: "inbound",
      runtime: "tts",
    });
    assert.deepEqual(writes, [
      ["call-turn-metrics", "voice_response_latency_ms", 801, {
        provider: "twilio", direction: "inbound", runtime: "tts", interaction_index: 4,
      }],
      ["call-turn-metrics", "voice_response_audio_missing", 1, {
        provider: "twilio", direction: "inbound", runtime: "tts", interaction_index: 5,
      }],
    ]);
  });

  it("rejects missing or blank interaction indexes without writing turn metrics", async () => {
    const writes = [];
    const database = { async addCallMetric(...args) { writes.push(args); } };
    for (const interactionIndex of [null, undefined, "", "   "]) {
      await recordVoiceResponseLatencyMetric(database, {
        callSid: "call-invalid-turn-index",
        interactionIndex,
        elapsedMs: 100,
      });
      await recordMissingVoiceResponseAudioMetric(database, {
        callSid: "call-invalid-turn-index",
        interactionIndex,
      });
    }
    assert.deepEqual(writes, []);

    await recordVoiceResponseLatencyMetric(database, {
      callSid: "call-zero-turn-index",
      interactionIndex: 0,
      elapsedMs: 100,
    });
    assert.equal(writes.length, 1);
    assert.equal(writes[0][3].interaction_index, 0);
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
