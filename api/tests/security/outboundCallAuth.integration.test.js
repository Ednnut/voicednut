const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const request = require("supertest");
const config = require("../../config");
const { app, __testables } = require("../../app");

const TEST_HMAC_SECRET = "outbound-auth-integration-test-secret";
const TEST_ADMIN_TOKEN = "outbound-auth-integration-test-admin";

describe("mounted /outbound-call authentication chain", function () {
  const originalConfig = {
    hmacSecret: config.apiAuth.hmacSecret,
    maxSkewMs: config.apiAuth.maxSkewMs,
    replayWindowMs: config.apiAuth.replayWindowMs,
    replayValidation: config.apiAuth.replayValidation,
    adminToken: config.admin.apiToken,
  };
  let providerExecutions = 0;

  beforeEach(function () {
    providerExecutions = 0;
    config.admin.apiToken = TEST_ADMIN_TOKEN;
    config.apiAuth.hmacSecret = TEST_HMAC_SECRET;
    config.apiAuth.maxSkewMs = 300000;
    config.apiAuth.replayWindowMs = 300000;
    config.apiAuth.replayValidation = "strict";
    __testables.resetHmacReplayCacheForTests();
    __testables.setSpekoVoiceAdapterForTests(new Proxy({}, {
      get(_target, property) {
        if (property === "then") return undefined;
        return async () => {
          providerExecutions += 1;
          throw new Error("test provider execution must never be reached");
        };
      },
    }));
  });

  afterEach(function () {
    config.admin.apiToken = originalConfig.adminToken;
    config.apiAuth.hmacSecret = originalConfig.hmacSecret;
    config.apiAuth.maxSkewMs = originalConfig.maxSkewMs;
    config.apiAuth.replayWindowMs = originalConfig.replayWindowMs;
    config.apiAuth.replayValidation = originalConfig.replayValidation;
    __testables.resetHmacReplayCacheForTests();
    __testables.setSpekoVoiceAdapterForTests(null);
  });

  function signedHeaders(body = {}) {
    const timestamp = String(Date.now());
    const serializedBody = JSON.stringify(body);
    const payload = `${timestamp}.POST./outbound-call.${serializedBody}`;
    const signature = crypto
      .createHmac("sha256", TEST_HMAC_SECRET)
      .update(payload)
      .digest("hex");
    return {
      "x-api-timestamp": timestamp,
      "x-api-signature": signature,
    };
  }

  it("returns 403 for missing outbound credentials even when HMAC is configured", async function () {
    const response = await request(app).post("/outbound-call").send({});

    assert.equal(response.status, 403);
    assert.equal(response.body.code, "admin_token_required");
    assert.equal(providerExecutions, 0);
  });

  it("rejects invalid HMAC credentials before the outbound handler", async function () {
    const response = await request(app)
      .post("/outbound-call")
      .set("x-api-timestamp", String(Date.now()))
      .set("x-api-signature", "0".repeat(64))
      .send({});

    assert.equal(response.status, 403);
    assert.equal(response.body.code, "admin_token_required");
    assert.equal(providerExecutions, 0);
  });

  it("does not treat HMAC authentication as operator authorization", async function () {
    const response = await request(app)
      .post("/outbound-call")
      .set(signedHeaders({}))
      .send({});

    assert.equal(response.status, 403);
    assert.equal(response.body.code, "admin_token_required");
    assert.equal(providerExecutions, 0);
  });

  it("accepts the explicit admin token when HMAC is configured", async function () {
    const response = await request(app)
      .post("/outbound-call")
      .set("x-admin-token", TEST_ADMIN_TOKEN)
      .send({});

    assert.equal(response.status, 400);
    assert.equal(response.body.code, "validation_error");
    assert.equal(providerExecutions, 0);
  });

  it("returns 403 for an unauthenticated outbound request when HMAC is disabled", async function () {
    config.apiAuth.hmacSecret = "";
    const response = await request(app).post("/outbound-call").send({});

    assert.equal(response.status, 403);
    assert.equal(response.body.code, "admin_token_required");
    assert.equal(providerExecutions, 0);
  });

  it("rejects missing and invalid admin tokens when HMAC fallback is active", async function () {
    config.apiAuth.hmacSecret = "";

    const missing = await request(app).post("/outbound-call").send({});
    const invalid = await request(app)
      .post("/outbound-call")
      .set("x-admin-token", "not-the-admin-token")
      .send({});

    assert.equal(missing.status, 403);
    assert.equal(missing.body.code, "admin_token_required");
    assert.equal(invalid.status, 403);
    assert.equal(invalid.body.code, "admin_token_required");
    assert.equal(providerExecutions, 0);
  });

  it("accepts a valid admin-token fallback and rejects customer workspace claims before provider execution", async function () {
    config.apiAuth.hmacSecret = "";
    const response = await request(app)
      .post("/outbound-call")
      .set("x-admin-token", TEST_ADMIN_TOKEN)
      .send({});

    assert.equal(response.status, 400);
    assert.equal(response.body.code, "validation_error");
    assert.equal(providerExecutions, 0);

    const customerAttempt = await request(app)
      .post("/outbound-call")
      .send({
        organization_id: "foreign-workspace",
        customer_agent_id: "customer-agent",
        number: "+12015550123",
        prompt: "Test prompt",
        first_message: "Test greeting",
      });

    assert.equal(customerAttempt.status, 403);
    assert.equal(customerAttempt.body.code, "admin_token_required");
    assert.equal(providerExecutions, 0);
  });
});
