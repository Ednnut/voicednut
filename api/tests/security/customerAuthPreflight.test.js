"use strict";

const assert = require("node:assert/strict");
const { buildCustomerAuthPreflight } = require("../../scripts/customer-auth-preflight");

function validEnvironment(overrides = {}) {
  return {
    NODE_ENV: "staging",
    CUSTOMER_SESSION_SECRET: "unique-customer-session-secret-0123456789",
    CUSTOMER_PUBLIC_URL: "https://app.example.test/customer",
    CUSTOMER_REGISTRATION_ENABLED: "false",
    EMAIL_PROVIDER: "sendgrid",
    SENDGRID_API_KEY: "secret-sendgrid-test-key",
    EMAIL_DEFAULT_FROM: "accounts@example.test",
    EMAIL_VERIFIED_DOMAINS: "example.test",
    API_SECRET: "different-internal-secret",
    ...overrides,
  };
}

describe("customer account offline preflight", () => {
  it("accepts launch configuration without claiming registration or delivery was verified", () => {
    const report = buildCustomerAuthPreflight({
      env: validEnvironment({ CUSTOMER_REGISTRATION_ENABLED: "true" }),
      now: 0,
    });

    assert.equal(report.generated_at, "1970-01-01T00:00:00.000Z");
    assert.equal(report.configuration_ready, true);
    assert.equal(report.registration_enabled, true);
    assert.equal(report.launch_acceptance_ready, false);
    assert.equal(report.network_requests, 0);
    assert.equal(report.emails_sent, 0);
    assert.equal(report.secrets_printed, false);
    assert(report.manual_gates.some((gate) => gate.includes("verification and password-reset email")));
  });

  it("rejects missing or reused customer session secrets without echoing secret values", () => {
    const secret = "same-secret-value-that-must-never-be-printed";
    const report = buildCustomerAuthPreflight({
      env: validEnvironment({
        CUSTOMER_SESSION_SECRET: secret,
        API_SECRET: secret,
      }),
    });

    assert.equal(report.configuration_ready, false);
    assert.equal(report.checks.find((check) => check.name === "customer_session_secret").status, "fail");
    assert.equal(JSON.stringify(report).includes(secret), false);
  });

  it("rejects unsafe customer URLs and sender domains outside the allowlist", () => {
    const report = buildCustomerAuthPreflight({
      env: validEnvironment({
        CUSTOMER_PUBLIC_URL: "http://user:password@app.example.test/path?token=private",
        EMAIL_VERIFIED_DOMAINS: "other.example.test",
      }),
    });

    assert.equal(report.configuration_ready, false);
    assert.equal(report.checks.find((check) => check.name === "customer_public_url").status, "fail");
    assert.equal(report.checks.find((check) => check.name === "verified_sender").status, "fail");
    assert.equal(JSON.stringify(report).includes("user:password@"), false);
    assert.equal(JSON.stringify(report).includes("token=private"), false);
  });

  it("checks the selected Mailgun credential requirements and keeps registration closed by default", () => {
    const missingMailgun = buildCustomerAuthPreflight({
      env: validEnvironment({ EMAIL_PROVIDER: "mailgun", SENDGRID_API_KEY: "" }),
    });
    assert.equal(missingMailgun.checks.find((check) => check.name === "email_provider_credentials").status, "fail");

    const completeMailgun = buildCustomerAuthPreflight({
      env: validEnvironment({
        EMAIL_PROVIDER: "mailgun",
        SENDGRID_API_KEY: "",
        MAILGUN_API_KEY: "secret-mailgun-key",
        MAILGUN_DOMAIN: "mail.example.test",
      }),
    });
    assert.equal(completeMailgun.configuration_ready, true);
    assert.equal(completeMailgun.registration_enabled, false);
    assert.equal(completeMailgun.checks.find((check) => check.name === "customer_registration_switch").status, "info");
    assert.equal(JSON.stringify(completeMailgun).includes("secret-mailgun-key"), false);
  });
});
