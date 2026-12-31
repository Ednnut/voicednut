const assert = require("node:assert/strict");
const Ajv = require("ajv");
const sqlite3 = require("sqlite3").verbose();
const { registerCallRoutes, __testables } = require("../../routes/calls");
const { scopeOutboundCallIdempotencyKey } = require("../../utils/outboundCallIdempotency");
const callTimelineContract = require("../../contracts/call-timeline.openapi.json");
const botCalllogContract = require("../../contracts/bot-calllog.openapi.json");

const callTimelineValidator = new Ajv({ allErrors: true, schemaId: "auto" });
callTimelineValidator.addSchema(callTimelineContract, "call-timeline");
const botCalllogValidator = new Ajv({ allErrors: true, schemaId: "auto" });
botCalllogValidator.addSchema(botCalllogContract, "bot-calllog");

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    set(name, value) {
      this.headers[name.toLowerCase()] = value;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function createHandler() {
  let recordingRequests = 0;
  const handler = __testables.createGetSpekoRecordingHandler({
    isSafeId: (value) => /^[a-z0-9_-]{1,128}$/i.test(value),
    db: {
      getCall: async () => ({ call_sid: "call_123", user_chat_id: "owner-1" }),
      getLatestCallState: async () => ({
        provider: "speko",
        provider_metadata: { speko_session_id: "session_123" },
      }),
    },
    getSpekoRecording: async () => {
      recordingRequests += 1;
      return {
        url: "https://recording.example/signed",
        expiresAt: "2026-11-21T12:05:00.000Z",
      };
    },
  });
  return { handler, get recordingRequests() { return recordingRequests; } };
}

describe("Speko recording authorization", () => {
  it("requires an owner identity for calls attached to a chat", async () => {
    const fixture = createHandler();
    const res = response();
    await fixture.handler({ params: { callSid: "call_123" }, headers: {} }, res);
    assert.equal(res.statusCode, 403);
    assert.deepEqual(res.body, { error: "not_authorized" });
    assert.equal(fixture.recordingRequests, 0);
  });

  it("rejects a different owner before requesting a signed recording URL", async () => {
    const fixture = createHandler();
    const res = response();
    await fixture.handler(
      {
        params: { callSid: "call_123" },
        headers: { "x-telegram-chat-id": "owner-2" },
      },
      res,
    );
    assert.equal(res.statusCode, 403);
    assert.equal(fixture.recordingRequests, 0);
  });

  it("returns a no-store link only to the matching owner", async () => {
    const fixture = createHandler();
    const res = response();
    await fixture.handler(
      {
        params: { callSid: "call_123" },
        headers: { "x-telegram-chat-id": "owner-1" },
      },
      res,
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(res.body, {
      recording_url: "https://recording.example/signed",
      expires_in: "short-lived",
    });
    assert.equal(fixture.recordingRequests, 1);
  });
});

describe("outbound call attempt lookup", () => {
  it("returns safe attempt and call status for a valid idempotency key", async () => {
    const handler = __testables.createGetOutboundIdempotencyHandler({
      db: {
        async getOutboundCallIdempotency(key) {
          assert.equal(key, "attempt-key-123");
          return { provider: "speko", status: "completed", call_sid: "call_123", updated_at: "2026-11-23T00:00:00Z" };
        },
        async getCall(callSid) {
          assert.equal(callSid, "call_123");
          return { status: "in-progress" };
        },
      },
    });
    const res = response();
    await handler({ params: { idempotencyKey: "attempt-key-123" } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      idempotency_key: "attempt-key-123",
      provider: "speko",
      attempt_status: "completed",
      call_sid: "call_123",
      call_status: "in-progress",
      updated_at: "2026-11-23T00:00:00Z",
    });
  });

  it("rejects malformed keys without querying storage", async () => {
    const handler = __testables.createGetOutboundIdempotencyHandler({
      db: { async getOutboundCallIdempotency() { throw new Error("should not query"); } },
    });
    const res = response();
    await handler({ params: { idempotencyKey: "bad key" } }, res);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: "invalid_idempotency_key" });
  });

  it("scopes call-attempt lookups to the requesting Telegram operator", async () => {
    const expectedStorageKey = scopeOutboundCallIdempotencyKey(
      "attempt-key-123",
      "operator:owner-1",
    );
    const lookedUp = [];
    const handler = __testables.createGetOutboundIdempotencyHandler({
      db: {
        async getOutboundCallIdempotency(key) {
          lookedUp.push(key);
          return key === expectedStorageKey
            ? { provider: "twilio", status: "completed", call_sid: "call_scoped_1" }
            : null;
        },
        async getCall() { return { user_chat_id: "owner-1", status: "queued" }; },
      },
    });
    const res = response();
    await handler({
      params: { idempotencyKey: "attempt-key-123" },
      query: { telegram_chat_id: "owner-1" },
    }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(lookedUp, [expectedStorageKey]);
    assert.equal(res.body.call_sid, "call_scoped_1");
  });
});

describe("outbound idempotency terminal failure response", () => {
  it("maps a validated outbound request and accepted call result without changing provider identity", async () => {
    let submitted;
    const handler = __testables.createOutboundCallHandler({
      sendApiError(res, status, code, message, requestId, extra = {}) {
        res.status(status).json({ error: code, message, request_id: requestId, ...extra });
      },
      resolveHost: (req) => req.headers.host,
      config: { server: { hostname: "fallback.example.test" } },
      placeOutboundCall: async (payload, host, requestId) => {
        submitted = { payload, host, requestId };
        return {
          callId: "speko_call_accepted_1",
          callStatus: "initiated",
          provider: "speko",
          idempotentReplay: false,
          requestId,
          warnings: [],
          functionSystem: {
            context: { flow: "general" },
            functions: [{ function: { name: "safe_lookup" } }],
          },
        };
      },
      buildErrorDetails: () => ({}),
      getCurrentProvider: () => "twilio",
    });
    const res = response();

    await handler({
      body: {
        number: "+12015550123",
        prompt: "Answer the caller's question.",
        first_message: "Hello there.",
        customer_name: "Test Caller",
        variables: { customer: "Ari" },
        idempotency_key: "body-attempt-key-123",
        preferred_provider: "speko",
      },
      headers: { host: "api.example.test", "idempotency-key": "body-attempt-key-123" },
      requestId: "request-call-123",
    }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(submitted, {
      payload: {
        number: "+12015550123",
        prompt: "Answer the caller's question.",
        first_message: "Hello there.",
        idempotency_key: "body-attempt-key-123",
        user_chat_id: undefined,
        customer_name: "Test Caller",
        business_id: undefined,
        script: undefined,
        script_id: undefined,
        script_version: undefined,
        call_profile: undefined,
        attached_profile: undefined,
        auto_attach_profile: undefined,
        profile_lock_mode: undefined,
        conversation_profile: undefined,
        conversation_profile_lock: undefined,
        profile_confidence_gate: undefined,
        purpose: undefined,
        preferred_provider: "speko",
        emotion: undefined,
        urgency: undefined,
        technical_level: undefined,
        voice_model: undefined,
        collection_profile: undefined,
        collection_expected_length: undefined,
        collection_timeout_s: undefined,
        collection_max_retries: undefined,
        collection_mask_for_gpt: undefined,
        collection_speak_confirmation: undefined,
        payment_enabled: undefined,
        payment_connector: undefined,
        payment_amount: undefined,
        payment_currency: undefined,
        payment_description: undefined,
        payment_start_message: undefined,
        payment_success_message: undefined,
        payment_failure_message: undefined,
        payment_retry_message: undefined,
        payment_policy: undefined,
        speko_options: undefined,
        speko_agent_id: undefined,
        speko_agent_version: undefined,
        variables: { customer: "Ari" },
      },
      host: "api.example.test",
      requestId: "request-call-123",
    });
    assert.deepEqual(res.body, {
      success: true,
      call_sid: "speko_call_accepted_1",
      to: "+12015550123",
      status: "initiated",
      deduped: false,
      warnings: [],
      provider: "speko",
      request_id: "request-call-123",
      business_context: { flow: "general" },
      generated_functions: 1,
      function_types: ["safe_lookup"],
      enhanced_webhooks: true,
    });
  });

  it("rejects invalid outbound inputs before invoking the call provider", async () => {
    let submissions = 0;
    const handler = __testables.createOutboundCallHandler({
      sendApiError(res, status, code, message, requestId) {
        res.status(status).json({ error: code, message, request_id: requestId });
      },
      resolveHost: () => "api.example.test",
      config: { server: { hostname: "api.example.test" } },
      placeOutboundCall: async () => { submissions += 1; },
      buildErrorDetails: () => ({}),
    });

    const invalidPhone = response();
    await handler({
      body: { number: "2015550123", prompt: "Prompt", first_message: "Hello" },
      headers: {},
      requestId: "request-invalid-phone",
    }, invalidPhone);
    assert.equal(invalidPhone.statusCode, 400);
    assert.equal(invalidPhone.body.error, "invalid_phone_number");

    const missingInstructions = response();
    await handler({ body: { number: "+12015550123" }, headers: {} }, missingInstructions);
    assert.equal(missingInstructions.statusCode, 400);
    assert.equal(missingInstructions.body.error, "validation_error");
    assert.equal(submissions, 0);
  });

  it("rejects conflicting body and header idempotency keys before provider submission", async () => {
    let submissions = 0;
    const handler = __testables.createOutboundCallHandler({
      sendApiError(res, status, code, message, requestId) {
        res.status(status).json({ error: code, message, request_id: requestId });
      },
      resolveHost: () => "api.example.test",
      config: { server: { hostname: "api.example.test" } },
      placeOutboundCall: async () => { submissions += 1; },
      buildErrorDetails: () => ({}),
    });
    const res = response();

    await handler({
      body: {
        number: "+12015550123",
        prompt: "Answer the caller's question.",
        first_message: "Hello there.",
        idempotency_key: "body-attempt-key-123",
      },
      headers: { "idempotency-key": "header-attempt-key-456" },
    }, res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, "idempotency_key_mismatch");
    assert.equal(submissions, 0);
  });

  it("rejects malformed outbound field types before provider submission", async () => {
    let submissions = 0;
    const handler = __testables.createOutboundCallHandler({
      sendApiError(res, status, code, message, requestId) {
        res.status(status).json({ error: code, message, request_id: requestId });
      },
      resolveHost: () => "api.example.test",
      config: { server: { hostname: "api.example.test" } },
      placeOutboundCall: async () => { submissions += 1; },
      buildErrorDetails: () => ({}),
    });
    const res = response();

    await handler({
      body: {
        number: "+12015550123",
        prompt: { text: "not a string" },
        first_message: "Hello there.",
      },
      headers: {},
    }, res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, "validation_error");
    assert.equal(submissions, 0);
  });

  it("returns an accepted call response when optional function metadata is absent", async () => {
    const handler = __testables.createOutboundCallHandler({
      sendApiError(res, status, code, message, requestId, extra = {}) {
        res.status(status).json({ error: code, message, request_id: requestId, ...extra });
      },
      resolveHost: () => "api.example.test",
      config: { server: { hostname: "api.example.test" } },
      placeOutboundCall: async () => ({
        callId: "call_without_function_metadata",
        callStatus: "initiated",
        provider: "twilio",
      }),
      buildErrorDetails: () => ({}),
    });
    const res = response();

    await handler({
      body: {
        number: "+12015550123",
        prompt: "Answer the caller's question.",
        first_message: "Hello there.",
      },
      headers: {},
      requestId: "request-without-function-metadata",
    }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      success: true,
      call_sid: "call_without_function_metadata",
      to: "+12015550123",
      status: "initiated",
      deduped: false,
      warnings: [],
      provider: "twilio",
      request_id: "request-without-function-metadata",
      business_context: null,
      generated_functions: 0,
      function_types: [],
      enhanced_webhooks: true,
    });
  });

  it("marks a provider result without a call identifier as uncertain", async () => {
    const handler = __testables.createOutboundCallHandler({
      sendApiError(res, status, code, message, requestId, extra = {}) {
        res.status(status).json({ error: code, message, request_id: requestId, ...extra });
      },
      resolveHost: () => "api.example.test",
      config: { server: { hostname: "api.example.test" } },
      placeOutboundCall: async () => ({ provider: "twilio", callStatus: "queued" }),
      buildErrorDetails: () => ({}),
    });
    const res = response();

    await handler({
      body: {
        number: "+12015550123",
        prompt: "Answer the caller's question.",
        first_message: "Hello there.",
      },
      headers: {},
      requestId: "request-without-call-id",
    }, res);

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, "outbound_call_outcome_unknown");
    assert.equal(res.body.uncertain, true);
  });

  it("returns an explicit safe 409 for a previously failed attempt", async () => {
    const handler = __testables.createOutboundCallHandler({
      sendApiError(res, status, code, message, requestId, extra = {}) {
        res.status(status).json({ error: code, message, request_id: requestId, ...extra });
      },
      resolveHost: () => "api.example.test",
      config: { server: { hostname: "api.example.test" } },
      placeOutboundCall: async () => {
        const error = new Error("recorded failure");
        error.code = "idempotency_failed";
        error.status = 409;
        error.uncertain = false;
        throw error;
      },
      buildErrorDetails: (error) => ({ code: error.code }),
      getCurrentProvider: () => "speko",
    });
    const res = response();

    await handler({
      body: {
        number: "+12015550123",
        prompt: "Help with the account.",
        first_message: "Hello.",
        idempotency_key: "already-failed-attempt",
        preferred_provider: "speko",
      },
      headers: {},
      requestId: "safe-request-ref",
    }, res);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error, "idempotency_failed");
    assert.equal(res.body.uncertain, false);
    assert.equal(res.body.request_id, "safe-request-ref");
    assert.match(res.body.message, /No new call was submitted.*use a new key only for an explicit new attempt/);
  });
});

describe("call details Speko report metadata", () => {
  it("returns bounded transcript pages, stable counts, and a deduplicated status timeline", async () => {
    let transcriptOptions;
    const handler = __testables.createGetCallDetailsHandler({
      isSafeId: () => true,
      normalizeCallRecordForApi: (call) => ({ ...call }),
      buildDigitSummary: () => ({ summary: "", count: 0 }),
      db: {
        db: { all: (_sql, _params, callback) => callback(null, []) },
        getCall: async () => ({
          call_sid: "call_details_paged",
          provider: "speko",
          user_chat_id: "owner-1",
          digit_summary: "none",
          digit_count: 0,
        }),
        getLatestCallState: async (_callSid, state) => state === "call_created"
          ? { provider: "speko" }
          : null,
        getCallDigits: async () => [],
        getCallTranscripts: async (_callSid, options) => {
          transcriptOptions = options;
          return [
            { speaker: "user", message: "page 1" },
            { speaker: "ai", message: "page 2" },
          ];
        },
        getCallTranscriptCount: async () => 5,
        getCallStates: async () => [
          { state: "call_status", data: { provider: "speko", status: "in-progress" }, timestamp: "2026-12-01T10:00:00Z", sequence_number: 2 },
          { state: "call_status", data: { provider: "speko", status: "in-progress" }, timestamp: "2026-12-01T10:00:00Z", sequence_number: 1 },
          { state: "call_created", data: { provider: "speko", status: "initiated" }, timestamp: "2026-12-01T09:59:00Z", sequence_number: 0 },
        ],
      },
    });
    const res = response();
    await handler({
      params: { callSid: "call_details_paged" },
      query: { transcript_limit: "1", transcript_offset: "1" },
      headers: { "x-telegram-chat-id": "owner-1" },
    }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(transcriptOptions, { limit: 2, offset: 1 });
    assert.equal(res.body.transcripts.length, 1);
    assert.equal(res.body.transcript_count, 5);
    assert.deepEqual(res.body.transcript_pagination, {
      limit: 1,
      offset: 1,
      has_more: true,
      next_offset: 2,
    });
    assert.equal(res.body.status_timeline.length, 2);
    assert.equal(res.body.status_timeline[0].status, "in-progress");
  });

  it("requires the assigned owner identity before returning call details", async () => {
    const handler = __testables.createGetCallDetailsHandler({
      isSafeId: () => true,
      db: { getCall: async () => ({ call_sid: "call_123", user_chat_id: "owner-1" }) },
    });
    const res = response();
    await handler({ params: { callSid: "call_123" }, headers: {} }, res);
    assert.equal(res.statusCode, 403);

    const mismatched = response();
    await handler({
      params: { callSid: "call_123" },
      headers: { "x-telegram-chat-id": "owner-2" },
    }, mismatched);
    assert.equal(mismatched.statusCode, 403);
  });

  it("returns a sanitized report and transcript without exposing a recording URL", async () => {
    const handler = __testables.createGetCallDetailsHandler({
      isSafeId: (value) => /^[a-z0-9_-]{1,128}$/i.test(value),
      normalizeCallRecordForApi: (call) => ({ ...call, call_summary: "Call summary" }),
      buildDigitSummary: () => ({ summary: "", count: 0 }),
      db: {
        db: { all: (_sql, _params, callback) => callback(null, []) },
        getCall: async () => ({ call_sid: "call_123", provider: "speko" }),
        getLatestCallState: async (_callSid, state) => state === "speko_call_report"
          ? {
              provider: "speko", outcome: "Booked ID 12345678", contact: "connected",
              summary: "Customer confirmed", duration_seconds: -92,
              recording_status: "ready", recording_url_available: true,
              recording_url_expires_at: { unexpected: "sensitive" },
              recording_url: "https://signed.example/private",
            }
          : null,
        getCallDigits: async () => [],
        getCallTranscripts: async () => [{ speaker: "ai", message: "Hello there" }],
      },
    });
    const res = response();
    await handler({ params: { callSid: "call_123" }, headers: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.speko_report.recording_available, true);
    assert.equal(res.body.speko_report.duration_seconds, null);
    assert.equal(res.body.speko_report.outcome.includes("12345678"), false);
    assert.equal(res.body.transcripts[0].message, "Hello there");
    assert.equal(JSON.stringify(res.body).includes("signed.example"), false);
    assert.equal(JSON.stringify(res.body).includes("unexpected"), false);
  });

  it("returns bounded separate recording and analysis lifecycle states without raw URLs or payloads", async () => {
    const recordingUrl = "https://signed.example/private?token=secret";
    const handler = __testables.createGetCallDetailsHandler({
      isSafeId: () => true,
      normalizeCallRecordForApi: (call) => ({ ...call }),
      buildDigitSummary: () => ({ summary: "", count: 0 }),
      db: {
        db: { all: (_sql, _params, callback) => callback(null, []) },
        getCall: async () => ({ call_sid: "call_features_1", provider: "speko" }),
        getLatestCallState: async (_callSid, state) => {
          if (state === "call_created") return { provider: "speko" };
          if (state === "speko_call_recording") return {
            provider: "speko", status: "processing", duration_ms: null,
            recording_url_available: true, recording_url: recordingUrl,
          };
          if (state === "speko_call_analysis") return {
            provider: "speko", analysis_status: "completed",
            summary: "Called account 12345678 and confirmed delivery.",
            outcome: "complete", structured_data: { private: "must not escape" },
            custom_data: { recording_url: recordingUrl },
          };
          return null;
        },
        getCallDigits: async () => [],
        getCallTranscripts: async () => [],
      },
    });
    const res = response();

    await handler({ params: { callSid: "call_features_1" }, headers: {} }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.speko_features.recording, {
      status: "processing", available: true, duration_ms: null,
    });
    assert.equal(res.body.speko_features.analysis.status, "completed");
    assert.equal(res.body.speko_features.analysis.outcome, "complete");
    assert.equal(res.body.speko_features.analysis.summary.includes("12345678"), false);
    assert.deepEqual(res.body.speko_features.transcription, {
      status: "not_observed",
      transcript_entries: 0,
    });
    assert.equal(res.body.speko_features.amd.status, "unknown");
    assert.equal(res.body.speko_features.ivr_dtmf.status, "unknown");
    assert.deepEqual(res.body.speko_features.keypad_input, {
      status: "not_observed",
      observed_events: 0,
    });
    assert.doesNotMatch(JSON.stringify(res.body), /signed\.example|token=secret|must not escape|structured_data|custom_data/);
  });

  it("preserves absent transcript and keypad counts as unknown instead of zero", async () => {
    const handler = __testables.createGetCallDetailsHandler({
      isSafeId: () => true,
      normalizeCallRecordForApi: (call) => ({ ...call }),
      buildDigitSummary: () => ({ summary: "", count: 0 }),
      db: {
        db: { all: (_sql, _params, callback) => callback(null, []) },
        getCall: async () => ({
          call_sid: "call_feature_counts_unknown",
          provider: "speko",
          digit_summary: "stored",
          digit_count: null,
        }),
        getLatestCallState: async (_callSid, state) => state === "call_created"
          ? { provider: "speko" }
          : null,
        getCallDigits: async () => { throw new Error("should not be called"); },
        getCallTranscripts: async () => null,
      },
    });
    const res = response();
    await handler({ params: { callSid: "call_feature_counts_unknown" }, headers: {} }, res);

    assert.equal(res.body.speko_features.transcription.status, "unknown");
    assert.equal(res.body.speko_features.transcription.transcript_entries, null);
    assert.equal(res.body.speko_features.keypad_input.status, "unknown");
    assert.equal(res.body.speko_features.keypad_input.observed_events, null);
  });

  it("keeps timeout and unsupported feature outcomes distinct from success", async () => {
    const handler = __testables.createGetCallDetailsHandler({
      isSafeId: () => true,
      normalizeCallRecordForApi: (call) => ({ ...call }),
      buildDigitSummary: () => ({ summary: "", count: 0 }),
      db: {
        db: { all: (_sql, _params, callback) => callback(null, []) },
        getCall: async () => ({
          call_sid: "call_feature_terminal_states",
          provider: "speko",
          digit_summary: "none",
          digit_count: 0,
        }),
        getLatestCallState: async (_callSid, state) => {
          if (state === "call_created") return { provider: "speko" };
          if (state === "speko_call_recording") {
            return { provider: "speko", status: "timed_out" };
          }
          if (state === "speko_call_analysis") {
            return { provider: "speko", analysis_status: "unsupported" };
          }
          return null;
        },
        getCallDigits: async () => { throw new Error("should not be called"); },
        getCallTranscripts: async () => [],
      },
    });
    const res = response();
    await handler({ params: { callSid: "call_feature_terminal_states" }, headers: {} }, res);

    assert.equal(res.body.speko_features.recording.status, "timed_out");
    assert.equal(res.body.speko_features.analysis.status, "unsupported");
  });

  it("returns bounded stored QA findings and aggregate metrics only", async () => {
    const handler = __testables.createGetCallDetailsHandler({
      isSafeId: () => true,
      normalizeCallRecordForApi: (call) => ({ ...call }),
      buildDigitSummary: () => ({ summary: "", count: 0 }),
      db: {
        db: { all: (_sql, _params, callback) => callback(null, []) },
        getCall: async () => ({ call_sid: "call_qa_1", user_chat_id: "owner-1" }),
        getLatestCallState: async () => null,
        getCallDigits: async () => [],
        getCallTranscripts: async () => [],
        getCallQualityReport: async () => ({
          status: "scored",
          score: 74,
          passed: false,
          shadow_mode: true,
          profile: "support",
          model_version: "post_call_qa_v1",
          evaluated_at: "2026-11-22T10:00:00.000Z",
          findings: ["missed_empathy_on_frustration", "unsafe\ninjection", "x".repeat(90)],
          recommendations: ["acknowledge_customer_emotion_before_guidance"],
          metrics: {
            total_turns: 6,
            duration_seconds: 45,
            component_scores: { compliance: 100, empathy: 52, private: "data" },
            transcript_excerpt: "Sensitive transcript evidence",
          },
          raw_transcript: "must not be returned",
        }),
      },
    });
    const res = response();
    await handler({
      params: { callSid: "call_qa_1" },
      headers: { "x-telegram-chat-id": "owner-1" },
    }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.qa, {
      status: "scored",
      score: 74,
      passed: false,
      shadow_mode: true,
      profile: "support",
      model_version: "post_call_qa_v1",
      evaluated_at: "2026-11-22T10:00:00.000Z",
      findings: ["missed_empathy_on_frustration"],
      recommendations: ["acknowledge_customer_emotion_before_guidance"],
      metrics: {
        total_turns: 6,
        duration_seconds: 45,
        component_scores: { compliance: 100, empathy: 52 },
      },
    });
    assert.doesNotMatch(JSON.stringify(res.body.qa), /Sensitive transcript|raw_transcript|private/);
  });

  it("does not read QA for an unauthorized call owner", async () => {
    let reportReads = 0;
    const handler = __testables.createGetCallDetailsHandler({
      isSafeId: () => true,
      db: {
        getCall: async () => ({ call_sid: "call_qa_2", user_chat_id: "owner-1" }),
        getCallQualityReport: async () => {
          reportReads += 1;
          return { findings: ["should_not_be_read"] };
        },
      },
    });
    const res = response();
    await handler({
      params: { callSid: "call_qa_2" },
      headers: { "x-telegram-chat-id": "owner-2" },
    }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(reportReads, 0);
  });

  it("preserves null scores for insufficient-transcript reports", async () => {
    const handler = __testables.createGetCallDetailsHandler({
      isSafeId: () => true,
      normalizeCallRecordForApi: (call) => ({ ...call }),
      buildDigitSummary: () => ({ summary: "", count: 0 }),
      db: {
        db: { all: (_sql, _params, callback) => callback(null, []) },
        getCall: async () => ({ call_sid: "call_qa_short" }),
        getLatestCallState: async () => null,
        getCallDigits: async () => [],
        getCallTranscripts: async () => [],
        getCallQualityReport: async () => ({
          status: "insufficient_transcript",
          score: null,
          passed: false,
          findings: ["insufficient_turns"],
          recommendations: [],
          metrics: { threshold_score: null, component_scores: { empathy: null } },
        }),
      },
    });
    const res = response();
    await handler({ params: { callSid: "call_qa_short" }, headers: {} }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.qa.score, null);
    assert.deepEqual(res.body.qa.metrics, {});
  });
});

describe("canonical call timeline", () => {
  it("fails registration when outbound authorization is not injected", () => {
    const app = {
      get() {},
      post() {},
      patch() {},
    };
    assert.throws(
      () => registerCallRoutes(app, {}),
      /requires requireOutboundAuthorization middleware/,
    );
  });

  it("places outbound authorization first on every registered call route", () => {
    const routes = new Map();
    const authorization = (_req, _res, next) => next();
    const app = new Proxy({}, {
      get(_target, method) {
        return (path, ...handlers) => routes.set(`${method.toUpperCase()} ${path}`, handlers);
      },
    });
    registerCallRoutes(app, {
      requireOutboundAuthorization: authorization,
      requireAdminScope: () => (_req, _res, next) => next(),
    });

    assert.ok(routes.has("POST /outbound-call"));
    for (const [route, handlers] of routes) {
      if (route.startsWith("GET /admin/")) continue;
      assert.equal(handlers[0], authorization, `${route} must require outbound authorization`);
    }
    let outboundHandlerReached = false;
    const outbound = routes.get("POST /outbound-call");
    const denied = response();
    const denyUnauthenticated = (_req, res) => res.status(403).json({ error: "admin_token_required" });
    denyUnauthenticated({}, denied, () => { outboundHandlerReached = true; });
    assert.equal(denied.statusCode, 403);
    assert.equal(outboundHandlerReached, false);
  });

  it("mounts the timeline endpoint behind outbound authorization", async () => {
    const routes = new Map();
    const authorizedPaths = [];
    const app = {
      get: (path, ...handlers) => routes.set(`GET ${path}`, handlers),
      post: (path, ...handlers) => routes.set(`POST ${path}`, handlers),
      patch: (path, ...handlers) => routes.set(`PATCH ${path}`, handlers),
    };
    registerCallRoutes(app, {
      isSafeId: () => true,
      requireOutboundAuthorization: (_req, _res, next) => {
        authorizedPaths.push("timeline");
        return next();
      },
      db: {
        getCall: async () => ({ call_sid: "timeline_call", user_chat_id: null }),
        getCallStates: async () => [{
          state: "call_created",
          data: { provider: "speko", status: "initiated" },
          timestamp: "2026-12-01T09:59:00Z",
          sequence_number: 1,
        }],
      },
    });
    const handlers = routes.get("GET /api/calls/:callSid/timeline");
    assert.equal(handlers.length, 2);
    const res = response();
    let downstream;
    handlers[0]({ params: { callSid: "timeline_call" }, query: {}, headers: {} }, res, () => {
      downstream = handlers[1]({ params: { callSid: "timeline_call" }, query: {}, headers: {} }, res);
    });
    await downstream;
    assert.deepEqual(authorizedPaths, ["timeline"]);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.events[0].event_type, "call_created");
  });

  it("returns a bounded, paginated projection without raw event payloads", async () => {
    let stateOptions;
    const handler = __testables.createGetCallTimelineHandler({
      isSafeId: () => true,
      db: {
        getCall: async () => ({ call_sid: "timeline_call", user_chat_id: "owner-1" }),
        getCallStates: async (_callSid, options) => {
          stateOptions = options;
          return [
            {
              state: "call_status",
              data: {
                provider: "speko",
                status: "in-progress",
                correlation_id: "req:timeline-2",
                phone_number: "+12025550100",
                dtmf_digits: "1234",
                transcript: "private content",
              },
              timestamp: "2026-12-01T10:00:00Z",
              sequence_number: 2,
            },
            {
              state: "call_created",
              data: { provider: "speko", status: "initiated" },
              timestamp: "2026-12-01T09:59:00Z",
              sequence_number: 1,
            },
          ];
        },
      },
    });
    const res = response();
    await handler({
      params: { callSid: "timeline_call" },
      query: { limit: "1", offset: "1" },
      headers: { "x-telegram-chat-id": "owner-1" },
    }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(stateOptions, { limit: 2, offset: 1 });
    assert.deepEqual(res.body.pagination, {
      limit: 1,
      offset: 1,
      has_more: true,
      next_offset: 2,
      truncated: false,
      order: "sequence_desc",
    });
    assert.deepEqual(res.body.events, [{
      event_id: "timeline_call:2",
      sequence_number: 2,
      event_type: "call_status",
      status: "in-progress",
      provider: "speko",
      timestamp: "2026-12-01T10:00:00.000Z",
      correlation_id: "req:timeline-2",
    }]);
    assert.doesNotMatch(JSON.stringify(res.body), /phone_number|transcript|dtmf_digits|private content|12025550100|1234/);
  });

  it("projects transcript state markers as speaker-only timeline events", async () => {
    const handler = __testables.createGetCallTimelineHandler({
      isSafeId: () => true,
      db: {
        getCall: async () => ({ call_sid: "timeline_call", user_chat_id: null }),
        getCallStates: async () => [{
          id: 12,
          state: "ai_responded",
          data: { message: "private transcript", otp_detected: true, collected_codes: "1234" },
          timestamp: "2026-12-01T10:00:00Z",
          sequence_number: 12,
        }],
      },
    });
    const res = response();
    await handler({ params: { callSid: "timeline_call" }, query: {}, headers: {} }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.events[0], {
      event_id: "timeline_call:12",
      sequence_number: 12,
      event_type: "transcript",
      speaker: "ai",
      status: null,
      provider: null,
      timestamp: "2026-12-01T10:00:00.000Z",
      correlation_id: null,
    });
    assert.equal(
      callTimelineValidator.getSchema("call-timeline#/components/schemas/TimelineResponse")(res.body),
      true,
    );
    assert.doesNotMatch(JSON.stringify(res.body), /private transcript|otp_detected|collected_codes|1234/);
  });

  it("includes duration only for sanitized usage timeline markers", async () => {
    const handler = __testables.createGetCallTimelineHandler({
      isSafeId: () => true,
      db: {
        getCall: async () => ({ call_sid: "timeline_call", user_chat_id: null }),
        getCallStates: async () => [{
          id: 13,
          state: "usage_updated",
          data: { status: "completed", duration_seconds: 37, amount: 999, card_number: "4111111111111111" },
          timestamp: "2026-12-01T10:01:00Z",
          sequence_number: 13,
        }],
      },
    });
    const res = response();
    await handler({ params: { callSid: "timeline_call" }, query: {}, headers: {} }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.events[0], {
      event_id: "timeline_call:13",
      sequence_number: 13,
      event_type: "usage_updated",
      status: "completed",
      provider: null,
      duration_seconds: 37,
      timestamp: "2026-12-01T10:01:00.000Z",
      correlation_id: null,
    });
    assert.doesNotMatch(JSON.stringify(res.body), /amount|card_number|4111111111111111/);
  });

  it("projects bounded DTMF digit counts without exposing entered digits", async () => {
    const handler = __testables.createGetCallTimelineHandler({
      isSafeId: () => true,
      db: {
        getCall: async () => ({ call_sid: "timeline_call", user_chat_id: null }),
        getCallStates: async () => [{
          id: 14,
          state: "dtmf_received",
          data: { digits_length: 4, digits: "7391", collected_codes: "7391", plan_step_index: 2 },
          timestamp: "2026-12-01T10:02:00Z",
          sequence_number: 14,
        }],
      },
    });
    const res = response();
    await handler({ params: { callSid: "timeline_call" }, query: {}, headers: {} }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.events[0].event_type, "dtmf_received");
    assert.equal(res.body.events[0].digit_count, 4);
    assert.doesNotMatch(JSON.stringify(res.body), /7391|digits_length|collected_codes|plan_step_index/);
  });

  it("enforces call ownership and hides foreign calls", async () => {
    const handler = __testables.createGetCallTimelineHandler({
      isSafeId: () => true,
      db: {
        getCall: async () => ({ call_sid: "timeline_call", user_chat_id: "owner-1" }),
        getCallStates: async () => { throw new Error("must not read events"); },
      },
    });
    const res = response();
    await handler({ params: { callSid: "timeline_call" }, headers: { "x-telegram-chat-id": "other" } }, res);
    assert.equal(res.statusCode, 403);
    assert.deepEqual(res.body, { success: false, error: "call_not_authorized" });
  });

  it("allows the scoped admin timeline handler to read a call owned by Telegram user", async () => {
    let eventReads = 0;
    const handler = __testables.createGetCallTimelineHandler({
      isSafeId: () => true,
      allowAdminRead: true,
      db: {
        getCall: async () => ({ call_sid: "timeline_call", user_chat_id: "owner-1" }),
        getCallStates: async () => {
          eventReads += 1;
          return [{
            id: 42,
            state: "call_status",
            data: { status: "completed" },
            timestamp: "2026-12-01T10:00:00Z",
            sequence_number: 42,
          }];
        },
      },
    });
    const res = response();
    await handler({ params: { callSid: "timeline_call" }, headers: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(eventReads, 1);
    assert.equal(res.body.events[0].event_type, "call_status");
  });

  it("stops pagination at the maximum supported offset without returning a looping cursor", async () => {
    const handler = __testables.createGetCallTimelineHandler({
      isSafeId: () => true,
      db: {
        getCall: async () => ({ call_sid: "timeline_call", user_chat_id: null }),
        getCallStates: async () => Array.from({ length: 100 }, (_, index) => ({
          state: "call_status",
          data: {},
          timestamp: "2026-12-01T10:00:00Z",
          sequence_number: 1000 - index,
        })),
      },
    });
    const res = response();
    await handler({
      params: { callSid: "timeline_call" },
      query: { limit: "99", offset: "1000000" },
      headers: {},
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.pagination.has_more, false);
    assert.equal(res.body.pagination.next_offset, null);
    assert.equal(res.body.pagination.truncated, true);
  });

  it("does not read call data when the scoped admin route denies access", async () => {
    const routes = new Map();
    const fakeApp = new Proxy({}, {
      get(_target, method) {
        return (...args) => {
          if (method === "get") routes.set(args[0], args.slice(1));
        };
      },
    });
    let callReads = 0;
    registerCallRoutes(fakeApp, {
      isSafeId: () => true,
      requireOutboundAuthorization: (_req, _res, next) => next(),
      requireAdminScope: (scope) => {
        assert.equal(scope, "admin:calls:timeline:read");
        return (_req, res) => res.status(403).json({ success: false, error: "admin_scope_required" });
      },
      db: {
        getCall: async () => {
          callReads += 1;
          return { call_sid: "timeline_call", user_chat_id: "owner-1" };
        },
        getCallStates: async () => [],
      },
    });

    const handlers = routes.get("/admin/calls/:callSid/timeline");
    assert.equal(handlers.length, 2);
    const res = response();
    let continued = false;
    handlers[0]({ params: { callSid: "timeline_call" } }, res, () => {
      continued = true;
      void handlers[1]({ params: { callSid: "timeline_call" } }, res);
    });
    assert.equal(res.statusCode, 403);
    assert.equal(continued, false);
    assert.equal(callReads, 0);
  });

  it("registers the existing Bot timeline path with outbound authorization", () => {
    const routes = new Map();
    const fakeApp = new Proxy({}, {
      get(_target, method) {
        return (...args) => {
          if (method === "get") routes.set(args[0], args.slice(1));
        };
      },
    });
    const authorization = (_req, _res, next) => next();
    registerCallRoutes(fakeApp, {
      isSafeId: () => true,
      requireOutboundAuthorization: authorization,
      requireAdminScope: () => (_req, _res, next) => next(),
      db: { getCall: async () => null, getCallStates: async () => [] },
    });

    const handlers = routes.get("/api/calls/:callSid/timeline");
    assert.ok(handlers);
    assert.equal(handlers[0], authorization);
    assert.equal(typeof handlers[1], "function");
    const contractOperation = callTimelineContract.paths["/api/calls/{callSid}/timeline"].get;
    assert.equal(contractOperation.operationId, "getCallTimeline");
    assert.deepEqual(contractOperation.security, [{ adminToken: [] }]);
    assert.equal(contractOperation.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/TimelineResponse");
    for (const [path, operationId] of [
      ["/api/calls/{callSid}", "getCallLogDetails"],
      ["/api/calls", "listRecentCalls"],
      ["/api/calls/list", "listFilteredCalls"],
      ["/api/calls/search", "searchCalls"],
    ]) {
      const route = path.replace("{callSid}", ":callSid");
      const registeredHandlers = routes.get(route);
      const documented = botCalllogContract.paths[path].get;
      assert.ok(registeredHandlers, `${route} must remain registered`);
      assert.equal(registeredHandlers[0], authorization);
      assert.equal(documented.operationId, operationId);
      assert.deepEqual(documented.security, [{ adminToken: [] }]);
    }
  });

  it("accepts the current Bot call-log detail, list, and search response shapes", () => {
    const call = {
      call_sid: "call-1",
      status: "completed",
      created_at: "2026-12-27T03:00:00.000Z",
      phone_number: "+15550000000",
      provider: "speko",
      transcript_count: 1,
      matching_text: "bounded match",
    };
    const responses = [
      ["CallDetailResponse", {
        call,
        transcripts: [{ speaker: "ai", message: "bounded text", timestamp: "2026-12-27T03:00:00.000Z" }],
        transcript_count: 1,
        transcript_pagination: { limit: 200, offset: 0, has_more: false, next_offset: null },
        status_timeline: [],
        speko_report: null,
        speko_features: null,
        qa: null,
        enhanced_features: true,
      }],
      ["CallListResponse", {
        success: true,
        calls: [call],
        pagination: { total: 1, limit: 10, offset: 0, has_more: false },
      }],
      ["CallSearchResponse", {
        success: true,
        query: "call",
        results: [call],
        result_count: 1,
        enhanced_search: true,
      }],
    ];
    for (const [schemaName, payload] of responses) {
      assert.equal(
        botCalllogValidator.getSchema(`bot-calllog#/components/schemas/${schemaName}`)(payload),
        true,
        `${schemaName} should accept the Bot-consumed API response`,
      );
    }
  });
});

describe("Speko call reconciliation authorization", () => {
  function createReconcileFixture() {
    let reconcileCalls = 0;
    const handler = __testables.createReconcileSpekoCallHandler({
      isSafeId: (value) => /^[a-z0-9_-]{1,128}$/i.test(value),
      db: {
        getCall: async () => ({ call_sid: "call_123", user_chat_id: "owner-1" }),
      },
      reconcileSpekoCall: async (callSid) => {
        reconcileCalls += 1;
        return { call_sid: callSid, status: "completed" };
      },
    });
    return { handler, get reconcileCalls() { return reconcileCalls; } };
  }

  it("requires the call owner before invoking Speko reconciliation", async () => {
    const fixture = createReconcileFixture();
    const res = response();
    await fixture.handler({
      params: { callSid: "call_123" },
      headers: { "x-telegram-chat-id": "owner-2" },
    }, res);
    assert.equal(res.statusCode, 403);
    assert.deepEqual(res.body, { error: "call_owner_mismatch" });
    assert.equal(fixture.reconcileCalls, 0);
  });

  it("runs the bounded reconciliation only for an authorized owner", async () => {
    const fixture = createReconcileFixture();
    const res = response();
    await fixture.handler({
      params: { callSid: "call_123" },
      headers: { "x-telegram-chat-id": "owner-1" },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      success: true,
      call_sid: "call_123",
      status: "completed",
    });
    assert.equal(fixture.reconcileCalls, 1);
  });
});

describe("call log transcript search", () => {
  it("returns a bounded matching transcript excerpt with sensitive digits masked", async () => {
    let capturedSql = "";
    let capturedParams = [];
    const handler = __testables.createSearchCallsHandler({
      parseBoundedInteger: (_value, options) => options.defaultValue,
      normalizeCallRecordForApi: (call) => ({ ...call }),
      digitService: {
        maskOtpForExternal: (value) => String(value).replace(/\d{4,}/g, "[redacted]"),
      },
      db: {
        db: {
          all: (sql, params, callback) => {
            capturedSql = sql;
            capturedParams = params;
            callback(null, [{
              call_sid: "call_123",
              provider: "speko",
              status: "completed",
              created_at: "2026-11-22T10:00:00.000Z",
              transcript_count: 2,
              matching_transcript: "Customer account 1234567890 was updated after selected option.",
            }]);
          },
        },
      },
    });
    const res = response();
    await handler({ query: { q: "selected option" } }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.results[0].provider, "speko");
    assert.match(res.body.results[0].matching_text, /selected option/);
    assert.match(res.body.results[0].matching_text, /\[redacted\]/);
    assert.equal(res.body.results[0].matching_transcript, undefined);
    assert.match(capturedSql, /EXISTS \(/);
    assert.match(capturedSql, /ESCAPE '!'/);
    assert.doesNotMatch(capturedSql, /GROUP_CONCAT/);
    assert.equal(capturedParams.length, 7);
  });

  it("escapes LIKE wildcards and rejects invalid search lengths", async () => {
    let capturedParams = [];
    const handler = __testables.createSearchCallsHandler({
      parseBoundedInteger: (_value, options) => options.defaultValue,
      normalizeCallRecordForApi: (call) => call,
      db: {
        db: {
          all: (_sql, params, callback) => {
            capturedParams = params;
            callback(null, []);
          },
        },
      },
    });
    const short = response();
    await handler({ query: { q: "x" } }, short);
    assert.equal(short.statusCode, 400);

    const long = response();
    await handler({ query: { q: "x".repeat(121) } }, long);
    assert.equal(long.statusCode, 400);

    const valid = response();
    await handler({ query: { q: "50%_off!" } }, valid);
    assert.equal(valid.statusCode, 200);
    assert.deepEqual(capturedParams, [
      "%50!%!_off!!%",
      "%50!%!_off!!%",
      "%50!%!_off!!%",
      "%50!%!_off!!%",
      "%50!%!_off!!%",
      "%50!%!_off!!%",
      20,
    ]);
  });

  it("executes transcript searches against the existing SQLite tables", async () => {
    const database = new sqlite3.Database(":memory:");
    try {
      await new Promise((resolve, reject) => {
        database.exec(`
          CREATE TABLE calls (
            call_sid TEXT PRIMARY KEY,
            phone_number TEXT,
            call_summary TEXT,
            prompt TEXT,
            first_message TEXT,
            status TEXT,
            duration INTEGER,
            provider TEXT,
            created_at TEXT
          );
          CREATE TABLE transcripts (
            id INTEGER PRIMARY KEY,
            call_sid TEXT,
            speaker TEXT,
            message TEXT,
            timestamp TEXT
          );
          INSERT INTO calls VALUES (
            'speko_call_1', '+12025550100', '', '', '', 'completed', 60,
            'speko', '2026-11-22T10:00:00.000Z'
          );
          INSERT INTO transcripts VALUES (
            1, 'speko_call_1', 'user',
            'Customer asked about shipment update for account 1234567890.',
            '2026-11-22T10:01:00.000Z'
          );
        `, (error) => error ? reject(error) : resolve());
      });
      const handler = __testables.createSearchCallsHandler({
        parseBoundedInteger: (value, options) => {
          const parsed = Number(value);
          return Number.isInteger(parsed) ? Math.min(options.max, Math.max(options.min, parsed)) : options.defaultValue;
        },
        normalizeCallRecordForApi: (call) => ({ ...call }),
        db: { db: database },
      });
      const res = response();
      await handler({ query: { q: "shipment update" } }, res);

      assert.equal(res.statusCode, 200);
      assert.equal(res.body.results.length, 1);
      assert.equal(res.body.results[0].provider, "speko");
      assert.match(res.body.results[0].matching_text, /shipment update/);
      assert.doesNotMatch(res.body.results[0].matching_text, /1234567890/);
    } finally {
      await new Promise((resolve, reject) => database.close((error) => error ? reject(error) : resolve()));
    }
  });
});
