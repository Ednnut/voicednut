const assert = require("node:assert/strict");
const { __testables: appTestables } = require("../../app");
const PlivoVoiceAdapter = require("../../providers/telephony/PlivoVoiceAdapter");
const VonageVoiceAdapter = require("../../providers/telephony/VonageVoiceAdapter");
const {
  EnhancedSmsService,
  getSafeSmsErrorDetails,
  __testables: smsTestables,
} = require("../../integrations/sms/EnhancedSmsService");

function createLogger() {
  const entries = [];
  return {
    entries,
    info: (...args) => entries.push(args),
    warn: (...args) => entries.push(args),
    error: (...args) => entries.push(args),
  };
}

describe("telephony provider error logging", () => {
  it("does not log provider-controlled Deepgram TTS failure details", async () => {
    const marker = "provider body includes private destination +15551234567 and secret-value";
    const originalError = console.error;
    const logged = [];
    const fetchImpl = async () => ({
      ok: false,
      status: 502,
      statusText: marker,
      text: async () => marker,
    });
    console.error = (...args) => logged.push(args);
    try {
      const result = await appTestables.synthesizeTwilioTtsAudio("fixture speech", "fixture-model", fetchImpl);
      assert.equal(result, null);
    } finally {
      console.error = originalError;
    }

    assert.match(JSON.stringify(logged), /"status_code":502/);
    assert.doesNotMatch(JSON.stringify(logged), /provider body includes private destination|\+15551234567|secret-value/);
  });

  it("does not log raw Plivo response messages", async () => {
    const marker = "provider response includes private destination +15551234567";
    const logger = createLogger();
    const adapter = new PlivoVoiceAdapter({
      authId: "fixture-id",
      authToken: "fixture-token",
      fetch: async () => ({
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: marker }),
      }),
    }, logger);

    await assert.rejects(adapter.executeVoiceRequest("fixture", "GET", "/fixture"));

    const logged = JSON.stringify(logger.entries);
    assert.doesNotMatch(logged, /provider response includes private destination|\+15551234567/);
    assert.match(logged, /"status_code":400/);
  });

  it("does not log raw Vonage SDK error messages", async () => {
    const marker = "SDK response includes private destination +15557654321";
    const logger = createLogger();
    const adapter = new VonageVoiceAdapter({ client: {} }, logger);
    const error = new Error(marker);
    error.statusCode = 400;

    await assert.rejects(
      adapter.executeVoiceOperation("fixture", async () => { throw error; }),
    );

    const logged = JSON.stringify(logger.entries);
    assert.doesNotMatch(logged, /SDK response includes private destination|\+15557654321/);
    assert.match(logged, /"status_code":400/);
  });

  it("does not log raw SMS reconciliation database or provider errors", async () => {
    const marker = "database/provider detail with private value +15559876543";
    const queryLogger = createLogger();
    const queryService = new EnhancedSmsService({
      db: { async getSmsMessagesForReconcile() { throw new Error(marker); } },
      logger: queryLogger,
    });
    await assert.rejects(queryService.reconcileStaleOutboundStatuses());
    assert.doesNotMatch(JSON.stringify(queryLogger.entries), /database\/provider detail|\+15559876543/);
    assert.match(JSON.stringify(queryLogger.entries), /database_query_failed/);

    const providerLogger = createLogger();
    const providerService = new EnhancedSmsService({
      db: {
        async getSmsMessagesForReconcile() {
          return [{ message_sid: "fixture-message-id", provider: "twilio", status: "queued" }];
        },
      },
      getActiveProvider: () => "twilio",
      logger: providerLogger,
    });
    providerService.smsAdapters.set("twilio", {
      async fetchMessageStatus() { throw new Error(marker); },
    });

    const result = await providerService.reconcileStaleOutboundStatuses();
    assert.equal(result.failed, 1);
    assert.doesNotMatch(JSON.stringify(providerLogger.entries), /database\/provider detail|\+15559876543/);
    assert.match(JSON.stringify(providerLogger.entries), /provider_status_fetch_failed/);
  });

  it("normalizes provider-controlled SMS errors before API responses", () => {
    const marker = "provider text contains bearer token secret-value";
    const error = smsTestables.createSmsProviderError("plivo", {
      message: marker,
      code: "sms_provider_error",
      status: 502,
    });

    assert.equal(error.message, "SMS provider request failed");
    assert.deepEqual(getSafeSmsErrorDetails(error), {
      code: "sms_provider_error",
      message: "The SMS provider request failed.",
      status: 502,
    });
    assert.deepEqual(getSafeSmsErrorDetails(new Error(marker)), {
      code: "sms_send_failed",
      message: "Failed to send SMS",
      status: null,
    });
  });

  it("normalizes per-recipient SMS failures in both bulk delivery paths", async () => {
    const marker = "provider/database failure containing private value +15553456789";
    const service = new EnhancedSmsService({ logger: createLogger() });
    service.sendSMS = async () => { throw new Error(marker); };
    const direct = await service.sendBulkSMS(["+15551234567"], "hello", {
      delay: 0,
      batchSize: 1,
      minIntervalMs: 0,
    });
    assert.equal(direct.results[0].error, "SMS provider request failed");
    assert.doesNotMatch(JSON.stringify(direct), /provider\/database failure|\+15553456789/);

    const durableService = new EnhancedSmsService({
      db: { createCallJob() {} },
      logger: createLogger(),
    });
    durableService.scheduleSMS = async () => { throw new Error(marker); };
    const durable = await durableService.sendBulkSMS(["+15551234567"], "hello", {
      durable: true,
    });
    assert.equal(durable.results[0].error, "Scheduled SMS delivery failed");
    assert.doesNotMatch(JSON.stringify(durable), /provider\/database failure|\+15553456789/);
  });
});
