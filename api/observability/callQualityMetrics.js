"use strict";

function recordFirstAssistantAudioMetric(database, options = {}) {
  const callSid = String(options.callSid || "").trim();
  const elapsedMs = Number(options.elapsedMs);
  if (!callSid || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
    return Promise.resolve(null);
  }

  const thresholdMs = Number(options.thresholdMs);
  const metricData = {
    provider: String(options.provider || "unknown").slice(0, 32),
    direction: options.direction === "inbound" ? "inbound" : "outbound",
    runtime: String(options.runtime || "unknown").slice(0, 32),
    threshold_ms: Number.isFinite(thresholdMs) && thresholdMs > 0 ? thresholdMs : null,
  };
  let write;
  if (typeof database?.addCallMetricOnce === "function") {
    write = () => database.addCallMetricOnce(
        callSid,
        "first_assistant_audio_ms",
        Math.floor(elapsedMs),
        metricData,
      );
  } else if (typeof database?.addCallMetric === "function") {
    write = () => database.addCallMetric(
        callSid,
        "first_assistant_audio_ms",
        Math.floor(elapsedMs),
        metricData,
      );
  } else {
    return Promise.resolve(null);
  }

  return Promise.resolve().then(write).then(async (result) => {
    if (result?.inserted === false) return result;
    if (
      Number.isFinite(thresholdMs) &&
      thresholdMs > 0 &&
      elapsedMs > thresholdMs &&
      typeof database?.logServiceHealth === "function"
    ) {
      await database.logServiceHealth("call_slo", "degraded", {
        call_sid: callSid,
        metric: "first_assistant_audio_ms",
        value: Math.floor(elapsedMs),
        threshold_ms: thresholdMs,
      });
    }
    return result;
  });
}

function recordMissingFirstAssistantAudioMetric(database, options = {}) {
  const callSid = String(options.callSid || "").trim();
  if (!callSid) return Promise.resolve(null);
  const metricData = {
    provider: String(options.provider || "unknown").slice(0, 32),
    direction: options.direction === "inbound" ? "inbound" : "outbound",
  };
  const write = typeof database?.addCallMetricOnce === "function"
    ? () => database.addCallMetricOnce(callSid, "first_assistant_audio_missing", 1, metricData)
    : typeof database?.addCallMetric === "function"
      ? () => database.addCallMetric(callSid, "first_assistant_audio_missing", 1, metricData)
      : null;
  return write ? Promise.resolve().then(write).catch(() => null) : Promise.resolve(null);
}

function normalizeInteractionIndex(value) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
    return null;
  }
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric >= 0 && numeric <= 100000
    ? numeric
    : null;
}

function recordVoiceResponseLatencyMetric(database, options = {}) {
  const callSid = String(options.callSid || "").trim();
  const elapsedMs = Number(options.elapsedMs);
  const interactionIndex = normalizeInteractionIndex(options.interactionIndex);
  if (!callSid || !Number.isFinite(elapsedMs) || elapsedMs < 0 || interactionIndex === null) {
    return Promise.resolve(null);
  }
  if (typeof database?.addCallMetric !== "function") return Promise.resolve(null);
  const metricData = {
    provider: String(options.provider || "unknown").slice(0, 32),
    direction: options.direction === "inbound" ? "inbound" : "outbound",
    runtime: String(options.runtime || "unknown").slice(0, 32),
    interaction_index: interactionIndex,
  };
  return Promise.resolve()
    .then(() => database.addCallMetric(callSid, "voice_response_latency_ms", Math.floor(elapsedMs), metricData))
    .catch(() => null);
}

function recordMissingVoiceResponseAudioMetric(database, options = {}) {
  const callSid = String(options.callSid || "").trim();
  const interactionIndex = normalizeInteractionIndex(options.interactionIndex);
  if (!callSid || interactionIndex === null || typeof database?.addCallMetric !== "function") {
    return Promise.resolve(null);
  }
  const metricData = {
    provider: String(options.provider || "unknown").slice(0, 32),
    direction: options.direction === "inbound" ? "inbound" : "outbound",
    runtime: String(options.runtime || "unknown").slice(0, 32),
    interaction_index: interactionIndex,
  };
  return Promise.resolve()
    .then(() => database.addCallMetric(callSid, "voice_response_audio_missing", 1, metricData))
    .catch(() => null);
}

function recordTranscriptPersistenceFailure(database, options = {}) {
  const callSid = String(options.callSid || "").trim();
  if (!callSid || typeof database?.addCallMetric !== "function") {
    return Promise.resolve(null);
  }
  const knownSpeakers = new Set(["user", "ai", "assistant", "agent"]);
  const speakerValue = String(options.speaker || "").trim().toLowerCase();
  const speaker = knownSpeakers.has(speakerValue) ? speakerValue : "unknown";
  return Promise.resolve()
    .then(() => database.addCallMetric(callSid, "transcript_persistence_failure", 1, {
      failure_scope: "transcript_write",
      speaker,
    }))
    .catch(() => null);
}

function recordTtsGenerationMetric(database, options = {}) {
  const callSid = String(options.callSid || "").trim();
  if (!callSid || typeof database?.addCallMetric !== "function") return Promise.resolve(null);
  const supportedProviders = new Set(["twilio", "plivo", "vonage", "speko"]);
  const rawProvider = String(options.provider || "unknown").trim().toLowerCase();
  const provider = supportedProviders.has(rawProvider) ? rawProvider : "unknown";
  const runtime = ["legacy", "voice_agent"].includes(options.runtime) ? options.runtime : "unknown";
  return Promise.resolve()
    .then(() => database.addCallMetric(callSid, "voice_tts_generation", 1, {
      provider,
      direction: options.direction === "inbound" ? "inbound" : "outbound",
      runtime,
      success: options.success === true,
    }))
    .catch(() => null);
}

function recordAsrConfidenceMetric(database, options = {}) {
  const callSid = String(options.callSid || "").trim();
  const confidence = options.confidence;
  if (!callSid || !Number.isFinite(confidence) || confidence < 0 || confidence > 1 ||
      typeof database?.addCallMetric !== "function") return Promise.resolve(null);
  const supportedProviders = new Set(["twilio", "plivo", "vonage", "speko"]);
  const rawProvider = String(options.provider || "unknown").trim().toLowerCase();
  const provider = supportedProviders.has(rawProvider) ? rawProvider : "unknown";
  const sttProvider = String(options.sttProvider || "unknown").trim().toLowerCase();
  return Promise.resolve().then(() => database.addCallMetric(
    callSid,
    "asr_confidence",
    Math.round(confidence * 1000) / 1000,
    {
      provider,
      stt_provider: /^[a-z0-9_-]{1,32}$/.test(sttProvider) ? sttProvider : "unknown",
      direction: options.direction === "inbound" ? "inbound" : "outbound",
    },
  )).catch(() => null);
}

function recordMissingAsrConfidenceMetric(database, options = {}) {
  const callSid = String(options.callSid || "").trim();
  if (!callSid || typeof database?.addCallMetric !== "function") return Promise.resolve(null);
  const supportedProviders = new Set(["twilio", "plivo", "vonage", "speko"]);
  const rawProvider = String(options.provider || "unknown").trim().toLowerCase();
  const provider = supportedProviders.has(rawProvider) ? rawProvider : "unknown";
  const sttProvider = String(options.sttProvider || "unknown").trim().toLowerCase();
  return Promise.resolve().then(() => database.addCallMetric(
    callSid,
    "asr_confidence_missing",
    1,
    {
      provider,
      stt_provider: /^[a-z0-9_-]{1,32}$/.test(sttProvider) ? sttProvider : "unknown",
      direction: options.direction === "inbound" ? "inbound" : "outbound",
    },
  )).catch(() => null);
}

function recordToolExecutionLatencyMetric(database, options = {}) {
  const callSid = String(options.callSid || "").trim();
  const elapsedMs = Number(options.elapsedMs);
  if (!callSid || !Number.isFinite(elapsedMs) || elapsedMs < 0 ||
      typeof database?.addCallMetric !== "function") return Promise.resolve(null);
  const supportedProviders = new Set(["twilio", "plivo", "vonage", "speko"]);
  const rawProvider = String(options.provider || "unknown").trim().toLowerCase();
  const provider = supportedProviders.has(rawProvider) ? rawProvider : "unknown";
  const tool = /^[a-z][a-z0-9_.-]{0,63}$/i.test(String(options.tool || ""))
    ? String(options.tool)
    : "unknown";
  const outcome = options.outcome === "failure" ? "failure" : "success";
  return Promise.resolve().then(() => database.addCallMetric(
    callSid,
    "tool_execution_latency_ms",
    Math.min(300000, Math.floor(elapsedMs)),
    { provider, tool, outcome },
  )).catch(() => null);
}

module.exports = {
  recordFirstAssistantAudioMetric,
  recordMissingFirstAssistantAudioMetric,
  recordVoiceResponseLatencyMetric,
  recordMissingVoiceResponseAudioMetric,
  recordTranscriptPersistenceFailure,
  recordTtsGenerationMetric,
  recordAsrConfidenceMetric,
  recordMissingAsrConfidenceMetric,
  recordToolExecutionLatencyMetric,
};
