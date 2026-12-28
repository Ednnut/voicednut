const assert = require("node:assert/strict");
const { createActiveSmsConversationHandler } = require("../../routes/smsConversationRoutes");

function invoke(handler, phone) {
  const response = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  handler({ params: { phone } }, response);
  return response;
}

describe("active SMS conversation route handler", () => {
  it("returns only the conversation fields used by the Bot", () => {
    const handler = createActiveSmsConversationHandler({
      smsService: {
        getConversation(phone) {
          assert.equal(phone, "+15551234567");
          return {
            phone,
            messages: [{
              role: "user",
              content: "hello",
              timestamp: "2026-12-28T00:00:00.000Z",
              message_sid: "private-sid-not-needed-by-bot",
            }],
            context: "private system instructions are not part of the response",
            created_at: "2026-12-28T00:00:00.000Z",
            last_activity: "2026-12-28T00:01:00.000Z",
          };
        },
      },
    });

    const response = invoke(handler, "+15551234567");
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, {
      success: true,
      conversation: {
        phone: "+15551234567",
        messages: [{ role: "user", content: "hello", timestamp: "2026-12-28T00:00:00.000Z" }],
        created_at: "2026-12-28T00:00:00.000Z",
        last_activity: "2026-12-28T00:01:00.000Z",
      },
    });
  });

  it("returns an empty active result and rejects invalid phone numbers", () => {
    let lookups = 0;
    const handler = createActiveSmsConversationHandler({
      smsService: { getConversation() { lookups += 1; return null; } },
    });
    assert.deepEqual(invoke(handler, "+15551234567").body, { success: true, conversation: null });
    const invalid = invoke(handler, "not-a-phone");
    assert.equal(invalid.statusCode, 400);
    assert.equal(lookups, 1);
  });
});
