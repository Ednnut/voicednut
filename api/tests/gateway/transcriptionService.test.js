"use strict";

const assert = require("node:assert/strict");
const EventEmitter = require("node:events");
const { LiveTranscriptionEvents } = require("@deepgram/sdk");
const { TranscriptionService } = require("../../gateway/TranscriptionService");

describe("TranscriptionService privacy-safe logging", () => {
  it("keeps transcript, metadata, and provider error contents out of logs", () => {
    const connection = new EventEmitter();
    connection.getReadyState = () => 0;
    const service = new TranscriptionService({
      deepgramClient: { listen: { live: () => connection } },
    });
    const logs = [];
    const transcripts = [];
    const utterances = [];
    const errors = [];
    const warnings = [];
    const confidence = [];
    service.on("transcription", (text) => transcripts.push(text));
    service.on("utterance", (text) => utterances.push(text));
    service.on("error", (error) => errors.push(error));
    service.on("warning", (warning) => warnings.push(warning));
    service.on("confidence", (sample) => confidence.push(sample));
    const originalLog = console.log;
    const originalWarn = console.warn;
    const originalError = console.error;
    console.log = (...args) => logs.push(args);
    console.warn = (...args) => logs.push(args);
    console.error = (...args) => logs.push(args);

    try {
      const sensitive = "Caller +15551234567 said account_key=highly-sensitive-value";
      connection.emit(LiveTranscriptionEvents.Transcript, {
        type: "Results",
        is_final: false,
        channel: { alternatives: [{ transcript: sensitive, confidence: 0.8 }] },
      });
      connection.emit(LiveTranscriptionEvents.Transcript, {
        type: "Results",
        is_final: true,
        speech_final: false,
        channel: { alternatives: [{ transcript: sensitive, confidence: 0.8 }] },
      });
      connection.emit(LiveTranscriptionEvents.Transcript, { type: "UtteranceEnd" });
      connection.emit(LiveTranscriptionEvents.Transcript, {
        type: "Results",
        is_final: true,
        speech_final: true,
        channel: { alternatives: [{ transcript: "second turn", confidence: 0.4 }] },
      });
      connection.emit(LiveTranscriptionEvents.Transcript, {
        type: "Results",
        is_final: true,
        speech_final: true,
        channel: { alternatives: [{ transcript: "third turn" }] },
      });
      connection.emit(LiveTranscriptionEvents.Error, {
        code: "provider_failure",
        message: `provider included ${sensitive}`,
      });
      connection.emit(LiveTranscriptionEvents.Warning, {
        code: "warning",
        message: sensitive,
      });
      connection.emit(LiveTranscriptionEvents.Metadata, {
        request_id: "private-request-id",
        transcript: sensitive,
      });
    } finally {
      console.log = originalLog;
      console.warn = originalWarn;
      console.error = originalError;
    }

    assert.deepEqual(utterances, ["Caller +15551234567 said account_key=highly-sensitive-value"]);
    assert.deepEqual(transcripts, [
      " Caller +15551234567 said account_key=highly-sensitive-value",
      " second turn",
      " third turn",
    ]);
    assert.equal(errors.length, 1);
    assert.equal(warnings.length, 1);
    assert.deepEqual(confidence, [
      { value: 0.8, segments: 1 },
      { value: 0.4, segments: 1 },
      { value: null, segments: 0 },
    ]);
    assert.doesNotMatch(JSON.stringify(logs), /15551234567|highly-sensitive-value|private-request-id|provider included/);
  });
});
