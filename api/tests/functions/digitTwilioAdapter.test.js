"use strict";

const assert = require("node:assert/strict");
const twilio = require("twilio");
const { createDigitCollectionService } = require("../../functions/Digit");

describe("Digit Twilio adapter boundary", () => {
  it("sends Gather TwiML through the injected voice adapter", async () => {
    const updates = [];
    const callSid = "CA_digit_adapter_test";
    const service = createDigitCollectionService({
      config: { server: { hostname: "voice.example.test" }, platform: { provider: "twilio" } },
      callConfigurations: new Map(),
      VoiceResponse: twilio.twiml.VoiceResponse,
      twilioVoiceAdapter: {
        async updateCallTwiML(sid, twiml) { updates.push({ sid, twiml }); },
      },
      webhookService: { addLiveEvent() {} },
      logger: { info() {}, warn() {}, error() {} },
    });

    service.setExpectation(callSid, { min_digits: 1, max_digits: 4, timeout_s: 5 });
    try {
      assert.equal(await service.sendTwilioGather(callSid, service.getExpectation(callSid), {
        promptUrl: "https://voice.example.test/prompt.mp3",
      }), true);
      assert.equal(updates.length, 1);
      assert.equal(updates[0].sid, callSid);
      assert.match(updates[0].twiml, /<Gather/);
      assert.match(updates[0].twiml, /twilio-gather/);
    } finally {
      service.clearCallState(callSid);
    }
  });
});
