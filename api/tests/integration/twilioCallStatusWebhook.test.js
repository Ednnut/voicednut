const assert = require("node:assert/strict");
const { __testables } = require("../../app");
const { createCallStatusWebhookHandler, normalizeTwilioCallStatusPayload } = require("../../routes/webhookRoutes");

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

  it("authenticates before enqueueing a bounded normalized event and acknowledges only durable inserts", async () => {
    const order = [];
    const handler = createCallStatusWebhookHandler({
      requireValidTwilioSignature: () => { order.push('authenticated'); return true; },
      enqueueTwilioCallStatusInbox: async (event) => {
        order.push('persisted');
        assert.equal(event.provider, undefined);
        assert.equal(event.call_id, 'CA_status_queue_01');
        assert.equal(event.event_type, undefined);
        assert.deepEqual(event.payload, {
          AccountSid: 'AC_account_01',
          CallSid: 'CA_status_queue_01',
          CallStatus: 'ringing',
          SequenceNumber: '4',
          From: '+12015550123',
          To: '+12015550199',
        });
      },
    });
    const result = response();
    await handler({ body: {
      AccountSid: 'AC_account_01',
      CallSid: 'CA_status_queue_01',
      CallStatus: 'ringing',
      SequenceNumber: '4',
      From: '+12015550123',
      To: '+12015550199',
      UnrecognizedField: 'must not be persisted',
    } }, result);
    assert.deepEqual(order, ['authenticated', 'persisted']);
    assert.equal(result.statusCode, 200);
    assert.equal(result.body, 'OK');
  });

  it("does not enqueue after signature rejection, payload validation failure, or inbox failure", async () => {
    let enqueues = 0;
    const rejectedSignature = createCallStatusWebhookHandler({
      requireValidTwilioSignature: () => false,
      enqueueTwilioCallStatusInbox: async () => { enqueues += 1; },
    });
    const signatureResponse = response();
    await rejectedSignature({ body: { CallSid: 'CA_denied', CallStatus: 'ringing' } }, signatureResponse);
    assert.equal(enqueues, 0);

    const handler = createCallStatusWebhookHandler({
      requireValidTwilioSignature: () => true,
      enqueueTwilioCallStatusInbox: async () => {
        enqueues += 1;
        const error = new Error('private database detail');
        error.code = 'SQLITE_BUSY';
        throw error;
      },
    });
    const invalidResponse = response();
    await handler({ body: { CallSid: 'CA_missing_status' } }, invalidResponse);
    assert.equal(invalidResponse.statusCode, 400);
    assert.equal(enqueues, 0);

    const storageResponse = response();
    await handler({ body: { CallSid: 'CA_storage_error', CallStatus: 'completed' } }, storageResponse);
    assert.equal(storageResponse.statusCode, 503);
    assert.equal(storageResponse.body, 'Service unavailable');
    assert.equal(enqueues, 1);
  });

  it("creates an event identity from only validated status fields", () => {
    const normalized = normalizeTwilioCallStatusPayload({
      CallSid: 'CA_fingerprint_01',
      CallStatus: 'completed',
      Timestamp: '2026-12-27T10:00:00Z',
      AccountSid: 'AC_account_01',
      Prompt: 'untrusted arbitrary webhook content',
    });
    assert.equal(normalized.call_id, 'CA_fingerprint_01');
    assert.equal(normalized.account_scope, 'AC_account_01');
    assert.match(normalized.event_id, /^[a-f0-9]{64}$/);
    assert.equal(normalized.payload.Prompt, undefined);
    assert.deepEqual(normalizeTwilioCallStatusPayload({ CallSid: {}, CallStatus: 'ringing' }), {
      error: 'invalid_twilio_call_status_payload',
    });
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
