const assert = require("node:assert/strict");
const config = require("../../config");
const { getTwilioWebhookUrl } = require("../../middleware/twilioSignature");
const originalHttpBaseUrl = config.server.publicHttpBaseUrl;
const originalHostname = config.server.hostname;

describe("Twilio public signature URL", () => {
  afterEach(() => {
    config.server.publicHttpBaseUrl = originalHttpBaseUrl;
    config.server.hostname = originalHostname;
  });

  it("uses the configured public HTTP origin for proxy-hosted callbacks", () => {
    config.server.publicHttpBaseUrl = "https://callbacks.example.test:9443";
    const url = getTwilioWebhookUrl(
      { originalUrl: "/incoming?call=1", headers: { host: "internal:3000" } },
      (req) => req.headers.host,
    );
    assert.equal(url, "https://callbacks.example.test:9443/incoming?call=1");
  });

  it("continues deriving the canonical URL from the request host when no public origin is set", () => {
    config.server.publicHttpBaseUrl = "";
    config.server.hostname = "";
    const url = getTwilioWebhookUrl(
      { originalUrl: "/incoming", headers: { host: "callbacks.example.test" } },
      (req) => req.headers.host,
    );
    assert.equal(url, "https://callbacks.example.test/incoming");
  });
});
