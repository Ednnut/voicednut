const assert = require("node:assert/strict");
const { __testables } = require("../services/callRoutes");
const { buildOutboundCallPayload } = require("../../bot/utils/callPayload");
const {
  buildPersonalizedFirstMessage,
  sanitizeRecipientName,
} = require("../../bot/utils/callGreeting");

describe("Speko bot to API outbound contract", () => {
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
      placeOutboundCall: async (apiPayload) => {
        acceptedPayload = apiPayload;
        return {
          callId: "speko-call-contract",
          callStatus: "initiated",
          provider: "speko",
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
    assert.equal(acceptedPayload.customer_name, "Zoë O’Neil");
    assert.equal(acceptedPayload.first_message, "Hello Zoë O’Neil!");
    assert.equal(acceptedPayload.speko_agent_id, "agent_contract");
    assert.equal(acceptedPayload.speko_agent_version, 3);
    assert.equal(acceptedPayload.voice_model, "voice_contract");
    assert.equal(acceptedPayload.preferred_provider, "speko");
    assert.equal(acceptedPayload.idempotency_key, "contract-idem-123");
  });
});
