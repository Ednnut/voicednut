const assert = require("node:assert/strict");
const request = require("supertest");
const botTestEnvironment = {};
for (const name of ["ADMIN_TELEGRAM_ID", "ADMIN_TELEGRAM_USERNAME", "API_URL", "BOT_TOKEN", "API_SECRET"]) {
  botTestEnvironment[name] = process.env[name];
}
process.env.ADMIN_TELEGRAM_ID = process.env.ADMIN_TELEGRAM_ID || "test-admin-id";
process.env.ADMIN_TELEGRAM_USERNAME = process.env.ADMIN_TELEGRAM_USERNAME || "test-admin";
process.env.API_URL = process.env.API_URL || "http://127.0.0.1:1337";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456:test-token";
process.env.API_SECRET = process.env.API_SECRET || "test-api-secret";
const { buildOutboundCallPayload } = require("../../../bot/utils/callPayload");
const {
  buildPersonalizedFirstMessage,
  sanitizeRecipientName,
} = require("../../../bot/utils/callGreeting");
const {
  getCallFailureMessage,
  getCallCancellationMessage,
} = require("../../../bot/utils/callError");
const httpClient = require("../../../bot/utils/httpClient");
const {
  CALL_ATTEMPT_GUARD_PERSIST_FAILED,
  buildOutboundCallHeaders,
  submitCallAfterAttemptGuard,
} = require("../../../bot/utils/callAttemptGuard");
for (const [name, value] of Object.entries(botTestEnvironment)) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
const { __testables } = require("../../routes/calls");
const { app } = require("../../app");

describe("Speko bot to API outbound contract", () => {
  it("echoes the bot-generated support reference from x-request-id", async () => {
    const requestId = "d2eac6b2-2e9d-44c6-984e-d80c936fd236";
    const response = await request(app).get("/health").set("x-request-id", requestId);
    assert.equal(response.headers["x-request-id"], requestId);
  });

  it("persists the user-scoped attempt guard before submitting the API request", async () => {
    const events = [];
    const requestId = "d2eac6b2-2e9d-44c6-984e-d80c936fd236";
    const result = await submitCallAfterAttemptGuard({
      attempt: { telegram_id: "123", idempotency_key: "key-1", request_id: requestId, provider: "speko" },
      persistAttempt: async (attempt) => {
        events.push(["persist", attempt.telegram_id, attempt.idempotency_key, attempt.request_id]);
      },
      submit: async (attempt) => {
        events.push(["submit", buildOutboundCallHeaders(attempt.request_id)]);
        return { status: 202 };
      },
    });

    assert.deepEqual(events, [
      ["persist", "123", "key-1", requestId],
      ["submit", { "Content-Type": "application/json", "x-request-id": requestId }],
    ]);
    assert.deepEqual(result, { status: 202 });
  });

  it("does not forward malformed support references as API request IDs", () => {
    assert.deepEqual(buildOutboundCallHeaders("bad reference?token=secret"), {
      "Content-Type": "application/json",
    });
  });

  it("fails closed without submitting when attempt-guard persistence fails", async () => {
    let submitted = false;
    await assert.rejects(
      submitCallAfterAttemptGuard({
        attempt: { telegram_id: "123", idempotency_key: "key-1", provider: "speko" },
        persistAttempt: async () => { throw new Error("database unavailable"); },
        submit: async () => { submitted = true; },
      }),
      (error) => {
        assert.equal(error.code, CALL_ATTEMPT_GUARD_PERSIST_FAILED);
        assert.equal(error.submissionStarted, false);
        assert.match(error.userMessage, /No call was submitted/);
        return true;
      },
    );
    assert.equal(submitted, false);
  });

  it("warns when setup cancellation cannot confirm or stop a submitted call", () => {
    assert.equal(getCallCancellationMessage({ submissionStarted: false }), null);

    const uncertain = getCallCancellationMessage({
      submissionStarted: true,
      pendingAttemptPersisted: true,
    });
    assert.match(uncertain, /may still have accepted/);
    assert.match(uncertain, /Do not retry or create another call/);
    assert.match(uncertain, /administrator reconcile/);

    const persistenceFailed = getCallCancellationMessage({
      submissionStarted: true,
      pendingAttemptPersisted: false,
    });
    assert.match(persistenceFailed, /could not durably save/);

    const confirmed = getCallCancellationMessage({
      submissionStarted: true,
      callConfirmed: true,
      callReference: "speko-call-123",
    });
    assert.match(confirmed, /API confirmed that the call was accepted/);
    assert.match(confirmed, /speko-call-123/);
    assert.match(confirmed, /did not cancel the provider-side call/);
  });

  it("guides idempotency conflicts to call-history review before a new request", () => {
    const message = getCallFailureMessage(409, { code: "idempotency_conflict" });
    assert.match(message, /different call request/);
    assert.match(message, /Check call history before creating a new call/);

    assert.match(
      httpClient.getUserMessage({ response: { status: 409, data: { code: "idempotency_conflict" } } }),
      /Check call history before creating a new call/,
    );
    assert.match(
      httpClient.getUserMessage({ response: { status: 409, data: { code: "idempotency_in_progress" } } }),
      /still processing.*Wait and check call history/,
    );
    assert.match(
      getCallFailureMessage(409, { code: "idempotency_failed", uncertain: false }),
      /recorded failure.*No new call was submitted.*use a new key only for an explicit new attempt/,
    );
    assert.match(
      httpClient.getUserMessage({ response: { status: 409, data: { code: "idempotency_failed" } } }),
      /recorded failure.*No new call was submitted.*use a new key only for an explicit new attempt/,
    );
  });

  it("preserves recipient, personalized greeting, agent, voice, provider, and idempotency fields", async () => {
    const recipient = sanitizeRecipientName("  Zoë  O’Neil  ");
    const payload = buildOutboundCallPayload({
      number: "+12015550123",
      userChatId: "telegram-chat-1",
      customerName: recipient,
      provider: "speko",
      idempotencyKey: "contract-idem-123",
      payloadUpdates: {
        prompt: "Offer a concise account update.",
        first_message: buildPersonalizedFirstMessage("Hello!", recipient),
        speko_agent_id: "agent_contract",
        speko_agent_version: 3,
        voice_model: "voice_contract",
      },
    });
    let acceptedPayload;
    const handler = __testables.createOutboundCallHandler({
      sendApiError(res, status, code, message) {
        res.status(status).json({ error: code, message });
      },
      resolveHost: () => "api.example.test",
      config: { server: { hostname: "api.example.test" } },
      placeOutboundCall: async (apiPayload, _host, requestId) => {
        assert.equal(requestId, "contract-request");
        acceptedPayload = apiPayload;
        return {
          callId: "speko-call-contract",
          callStatus: "initiated",
          provider: "speko",
          requestId,
          functionSystem: { context: {}, functions: [] },
        };
      },
      buildErrorDetails: (error) => ({ code: error.code }),
      getCurrentProvider: () => "speko",
    });
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };

    await handler({ body: payload, headers: {}, requestId: "contract-request" }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.call_sid, "speko-call-contract");
    assert.equal(res.body.request_id, "contract-request");
    assert.equal(acceptedPayload.customer_name, "Zoë O’Neil");
    assert.equal(acceptedPayload.first_message, "Hello Zoë O’Neil!");
    assert.equal(acceptedPayload.speko_agent_id, "agent_contract");
    assert.equal(acceptedPayload.speko_agent_version, 3);
    assert.equal(acceptedPayload.voice_model, "voice_contract");
    assert.equal(acceptedPayload.preferred_provider, "speko");
    assert.equal(acceptedPayload.idempotency_key, "contract-idem-123");
  });
});
