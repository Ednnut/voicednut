const assert = require("node:assert/strict");
const { API_CONTRACT_VERSION, registerApiMetaRoute } = require("../../routes/metaRoutes");

describe("API v1 metadata route", () => {
  it("registers behind outbound authorization and returns the stable metadata contract", () => {
    const routes = [];
    const auth = function requireOutboundAuthorization() {};
    registerApiMetaRoute({ get: (...args) => routes.push(args) }, { requireOutboundAuthorization: auth, apiVersion: "test-sha" });
    assert.equal(routes.length, 1);
    assert.equal(routes[0][0], "/api/v1/meta");
    assert.equal(routes[0][1], auth);
    const headers = {};
    const response = {
      set(name, value) { headers[name] = value; },
      json(body) { this.body = body; return this; },
    };
    routes[0][2]({}, response);
    assert.deepEqual(response.body, {
      success: true,
      contract_version: API_CONTRACT_VERSION,
      api_version: "test-sha",
      capabilities: [
        "health",
        "readiness",
        "provider_status",
        "outbound_call",
        "call_timeline",
        "call_options",
        "provider_catalog",
        "operator_preferences",
        "telemetry",
        "slo_metrics",
      ],
    });
    assert.equal(headers["Cache-Control"], "no-store");
  });

  it("cannot be registered without authorization middleware", () => {
    assert.throws(() => registerApiMetaRoute({ get() {} }), /requires outbound authorization/);
  });
});
