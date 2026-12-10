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

module.exports = {
  recordFirstAssistantAudioMetric,
  recordTranscriptPersistenceFailure,
};
