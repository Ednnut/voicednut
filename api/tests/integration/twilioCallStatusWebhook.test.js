const assert = require("node:assert/strict");
const { __testables } = require("../../app");
const { createCallStatusWebhookHandler } = require("../../routes/webhookRoutes");

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    send(body) { this.body = body; return this; },
  };
}

describe("Twilio call status webhook acknowledgement", () => {
  it("acknowledges only successful processing and returns a retryable error on failure", async () => {
    const successful = createCallStatusWebhookHandler({
      requireValidTwilioSignature: () => true,
      processCallStatusWebhookPayload: async () => ({ ok: true }),
    });
    const failedResult = createCallStatusWebhookHandler({
      requireValidTwilioSignature: () => true,
      processCallStatusWebhookPayload: async () => ({ ok: false, error: "call_not_found" }),
    });
    const failedWrite = createCallStatusWebhookHandler({
      requireValidTwilioSignature: () => true,
      processCallStatusWebhookPayload: async () => {
        const error = new Error("private storage detail");
        error.code = "provider_event_idempotency_unavailable";
        throw error;
      },
      db: { async logServiceHealth() {} },
    });

    const successResponse = response();
    await successful({ body: { CallSid: "twilio_status_ok" } }, successResponse);
    assert.equal(successResponse.statusCode, 200);
    assert.equal(successResponse.body, "OK");

    const failureResponse = response();
    await failedResult({ body: { CallSid: "twilio_status_missing" } }, failureResponse);
    assert.equal(failureResponse.statusCode, 503);
    assert.equal(failureResponse.body, "Service unavailable");

    const storageResponse = response();
    await failedWrite({ body: { CallSid: "twilio_status_storage" } }, storageResponse);
    assert.equal(storageResponse.statusCode, 503);
    assert.equal(storageResponse.body, "Service unavailable");
  });

  it("retries persistent dedupe after a storage failure instead of consuming the in-memory key", async () => {
    const callSid = "twilio_status_dedupe_retry_test_01";
    const payload = {
      CallSid: callSid,
      CallStatus: "completed",
      SequenceNumber: "77",
      Timestamp: "2026-12-26T10:10:00Z",
    };
    let reservationAttempts = 0;
    __testables.purgeCallStatusDedupe(callSid);
    __testables.setDbForTests({
      async reserveProviderEventIdempotency() {
        reservationAttempts += 1;
        if (reservationAttempts === 1) {
          const error = new Error("private storage detail");
          error.code = "sqlite_busy";
          throw error;
        }
        return { reserved: true };
      },
    });

    try {
      await assert.rejects(
        __testables.shouldProcessCallStatusPayloadAsync(payload),
        (error) => error.code === "provider_event_idempotency_unavailable",
      );
      assert.equal(await __testables.shouldProcessCallStatusPayloadAsync(payload), true);
      assert.equal(reservationAttempts, 2);
    } finally {
      __testables.purgeCallStatusDedupe(callSid);
      __testables.setDbForTests(null);
    }
  });

  it("lets persistent atomic dedupe arbitrate concurrent copies of one status event", async () => {
    const callSid = "twilio_status_concurrent_dedupe_test_01";
    const payload = {
      CallSid: callSid,
      CallStatus: "ringing",
      SequenceNumber: "81",
      Timestamp: "2026-12-26T10:11:00Z",
    };
    let reserved = false;
    __testables.purgeCallStatusDedupe(callSid);
    __testables.setDbForTests({
      async reserveProviderEventIdempotency() {
        await Promise.resolve();
        if (reserved) return { reserved: false };
        reserved = true;
        return { reserved: true };
      },
    });

    try {
      const outcomes = await Promise.all([
        __testables.shouldProcessCallStatusPayloadAsync(payload),
        __testables.shouldProcessCallStatusPayloadAsync(payload),
      ]);
      assert.deepEqual(outcomes.sort(), [false, true]);
    } finally {
      __testables.purgeCallStatusDedupe(callSid);
      __testables.setDbForTests(null);
    }
  });
});
