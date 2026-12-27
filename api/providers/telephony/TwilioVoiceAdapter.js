"use strict";

const { runWithTimeout } = require("../../utils/asyncControl");

const DEFAULT_REQUEST_TIMEOUT_MS = 15000;

function classifyTwilioError(error, operation) {
  const status = Number(error?.status || error?.statusCode || error?.httpStatus || 0);
  const code = String(error?.code || "").toLowerCase();
  let category = "provider_error";
  let normalizedCode = "twilio_provider_error";
  let retrySafe = false;
  let uncertain = false;

  if (code === "twilio_provider_timeout" || code.includes("timeout") || code === "etimedout") {
    category = "provider_timeout";
    normalizedCode = "provider_timeout";
    uncertain = operation !== "fetch_account";
  } else if (status === 401 || status === 403) {
    category = "authentication_failure";
    normalizedCode = "authentication_failure";
  } else if (status === 404) {
    category = "resource_not_found";
    normalizedCode = "resource_not_found";
  } else if (status === 429) {
    category = "rate_limit";
    normalizedCode = "rate_limit";
    retrySafe = true;
  } else if (status >= 400 && status < 500) {
    category = "definite_rejection";
    normalizedCode = "definite_rejection";
  } else if (status >= 500) {
    category = "provider_service_failure";
    normalizedCode = "provider_service_failure";
    uncertain = operation !== "fetch_account";
  } else if (/^(econn|enet|ehost|eai_again|epipe|socket)/.test(code)) {
    category = "network_failure";
    normalizedCode = "network_failure";
    uncertain = operation !== "fetch_account";
  }

  return { category, normalizedCode, retrySafe, uncertain };
}

function normalizeTwilioError(error, operation) {
  const source = error && typeof error === "object" ? error : new Error(String(error));
  const classification = classifyTwilioError(source, operation);
  try {
    Object.assign(source, {
      provider: "twilio",
      operation,
      providerErrorCategory: classification.category,
      normalizedCode: classification.normalizedCode,
      retrySafe: classification.retrySafe,
      uncertain: classification.uncertain,
    });
    return source;
  } catch {
    const wrapped = new Error(source.message || "Twilio provider operation failed", { cause: source });
    Object.assign(wrapped, classification, {
      provider: "twilio",
      operation,
      providerErrorCategory: classification.category,
      normalizedCode: classification.normalizedCode,
      originalCode: source.code,
    });
    return wrapped;
  }
}

function normalizeTimeout(value) {
  const timeout = Number(value);
  return Number.isFinite(timeout) && timeout >= 100 && timeout <= 120000
    ? Math.floor(timeout)
    : DEFAULT_REQUEST_TIMEOUT_MS;
}

class TwilioVoiceAdapter {
  constructor(config = {}, options = {}) {
    this.logger = options.logger || console;
    this.accountSid = String(config.accountSid || "").trim();
    this.timeoutMs = normalizeTimeout(config.requestTimeoutMs ?? config.voice?.requestTimeoutMs);
    this.client = options.client || config.client || null;
    if (!this.client && (!config.accountSid || !config.authToken)) {
      throw new Error("TwilioVoiceAdapter requires accountSid and authToken");
    }
    if (!this.client) {
      const twilio = options.twilioFactory || require("twilio");
      this.client = twilio(config.accountSid, config.authToken);
    }
  }

  isConfigured() {
    return typeof this.client?.calls === "function" ||
      typeof this.client?.calls?.create === "function";
  }

  async fetchAccount(timeoutMs = this.timeoutMs) {
    if (!this.accountSid) throw new Error("TwilioVoiceAdapter.fetchAccount requires accountSid");
    const fetchAccount = this.client?.api?.v2010?.accounts;
    if (typeof fetchAccount !== "function") {
      throw new Error("TwilioVoiceAdapter account lookup is unavailable");
    }
    try {
      return await runWithTimeout(
        Promise.resolve().then(() => fetchAccount.call(this.client.api.v2010, this.accountSid).fetch()),
        {
          timeoutMs: normalizeTimeout(timeoutMs),
          label: "twilio_account_probe",
          timeoutCode: "twilio_provider_timeout",
          logger: this.logger,
          meta: { provider: "twilio", operation: "fetch_account" },
          warnAfterMs: Math.min(5000, Math.max(1000, Math.floor(normalizeTimeout(timeoutMs) / 2))),
        },
      );
    } catch (error) {
      throw normalizeTwilioError(error, "fetch_account");
    }
  }

  async hangupCall(callSid) {
    const sid = String(callSid || "").trim();
    if (!sid) throw new Error("TwilioVoiceAdapter.hangupCall requires callSid");
    if (!this.isConfigured()) throw new Error("TwilioVoiceAdapter client is unavailable");
    try {
      return await runWithTimeout(
        Promise.resolve().then(() => this.client.calls(sid).update({ status: "completed" })),
        {
          timeoutMs: this.timeoutMs,
          label: "twilio_hangup_call",
          timeoutCode: "twilio_provider_timeout",
          logger: this.logger,
          meta: { provider: "twilio", operation: "hangup_call" },
          warnAfterMs: Math.min(5000, Math.max(1000, Math.floor(this.timeoutMs / 2))),
        },
      );
    } catch (error) {
      throw normalizeTwilioError(error, "hangup_call");
    }
  }

  async createOutboundCall(payload, timeoutMs = this.timeoutMs) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("TwilioVoiceAdapter.createOutboundCall requires a call payload");
    }
    if (typeof this.client?.calls?.create !== "function") {
      throw new Error("TwilioVoiceAdapter call creation is unavailable");
    }
    try {
      return await runWithTimeout(
        Promise.resolve().then(() => this.client.calls.create(payload)),
        {
          timeoutMs: normalizeTimeout(timeoutMs),
          label: "twilio_outbound_call",
          timeoutCode: "twilio_provider_timeout",
          logger: this.logger,
          meta: { provider: "twilio", operation: "create_outbound_call" },
          warnAfterMs: Math.min(5000, Math.max(1000, Math.floor(normalizeTimeout(timeoutMs) / 2))),
        },
      );
    } catch (error) {
      throw normalizeTwilioError(error, "create_outbound_call");
    }
  }

  async updateCallTwiML(callSid, twiml, timeoutMs = this.timeoutMs) {
    const sid = String(callSid || "").trim();
    const body = String(twiml || "");
    if (!sid) throw new Error("TwilioVoiceAdapter.updateCallTwiML requires callSid");
    if (!body.trim()) throw new Error("TwilioVoiceAdapter.updateCallTwiML requires TwiML");
    if (typeof this.client?.calls !== "function") {
      throw new Error("TwilioVoiceAdapter call update is unavailable");
    }
    try {
      return await runWithTimeout(
        Promise.resolve().then(() => this.client.calls(sid).update({ twiml: body })),
        {
          timeoutMs: normalizeTimeout(timeoutMs),
          label: "twilio_update_call_twiml",
          timeoutCode: "twilio_provider_timeout",
          logger: this.logger,
          meta: { provider: "twilio", operation: "update_call_twiml" },
          warnAfterMs: Math.min(5000, Math.max(1000, Math.floor(normalizeTimeout(timeoutMs) / 2))),
        },
      );
    } catch (error) {
      throw normalizeTwilioError(error, "update_call_twiml");
    }
  }

  async updateCallUrl(callSid, url, method = "POST", timeoutMs = this.timeoutMs) {
    const sid = String(callSid || "").trim();
    const target = String(url || "").trim();
    if (!sid) throw new Error("TwilioVoiceAdapter.updateCallUrl requires callSid");
    if (!target) throw new Error("TwilioVoiceAdapter.updateCallUrl requires url");
    if (typeof this.client?.calls !== "function") {
      throw new Error("TwilioVoiceAdapter call update is unavailable");
    }
    return runWithTimeout(
      Promise.resolve().then(() => this.client.calls(sid).update({ url: target, method: method === "GET" ? "GET" : "POST" })),
      {
        timeoutMs: normalizeTimeout(timeoutMs),
        label: "twilio_update_call_url",
        timeoutCode: "twilio_provider_timeout",
        logger: this.logger,
        meta: { provider: "twilio", operation: "update_call_url" },
        warnAfterMs: Math.min(5000, Math.max(1000, Math.floor(normalizeTimeout(timeoutMs) / 2))),
      },
    ).catch((error) => {
      throw normalizeTwilioError(error, "update_call_url");
    });
  }

  async startRecording(callSid, options = {}, timeoutMs = this.timeoutMs) {
    const sid = String(callSid || "").trim();
    if (!sid) throw new Error("TwilioVoiceAdapter.startRecording requires callSid");
    const recordingChannels = options.recordingChannels || "dual";
    if (!["mono", "dual"].includes(recordingChannels)) {
      throw new Error("TwilioVoiceAdapter.startRecording requires mono or dual recordingChannels");
    }
    if (typeof this.client?.calls !== "function") {
      throw new Error("TwilioVoiceAdapter recording creation is unavailable");
    }
    try {
      return await runWithTimeout(
        Promise.resolve().then(() => this.client.calls(sid).recordings.create({ recordingChannels })),
        {
          timeoutMs: normalizeTimeout(timeoutMs),
          label: "twilio_start_recording",
          timeoutCode: "twilio_provider_timeout",
          logger: this.logger,
          meta: { provider: "twilio", operation: "start_recording" },
          warnAfterMs: Math.min(5000, Math.max(1000, Math.floor(normalizeTimeout(timeoutMs) / 2))),
        },
      );
    } catch (error) {
      throw normalizeTwilioError(error, "start_recording");
    }
  }
}

module.exports = { TwilioVoiceAdapter };
