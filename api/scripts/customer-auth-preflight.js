#!/usr/bin/env node

"use strict";

const path = require("node:path");

const SUPPORTED_EMAIL_PROVIDERS = new Set(["sendgrid", "mailgun"]);

function isValidEmail(value) {
  const email = String(value || "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isSafeHttpsBaseUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    return url.protocol === "https:" && Boolean(url.hostname) &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function makeCheck(name, status, reason) {
  return { name, status, reason };
}

function buildCustomerAuthPreflight(options = {}) {
  const env = options.env || process.env;
  const sessionSecret = String(env.CUSTOMER_SESSION_SECRET || "");
  const reusedSecrets = [
    env.API_SECRET,
    env.API_HMAC_SECRET,
    env.ADMIN_API_TOKEN,
    env.MINI_APP_SESSION_SECRET,
  ].filter((value) => typeof value === "string" && value.length > 0);
  const customerUrl = String(env.CUSTOMER_PUBLIC_URL || "").trim();
  const provider = String(env.EMAIL_PROVIDER || "sendgrid").trim().toLowerCase();
  const from = String(env.EMAIL_DEFAULT_FROM || "").trim();
  const senderDomain = from.includes("@") ? from.split("@").pop().toLowerCase() : "";
  const verifiedDomains = String(env.EMAIL_VERIFIED_DOMAINS || "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);

  const sessionSecretReady = sessionSecret.length >= 32 &&
    sessionSecret.trim() === sessionSecret &&
    !reusedSecrets.includes(sessionSecret);
  const providerSupported = SUPPORTED_EMAIL_PROVIDERS.has(provider);
  const providerCredentialsReady = provider === "sendgrid"
    ? Boolean(String(env.SENDGRID_API_KEY || "").trim())
    : provider === "mailgun"
      ? Boolean(String(env.MAILGUN_API_KEY || "").trim()) &&
        Boolean(String(env.MAILGUN_DOMAIN || "").trim())
      : false;
  const senderReady = isValidEmail(from) && verifiedDomains.includes(senderDomain);
  const registrationEnabled = String(env.CUSTOMER_REGISTRATION_ENABLED || "")
    .trim().toLowerCase() === "true";

  const checks = [
    makeCheck(
      "customer_session_secret",
      sessionSecretReady ? "pass" : "fail",
      sessionSecretReady
        ? "unique customer session secret is configured; value redacted"
        : "set a unique CUSTOMER_SESSION_SECRET of at least 32 characters; do not reuse API, admin, or Mini App secrets",
    ),
    makeCheck(
      "customer_public_url",
      isSafeHttpsBaseUrl(customerUrl) ? "pass" : "fail",
      isSafeHttpsBaseUrl(customerUrl)
        ? "HTTPS customer app base URL is syntactically valid; reachability is unverified"
        : "CUSTOMER_PUBLIC_URL must be an HTTPS base URL without credentials, query, or fragment",
    ),
    makeCheck(
      "email_provider",
      providerSupported ? "pass" : "fail",
      providerSupported
        ? `supported provider selected: ${provider}`
        : "EMAIL_PROVIDER must be sendgrid or mailgun",
    ),
    makeCheck(
      "email_provider_credentials",
      providerCredentialsReady ? "pass" : "fail",
      providerCredentialsReady
        ? "required provider credentials are configured; values redacted"
        : provider === "mailgun"
          ? "MAILGUN_API_KEY and MAILGUN_DOMAIN are required"
          : provider === "sendgrid"
            ? "SENDGRID_API_KEY is required"
            : "provider credentials cannot be checked until EMAIL_PROVIDER is supported",
    ),
    makeCheck(
      "verified_sender",
      senderReady ? "pass" : "fail",
      senderReady
        ? "EMAIL_DEFAULT_FROM is valid and its domain is allowlisted"
        : "set a valid EMAIL_DEFAULT_FROM whose exact domain appears in EMAIL_VERIFIED_DOMAINS",
    ),
    makeCheck(
      "customer_registration_switch",
      registrationEnabled ? "pass" : "info",
      registrationEnabled
        ? "registration is enabled in this environment"
        : "registration remains disabled; enable it only after all manual launch gates pass",
    ),
  ];

  const configurationReady = checks
    .filter((check) => check.name !== "customer_registration_switch")
    .every((check) => check.status === "pass");

  return {
    generated_at: new Date(options.now !== undefined ? options.now : Date.now()).toISOString(),
    evidence_source: "offline_configuration_only",
    network_requests: 0,
    emails_sent: 0,
    secrets_printed: false,
    registration_enabled: registrationEnabled,
    configuration_ready: configurationReady,
    launch_acceptance_ready: false,
    checks,
    manual_gates: [
      "Send and receive a verification and password-reset email using an explicitly approved non-production test account; confirm links, expiry, and single-use behavior.",
      "Confirm the deployment's API workers share the SQLite database used by the durable authentication rate limiter, or provide an approved shared limiter before multi-database scaling.",
      "Review customer support, suspension, recovery, and incident ownership before enabling broad registration.",
    ],
  };
}

function main() {
  require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
  const report = buildCustomerAuthPreflight({ env: process.env });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.configuration_ready) process.exitCode = 1;
}

if (require.main === module) main();

module.exports = { buildCustomerAuthPreflight, isSafeHttpsBaseUrl, isValidEmail };
