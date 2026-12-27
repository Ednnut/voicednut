const assert = require("node:assert/strict");
const { TextToSpeechService } = require("../../gateway/TextToSpeechService");

describe("TextToSpeechService generation events", () => {
  it("emits one successful event for generated and cached speech, but not silent prewarm", async () => {
    const service = new TextToSpeechService({ voiceModel: "generation-metric-test" });
    let fetchCount = 0;
    service.fetchSpeechAudio = async () => {
      fetchCount += 1;
      return "YXVkaW8=";
    };
    const generations = [];
    service.on("generation", (event) => generations.push(event));

    await service.generate({ partialResponse: "unique generated metric text 9341" }, 1);
    await service.generate({ partialResponse: "unique generated metric text 9341" }, 2);
    assert.equal(fetchCount, 1);
    await service.generate({ partialResponse: "silent warmup metric text 9341" }, -1, { silent: true });

    assert.equal(fetchCount, 2);
    assert.deepEqual(generations, [{ success: true }, { success: true }]);
  });

  it("counts failed synthesis as a failed generation", async () => {
    const service = new TextToSpeechService({ voiceModel: "generation-failure-test" });
    service.fetchSpeechAudio = async () => {
      const error = new Error("private provider detail +15551234567 api_key=super-secret-value");
      error.code = "ECONNRESET";
      throw error;
    };
    const generations = [];
    service.on("generation", (event) => generations.push(event));
    const logs = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args) => logs.push(args);
    console.error = (...args) => logs.push(args);

    let result;
    try {
      result = await service.generate({
        partialResponse: "Call +15559876543 with account_key=another-secret-value",
      }, 1);
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }

    assert.equal(result.ok, false);
    assert.equal(result.error.message, "Text-to-speech generation failed");
    assert.equal(result.error.code, "ECONNRESET");
    assert.deepEqual(generations, [{ success: false }]);
    assert.doesNotMatch(JSON.stringify(logs), /15551234567|15559876543|super-secret-value|another-secret-value|private provider detail/);
  });

  it("preserves only bounded error fields when strict failure is requested", async () => {
    const service = new TextToSpeechService({ voiceModel: "generation-strict-failure-test" });
    service.fetchSpeechAudio = async () => {
      const error = new Error("provider response contained sensitive text");
      error.status = 503;
      error.code = "provider_unavailable";
      throw error;
    };

    await assert.rejects(
      service.generate({ partialResponse: "unique strict failure metric text 9343" }, 1, { throwOnError: true }),
      (error) => error.message === "Text-to-speech generation failed" &&
        error.code === "provider_unavailable" && error.status === 503,
    );
  });
});
