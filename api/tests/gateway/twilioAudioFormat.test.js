"use strict";

const assert = require("node:assert/strict");
const { TWILIO_AUDIO_FORMAT } = require("../../gateway/twilioAudioFormat");
const { TextToSpeechService } = require("../../gateway/TextToSpeechService");
const { StreamService } = require("../../gateway/StreamService");

describe("Twilio media audio format contract", () => {
  it("keeps Deepgram TTS defaults aligned with stream duration accounting", () => {
    const tts = new TextToSpeechService({});
    const stream = new StreamService(null);
    const pcmuSecond = Buffer.alloc(TWILIO_AUDIO_FORMAT.bytesPerSecond, 0xff).toString("base64");

    assert.equal(tts.encoding, TWILIO_AUDIO_FORMAT.encoding);
    assert.equal(tts.sampleRate, TWILIO_AUDIO_FORMAT.sampleRate);
    assert.equal(tts.container, TWILIO_AUDIO_FORMAT.container);
    assert.equal(stream.estimateAudioStats(pcmuSecond).durationMs, 1000);
  });
});
