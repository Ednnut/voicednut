const assert = require("node:assert/strict");

const {
  buildPublicHttpUrl,
  buildPublicWsUrl,
  getPublicBaseUrl,
} = require("../../utils/publicUrls");

describe("public URL builders", () => {
  it("infers secure HTTP and WebSocket schemes from the legacy SERVER hostname", () => {
    const config = { server: { hostname: "api.example.test:8443" } };
    assert.equal(getPublicBaseUrl("http", { config }), "https://api.example.test:8443");
    assert.equal(getPublicBaseUrl("ws", { config }), "wss://api.example.test:8443");
  });

  it("uses configured HTTP and WebSocket origins independently", () => {
    const config = {
      server: {
        hostname: "legacy.example.test",
        publicHttpBaseUrl: "https://callbacks.example.test:9443",
        publicWsBaseUrl: "wss://media.example.test:7443",
      },
    };
    assert.equal(
      buildPublicHttpUrl("/incoming?wait=1", { config, host: "request.example.test" }),
      "https://callbacks.example.test:9443/incoming?wait=1",
    );
    assert.equal(
      buildPublicWsUrl("/connection", { config, host: "request.example.test" }),
      "wss://media.example.test:7443/connection",
    );
  });

  it("uses request host only when no explicit public origin or SERVER exists", () => {
    assert.equal(
      buildPublicHttpUrl("/webhook", { config: { server: {} }, host: "public.example.test" }),
      "https://public.example.test/webhook",
    );
  });
});
