"use strict";

const COMMON_CALL_METHODS = Object.freeze([
  "isConfigured",
  "createOutboundCall",
  "hangupCall",
  "startRecording",
]);

const CAPABILITY_MATRIX = Object.freeze({
  speko: Object.freeze({
    outbound: true,
    hangup: true,
    recording: true,
    dtmf: true,
    transfer: true,
    whisper: true,
    transcript: true,
  }),
  twilio: Object.freeze({
    outbound: true,
    hangup: true,
    recording: true,
    dtmf: true,
    transfer: true,
    whisper: false,
    transcript: false,
  }),
  plivo: Object.freeze({
    outbound: true,
    hangup: true,
    recording: true,
    dtmf: true,
    transfer: false,
    whisper: false,
    transcript: false,
  }),
  vonage: Object.freeze({
    outbound: true,
    hangup: true,
    recording: true,
    dtmf: true,
    transfer: false,
    whisper: false,
    transcript: false,
  }),
});

function assertVoiceAdapterContract(adapter, provider) {
  if (!adapter || typeof adapter !== "object") {
    throw new TypeError(`Voice adapter for ${provider} is required`);
  }
  for (const method of COMMON_CALL_METHODS) {
    if (typeof adapter[method] !== "function") {
      throw new TypeError(`Voice adapter ${provider} is missing ${method}()`);
    }
  }
  return adapter;
}

function createVoiceAdapterRegistry(adapters = {}) {
  const registered = new Map();
  for (const [provider, adapter] of Object.entries(adapters)) {
    registered.set(provider, assertVoiceAdapterContract(adapter, provider));
  }

  return {
    get(provider) {
      return registered.get(String(provider || "").trim().toLowerCase()) || null;
    },
    require(provider) {
      const normalized = String(provider || "").trim().toLowerCase();
      const adapter = this.get(normalized);
      if (!adapter) throw new Error(`No voice adapter registered for ${normalized || "unknown provider"}`);
      return adapter;
    },
    has(provider) {
      return registered.has(String(provider || "").trim().toLowerCase());
    },
    supports(provider, capability) {
      const capabilities = CAPABILITY_MATRIX[String(provider || "").trim().toLowerCase()];
      return capabilities?.[String(capability || "").trim()] === true;
    },
    list() {
      return Object.freeze(Array.from(registered.keys()).sort());
    },
    matrix() {
      return CAPABILITY_MATRIX;
    },
    async route(provider, operation, ...args) {
      const normalizedProvider = String(provider || "").trim().toLowerCase();
      const adapter = this.require(normalizedProvider);
      if (typeof adapter[operation] !== "function") {
        const error = new Error(`Provider ${normalizedProvider} does not implement ${operation}`);
        error.code = "provider_operation_unsupported";
        throw error;
      }
      if (operation === "createOutboundCall" && !this.supports(normalizedProvider, "outbound")) {
        const error = new Error(`Provider ${normalizedProvider} does not support outbound calls`);
        error.code = "provider_capability_unsupported";
        throw error;
      }
      if (operation === "hangupCall" && !this.supports(normalizedProvider, "hangup")) {
        const error = new Error(`Provider ${normalizedProvider} does not support hangup`);
        error.code = "provider_capability_unsupported";
        throw error;
      }
      if (operation === "startRecording" && !this.supports(normalizedProvider, "recording")) {
        const error = new Error(`Provider ${normalizedProvider} does not support recording`);
        error.code = "provider_capability_unsupported";
        throw error;
      }
      return adapter[operation](...args);
    },
  };
}

module.exports = {
  COMMON_CALL_METHODS,
  CAPABILITY_MATRIX,
  assertVoiceAdapterContract,
  createVoiceAdapterRegistry,
};
