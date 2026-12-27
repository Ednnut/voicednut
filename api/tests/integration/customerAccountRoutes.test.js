"use strict";

const assert = require("node:assert/strict");
const Ajv = require("ajv");
const crypto = require("node:crypto");
const express = require("express");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sqlite3 = require("sqlite3").verbose();
const request = require("supertest");
const Database = require("../../db/db");
const { digestAgentConfiguration } = require("../../agents/agentConfiguration");
const {
  hasCustomerAgentKnowledgeAccess,
  searchCustomerAgentKnowledge,
} = require("../../agents/CustomerKnowledgeService");
const customerReadContract = require("../../contracts/customer-read.openapi.json");
const { createMiniAppSessionToken, verifyMiniAppSessionToken } = require("../../middleware/miniappAuth");
const { createCustomerAccountRouter } = require("../../routes/customerAccountRoutes");

const CUSTOMER_SECRET = "customer-test-session-secret-which-is-not-an-admin-key";

describe("customer account and tenant routes", function () {
  this.timeout(15000);
  const openapiValidator = new Ajv({ allErrors: true, schemaId: "auto" });
  openapiValidator.addSchema(customerReadContract, "customer-read");
  let database;
  let app;
  let stagingCalls;
  let customerProviderToolsAllowed;
  let customerCallInitiator;
  let lastCustomerCallPayload;
  let lastCustomerCallOwnership;
  let sentCustomerEmails;

  async function run(sql, values = []) {
    return new Promise((resolve, reject) => {
      database.db.run(sql, values, function onRun(error) {
        if (error) reject(error);
        else resolve({ changes: this.changes || 0, lastID: this.lastID || null });
      });
    });
  }

  async function register(email, organizationName = "Workspace") {
    const { response, token } = await registerPending(email, organizationName);
    const verified = await request(app).post("/api/customer/email/verify").send({ token });
    assert.equal(verified.status, 200);
    return verified.body;
  }

  async function registerPending(email, organizationName = "Workspace") {
    const response = await request(app).post("/api/customer/register").send({
      email,
      display_name: email.split("@")[0],
      organization_name: organizationName,
      password: "correct horse battery staple 42",
    });
    assert.equal(response.status, 202);
    const sent = [...sentCustomerEmails].reverse().find((entry) => entry.payload.to === email);
    assert(sent, `expected a verification email for ${email}`);
    assert.match(sent.payload.text, /\/#\/customer\/verify-email\?token=/);
    const token = sent.payload.text.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];
    assert(token, "expected a verification token in the mocked email");
    return { response, token };
  }

  function auth(token) {
    return { Authorization: `Bearer ${token}` };
  }

  it("exposes authenticated provider capabilities and rejects unsupported requirements", async () => {
    const guest = await request(app).get("/api/customer/provider-capabilities");
    assert.equal(guest.status, 401);
    const owner = await register("provider-capabilities@example.test", "Provider workspace");
    const catalog = await request(app).get("/api/customer/provider-capabilities").set(auth(owner.token));
    assert.equal(catalog.status, 200);
    assert.equal(catalog.body.availability_checked, false);
    assert.equal(catalog.body.deployment_supported, false);
    assert(catalog.body.providers.some((provider) => provider.id === "speko"));

    const valid = await request(app).post("/api/customer/provider-capabilities/validate")
      .set(auth(owner.token)).send({ provider: "speko", required_capabilities: ["outbound_voice"] });
    assert.equal(valid.status, 200);
    assert.equal(valid.body.supported, true);

    const unsupported = await request(app).post("/api/customer/provider-capabilities/validate")
      .set(auth(owner.token)).send({ provider: "speko", required_capabilities: ["calendar_write"] });
    assert.equal(unsupported.status, 422);
    assert.equal(unsupported.body.issues[0].code, "provider_capability_unsupported");
  });

  it("creates tenant-scoped release previews bound to an exact immutable revision", async () => {
    const owner = await register("release-preview@example.test", "Release workspace");
    const other = await register("release-preview-other@example.test", "Other release workspace");
    const agent = await createAgent(owner.token, "Release candidate", {
      template_variables: [{ name: "customer", type: "string", required: true }],
    });
    const response = await request(app).post(`/api/customer/agents/${agent.id}/release-preview`)
      .set(auth(owner.token)).send({ version: 1 });
    assert.equal(response.status, 201);
    assert.equal(response.body.release_preview.manifest.draft_revision.number, 1);
    assert.match(response.body.release_preview.digest, /^sha256:[a-f0-9]{64}$/);
    assert.equal(response.body.deployable, false);
    const repeated = await request(app).post(`/api/customer/agents/${agent.id}/release-preview`)
      .set(auth(owner.token)).send({ version: 1 });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.body.release_id, response.body.release_id);
    const history = await request(app).get(`/api/customer/agents/${agent.id}/releases`)
      .set(auth(owner.token));
    assert.equal(history.status, 200);
    assert.equal(history.body.releases.length, 1);
    const detail = await request(app).get(`/api/customer/agents/${agent.id}/releases/${response.body.release_id}`)
      .set(auth(owner.token));
    assert.equal(detail.status, 200);
    assert.equal(detail.body.release.events[0].event_type, "preview_created");
    const releaseEvaluations = await request(app)
      .get(`/api/customer/agents/${agent.id}/releases/${response.body.release_id}/evaluations`)
      .set(auth(owner.token));
    assert.equal(releaseEvaluations.status, 200);
    assert.equal(releaseEvaluations.body.release_id, response.body.release_id);
    const foreign = await request(app).post(`/api/customer/agents/${agent.id}/release-preview`)
      .set(auth(other.token)).send({ version: 1 });
    assert.equal(foreign.status, 404);
    const foreignHistory = await request(app).get(`/api/customer/agents/${agent.id}/releases`)
      .set(auth(other.token));
    assert.equal(foreignHistory.status, 404);
    const foreignRelease = await request(app).get(`/api/customer/agents/${agent.id}/releases/${response.body.release_id}`)
      .set(auth(other.token));
    assert.equal(foreignRelease.status, 404);
    const foreignReleaseEvaluations = await request(app)
      .get(`/api/customer/agents/${agent.id}/releases/${response.body.release_id}/evaluations`)
      .set(auth(other.token));
    assert.equal(foreignReleaseEvaluations.status, 404);
  });

  it("rejects approval decisions that do not match the immutable release digest", async () => {
    const owner = await register("release-approval@example.test", "Approval workspace");
    const agent = await createAgent(owner.token, "Approval candidate");
    const preview = await request(app).post(`/api/customer/agents/${agent.id}/release-preview`)
      .set(auth(owner.token)).send({ version: 1 });
    assert.equal(preview.status, 201);
    const base = `/api/customer/agents/${agent.id}/releases/${preview.body.release_id}/approval`;
    const mismatch = await request(app).post(base).set(auth(owner.token)).send({
      decision: "approved", manifest_digest: `sha256:${"0".repeat(64)}`,
    });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.error, "customer_agent_manifest_changed");

    const selfApproval = await request(app).post(base).set(auth(owner.token)).send({
      decision: "approved", manifest_digest: preview.body.release_preview.digest,
    });
    assert.equal(selfApproval.status, 403);
    assert.equal(selfApproval.body.error, "customer_release_separation_required");
  });

  async function createAgent(token, name = "Staging agent", configuration = {}) {
    const response = await request(app).post("/api/customer/agents").set(auth(token)).send({
      name,
      system_prompt: configuration.system_prompt || "Answer the caller's question briefly and clearly.",
      first_message: configuration.first_message || "Hello, this is a staging voice test.",
      ...(configuration.template_variables ? { template_variables: configuration.template_variables } : {}),
    });
    assert.equal(response.status, 201);
    return response.body.agent;
  }

  function enableStagingCalls({ dailyLimit = 2, destinations = ["+15550001111"], toolsAllowed = true } = {}) {
    stagingCalls.enabled = true;
    stagingCalls.allowedNumbers = destinations;
    stagingCalls.dailyLimit = dailyLimit;
    stagingCalls.maxDurationSeconds = 90;
    customerProviderToolsAllowed = toolsAllowed;
  }

  function acceptCustomerCall() {
    customerCallInitiator = async ({ payload, ownership }) => {
      lastCustomerCallPayload = payload;
      lastCustomerCallOwnership = ownership;
      const callId = `speko_${crypto.createHash("sha256").update(payload.idempotency_key).digest("hex").slice(0, 32)}`;
      await database.createCall({
        call_sid: callId,
        phone_number: payload.number,
        prompt: payload.prompt,
        first_message: payload.first_message,
        user_chat_id: null,
        direction: "outbound",
        status: "queued",
        organization_id: ownership.organization_id,
        customer_agent_id: ownership.customer_agent_id,
        customer_agent_version_id: ownership.customer_agent_version_id,
      });
      return { callId, callStatus: "initiated", provider: "speko", idempotentReplay: false };
    };
  }

  beforeEach(async () => {
    database = new Database();
    database.dbPath = ":memory:";
    await database.initialize();
    stagingCalls = { enabled: false, allowedNumbers: [], dailyLimit: 0, maxDurationSeconds: 0 };
    customerProviderToolsAllowed = false;
    customerCallInitiator = async () => { throw new Error("test call initiator not configured"); };
    lastCustomerCallPayload = null;
    lastCustomerCallOwnership = null;
    sentCustomerEmails = [];
    app = express();
    app.use(express.json());
    app.use("/api/customer", createCustomerAccountRouter({
      getDb: () => database,
      sessionSecret: CUSTOMER_SECRET,
      publicUrl: "https://customer.example.test",
      sendCustomerEmail: async (payload, options) => {
        sentCustomerEmails.push({ payload, options });
        return { message_id: `mock-email-${sentCustomerEmails.length}` };
      },
      registrationEnabled: true,
      sessionTtlSeconds: 3600,
      stagingCalls,
      validateCustomerProviderToolset: async () => customerProviderToolsAllowed,
      initiateCustomerCall: (...args) => customerCallInitiator(...args),
    }));
  });

  afterEach(async () => {
    await database?.close();
    database = null;
  });

  it("requires email verification before issuing a customer session", async () => {
    const pending = await registerPending("owner@example.test", "North Star");
    assert.equal(pending.response.body.verification_required, true);
    assert.equal("token" in pending.response.body, false);
    const unverifiedLogin = await request(app).post("/api/customer/login").send({
      email: "owner@example.test", password: "correct horse battery staple 42",
    });
    assert.equal(unverifiedLogin.status, 403);
    assert.equal(unverifiedLogin.body.error, "customer_email_unverified");
    const unverifiedIdentity = await new Promise((resolve, reject) => {
      database.db.get(`SELECT u.id AS user_id, o.id AS organization_id
        FROM customer_users u JOIN organizations o ON o.owner_user_id = u.id WHERE u.email = ?`,
      ["owner@example.test"], (error, row) => error ? reject(error) : resolve(row));
    });
    const legacySession = createMiniAppSessionToken({
      typ: "customer_session",
      customer_user_id: unverifiedIdentity.user_id,
      organization_id: unverifiedIdentity.organization_id,
      session_version: 0,
      jti: "legacy-unverified-session",
    }, CUSTOMER_SECRET, { ttlSeconds: 3600 });
    const unverifiedWorkspace = await request(app).get("/api/customer/me").set(auth(legacySession));
    assert.equal(unverifiedWorkspace.status, 403);
    assert.equal(unverifiedWorkspace.body.error, "customer_email_unverified");
    const tokenHash = crypto.createHash("sha256").update(pending.token).digest("hex");
    const storedToken = await new Promise((resolve, reject) => {
      database.db.get("SELECT token_hash, purpose FROM customer_auth_tokens WHERE user_id = (SELECT id FROM customer_users WHERE email = ?)", ["owner@example.test"], (error, row) => error ? reject(error) : resolve(row));
    });
    assert.equal(storedToken.token_hash, tokenHash);
    assert.equal(storedToken.purpose, "email_verification");

    const verification = await request(app).post("/api/customer/email/verify").send({ token: pending.token });
    assert.equal(verification.status, 200);
    const result = verification.body;
    assert.equal(verifyMiniAppSessionToken(result.token, CUSTOMER_SECRET).session_version, 1);
    const oldSessionAfterVerify = await request(app).get("/api/customer/me").set(auth(legacySession));
    assert.equal(oldSessionAfterVerify.status, 401);
    assert.equal(result.user.email, "owner@example.test");
    assert.equal(result.organization.role, "owner");
    assert.equal(typeof result.organization.id, "string");
    const stored = await new Promise((resolve, reject) => {
      database.db.get("SELECT password_hash, password_salt FROM customer_users WHERE id = ?", [result.user.id], (error, row) => error ? reject(error) : resolve(row));
    });
    assert.notEqual(stored.password_hash, "correct horse battery staple 42");
    assert.equal(stored.password_hash.length, 128);
    assert.equal(stored.password_salt.length, 32);
    const me = await request(app).get("/api/customer/me").set(auth(result.token));
    assert.equal(me.status, 200);
    assert.equal(me.body.organization.id, result.organization.id);
    const replay = await request(app).post("/api/customer/email/verify").send({ token: pending.token });
    assert.equal(replay.status, 400);
  });

  it("replaces pending verification tokens on resend and expires them safely", async () => {
    const pending = await registerPending("resend@example.test");
    const resend = await request(app).post("/api/customer/email/verification/resend").send({ email: "resend@example.test" });
    assert.equal(resend.status, 202);
    const next = [...sentCustomerEmails].reverse().find((entry) => entry.payload.to === "resend@example.test");
    const nextToken = next.payload.text.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];
    assert(nextToken && nextToken !== pending.token);
    const superseded = await request(app).post("/api/customer/email/verify").send({ token: pending.token });
    assert.equal(superseded.status, 400);

    await run("UPDATE customer_auth_tokens SET expires_at = 1 WHERE token_hash = ?", [crypto.createHash("sha256").update(nextToken).digest("hex")]);
    const expired = await request(app).post("/api/customer/email/verify").send({ token: nextToken });
    assert.equal(expired.status, 400);
  });

  it("sends generic reset responses, changes the password, and revokes existing sessions", async () => {
    const account = await register("recovery@example.test");
    const oldSession = account.token;
    const unknown = await request(app).post("/api/customer/password/forgot").send({ email: "nobody@example.test" });
    const known = await request(app).post("/api/customer/password/forgot").send({ email: "recovery@example.test" });
    assert.equal(unknown.status, 202);
    assert.equal(known.status, 202);
    assert.equal(unknown.body.message, known.body.message);
    const resetEmail = [...sentCustomerEmails].reverse().find((entry) => entry.payload.to === "recovery@example.test" && entry.payload.subject.includes("Reset"));
    assert(resetEmail);
    assert.match(resetEmail.payload.text, /\/#\/customer\/reset-password\?token=/);
    const resetToken = resetEmail.payload.text.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];
    assert(resetToken);
    const reset = await request(app).post("/api/customer/password/reset").send({
      token: resetToken, password: "a different secure password 84",
    });
    assert.equal(reset.status, 200);
    const revoked = await request(app).get("/api/customer/me").set(auth(oldSession));
    assert.equal(revoked.status, 401);
    const oldPassword = await request(app).post("/api/customer/login").send({
      email: "recovery@example.test", password: "correct horse battery staple 42",
    });
    assert.equal(oldPassword.status, 401);
    const newPassword = await request(app).post("/api/customer/login").send({
      email: "recovery@example.test", password: "a different secure password 84",
    });
    assert.equal(newPassword.status, 200);
  });

  it("serializes concurrent registrations on the shared SQLite connection", async () => {
    const [left, right] = await Promise.all([
      register("parallel-a@example.test", "Parallel A"),
      register("parallel-b@example.test", "Parallel B"),
    ]);
    assert.notEqual(left.organization.id, right.organization.id);
    const count = await new Promise((resolve, reject) => {
      database.db.get("SELECT COUNT(*) AS count FROM organization_memberships WHERE role = 'owner'", (error, row) => error ? reject(error) : resolve(row.count));
    });
    assert.equal(count, 2);
  });

  it("rejects invalid registration and credentials, and rate-independent duplicate email", async () => {
    const invalid = await request(app).post("/api/customer/register").send({
      email: "bad", display_name: "A", organization_name: "X", password: "short",
    });
    assert.equal(invalid.status, 400);
    await register("duplicate@example.test");
    const duplicate = await request(app).post("/api/customer/register").send({
      email: "duplicate@example.test", display_name: "Again", organization_name: "Other",
      password: "correct horse battery staple 42",
    });
    assert.equal(duplicate.status, 202);
    const wrongPassword = await request(app).post("/api/customer/login").send({
      email: "duplicate@example.test", password: "incorrect password",
    });
    assert.equal(wrongPassword.status, 401);
    const missing = await request(app).get("/api/customer/me");
    assert.equal(missing.status, 401);
  });

  it("runs the configured authentication rate limiter before login", async () => {
    let attempts = 0;
    const limitedApp = express();
    limitedApp.use(express.json());
    limitedApp.use("/api/customer", createCustomerAccountRouter({
      getDb: () => database,
      sessionSecret: CUSTOMER_SECRET,
      registrationEnabled: true,
      authLimiter: (_req, res, next) => {
        attempts += 1;
        if (attempts > 1) return res.status(429).json({ success: false, error: "rate_limited" });
        return next();
      },
    }));
    const invalidLogin = await request(limitedApp).post("/api/customer/login").send({
      email: "limited@example.test", password: "incorrect password",
    });
    const limitedLogin = await request(limitedApp).post("/api/customer/login").send({
      email: "limited@example.test", password: "incorrect password",
    });
    assert.equal(invalidLogin.status, 401);
    assert.equal(limitedLogin.status, 429);
  });

  it("fails closed before creating an account when email delivery is not configured", async () => {
    const unavailableApp = express();
    unavailableApp.use(express.json());
    unavailableApp.use("/api/customer", createCustomerAccountRouter({
      getDb: () => database,
      sessionSecret: CUSTOMER_SECRET,
      registrationEnabled: true,
    }));
    const response = await request(unavailableApp).post("/api/customer/register").send({
      email: "delivery-unavailable@example.test",
      display_name: "No Mail",
      organization_name: "No Mail Workspace",
      password: "correct horse battery staple 42",
    });
    assert.equal(response.status, 503);
    assert.equal(response.body.error, "customer_email_unavailable");
    const count = await new Promise((resolve, reject) => {
      database.db.get("SELECT COUNT(*) AS count FROM customer_users WHERE email = ?", ["delivery-unavailable@example.test"], (error, row) => error ? reject(error) : resolve(row.count));
    });
    assert.equal(count, 0);
  });

  it("preserves legacy calls as unassigned during the additive schema migration", async () => {
    const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "voicednut-customer-migration-"));
    const filePath = path.join(tempDirectory, "legacy.db");
    const legacy = new sqlite3.Database(filePath);
    await new Promise((resolve, reject) => legacy.serialize(() => {
      legacy.run(`CREATE TABLE calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        call_sid TEXT UNIQUE NOT NULL,
        phone_number TEXT NOT NULL,
        prompt TEXT,
        first_message TEXT,
        user_chat_id TEXT,
        status TEXT DEFAULT 'initiated',
        twilio_status TEXT,
        direction TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        started_at DATETIME,
        ended_at DATETIME,
        duration INTEGER,
        call_summary TEXT,
        ai_analysis TEXT,
        business_context TEXT,
        generated_functions TEXT,
        answered_by TEXT,
        error_code TEXT,
        error_message TEXT,
        ring_duration INTEGER,
        answer_delay INTEGER
      )`, (createError) => {
        if (createError) return reject(createError);
        legacy.run("INSERT INTO calls (call_sid, phone_number, user_chat_id) VALUES (?, ?, ?)", ["legacy-call", "+15550000009", "telegram-operator"], (insertError) => insertError ? reject(insertError) : resolve());
      });
    }));
    await new Promise((resolve, reject) => legacy.run(`CREATE TABLE customer_users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`, (error) => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => legacy.run(`INSERT INTO customer_users
      (id, email, display_name, password_hash, password_salt) VALUES (?, ?, ?, ?, ?)`,
    ["legacy-customer", "legacy@example.test", "Legacy customer", "a".repeat(128), "b".repeat(32)],
    (error) => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => legacy.run(`CREATE TABLE organizations (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      owner_user_id TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`, (error) => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => legacy.run(
      "INSERT INTO organizations (id, name, owner_user_id) VALUES (?, ?, ?)",
      ["legacy-organization", "Legacy workspace", "legacy-customer"],
      (error) => error ? reject(error) : resolve(),
    ));
    await new Promise((resolve, reject) => legacy.run(`CREATE TABLE customer_agents (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL,
      description TEXT, system_prompt TEXT NOT NULL, first_message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft', created_by TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`, (error) => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => legacy.run(`INSERT INTO customer_agents
      (id, organization_id, name, description, system_prompt, first_message, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ["legacy-agent", "legacy-organization", "Legacy agent", "baseline only", "Saved prompt", "Hello", "legacy-customer"],
    (error) => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => legacy.close((error) => error ? reject(error) : resolve()));

    const migrated = new Database();
    migrated.dbPath = filePath;
    try {
      await migrated.initialize();
      const row = await new Promise((resolve, reject) => migrated.db.get(
        "SELECT call_sid, user_chat_id, organization_id, customer_agent_id, customer_agent_version_id FROM calls WHERE call_sid = ?",
        ["legacy-call"],
        (error, result) => error ? reject(error) : resolve(result),
      ));
      assert.equal(row.call_sid, "legacy-call");
      assert.equal(row.user_chat_id, "telegram-operator");
      assert.equal(row.organization_id, null);
      assert.equal(row.customer_agent_id, null);
      assert.equal(row.customer_agent_version_id, null);
      const baselineVersion = await new Promise((resolve, reject) => migrated.db.get(
        "SELECT agent_id, organization_id, version_number, system_prompt FROM customer_agent_versions WHERE agent_id = ?",
        ["legacy-agent"],
        (error, result) => error ? reject(error) : resolve(result),
      ));
      assert.deepEqual(baselineVersion, {
        agent_id: "legacy-agent",
        organization_id: "legacy-organization",
        version_number: 1,
        system_prompt: "Saved prompt",
      });
      const agentColumns = await new Promise((resolve, reject) => migrated.db.all(
        "PRAGMA table_info(customer_agents)",
        (error, rows) => error ? reject(error) : resolve(rows.map((column) => column.name)),
      ));
      for (const column of ["published_version_id", "published_at", "published_by", "template_variables_json"]) {
        assert(agentColumns.includes(column), `expected additive ${column} column`);
      }
      const baselineVariables = await new Promise((resolve, reject) => migrated.db.get(
        "SELECT template_variables_json FROM customer_agent_versions WHERE agent_id = ? AND version_number = 1",
        ["legacy-agent"],
        (error, result) => error ? reject(error) : resolve(result),
      ));
      assert.deepEqual(baselineVariables, { template_variables_json: "[]" });
      const publicationTable = await new Promise((resolve, reject) => migrated.db.get(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'customer_agent_publications'",
        (error, row) => error ? reject(error) : resolve(row),
      ));
      assert.equal(publicationTable.name, "customer_agent_publications");
      const legacyCustomer = await new Promise((resolve, reject) => migrated.db.get(
        "SELECT email, email_verified_at, session_version FROM customer_users WHERE id = ?",
        ["legacy-customer"],
        (error, result) => error ? reject(error) : resolve(result),
      ));
      assert.equal(legacyCustomer.email, "legacy@example.test");
      assert.equal(legacyCustomer.email_verified_at, null);
      assert.equal(legacyCustomer.session_version, 0);

      const fileApp = express();
      fileApp.use(express.json());
      const fileEmails = [];
      fileApp.use("/api/customer", createCustomerAccountRouter({
        getDb: () => migrated,
        sessionSecret: CUSTOMER_SECRET,
        publicUrl: "https://customer.example.test",
        sendCustomerEmail: async (payload) => fileEmails.push(payload),
        registrationEnabled: true,
      }));
      const account = await request(fileApp).post("/api/customer/register").send({
        email: "file-db@example.test",
        display_name: "File DB",
        organization_name: "Migrated workspace",
        password: "correct horse battery staple 42",
      });
      assert.equal(account.status, 202);
      const token = fileEmails[0].text.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];
      const verified = await request(fileApp).post("/api/customer/email/verify").send({ token });
      assert.equal(verified.status, 200);
    } finally {
      await migrated.close();
      for (const suffix of ["", "-wal", "-shm"]) {
        try { fs.unlinkSync(`${filePath}${suffix}`); } catch { /* file already removed */ }
      }
      try { fs.rmdirSync(tempDirectory); } catch { /* temp directory already removed */ }
    }
  });

  it("rejects expired and revoked sessions and enforces account suspension", async () => {
    const account = await register("sessions@example.test");
    const expired = createMiniAppSessionToken({
      typ: "customer_session",
      customer_user_id: account.user.id,
      organization_id: account.organization.id,
      jti: "expired-session",
    }, CUSTOMER_SECRET, { nowSeconds: Math.floor(Date.now() / 1000) - 120, ttlSeconds: 60 });
    const expiredResponse = await request(app).get("/api/customer/me").set(auth(expired));
    assert.equal(expiredResponse.status, 401);

    const logout = await request(app).post("/api/customer/logout").set(auth(account.token));
    assert.equal(logout.status, 200);
    const revoked = await request(app).get("/api/customer/me").set(auth(account.token));
    assert.equal(revoked.status, 401);

    await run("UPDATE customer_users SET status = 'suspended' WHERE id = ?", [account.user.id]);
    const suspendedLogin = await request(app).post("/api/customer/login").send({
      email: "sessions@example.test", password: "correct horse battery staple 42",
    });
    assert.equal(suspendedLogin.status, 403);
  });

  it("supports owner and member roles with server-checked workspace membership", async () => {
    const owner = await register("owner2@example.test", "Shared space");
    const member = await register("member@example.test", "Personal space");
    const add = await request(app).post("/api/customer/organization/members")
      .set(auth(owner.token)).send({ email: member.user.email });
    assert.equal(add.status, 201);
    assert.equal(add.body.member.role, "member");

    const memberLogin = await request(app).post("/api/customer/login").send({
      email: member.user.email,
      password: "correct horse battery staple 42",
      organization_id: owner.organization.id,
    });
    assert.equal(memberLogin.status, 200);
    assert.equal(memberLogin.body.organization.role, "member");
    const members = await request(app).get("/api/customer/organization/members")
      .set(auth(memberLogin.body.token));
    assert.equal(members.status, 200);
    const roles = members.body.members.map((entry) => entry.role);
    assert(roles.includes("owner") && roles.includes("member"));

    const deniedRename = await request(app).patch("/api/customer/organization")
      .set(auth(memberLogin.body.token)).send({ name: "Forbidden rename" });
    assert.equal(deniedRename.status, 403);
    await run("UPDATE organization_memberships SET status = 'suspended' WHERE organization_id = ? AND user_id = ?", [owner.organization.id, member.user.id]);
    const membershipRevoked = await request(app).get("/api/customer/organization/members")
      .set(auth(memberLogin.body.token));
    assert.equal(membershipRevoked.status, 403);
  });

  it("isolates agent reads and writes between two customer workspaces", async () => {
    const first = await register("first@example.test", "First workspace");
    const second = await register("second@example.test", "Second workspace");
    const firstAgent = await request(app).post("/api/customer/agents").set(auth(first.token)).send({
      name: "First agent", system_prompt: "Only for first workspace", first_message: "Hello first",
    });
    const secondAgent = await request(app).post("/api/customer/agents").set(auth(second.token)).send({
      name: "Second agent", system_prompt: "Only for second workspace", first_message: "Hello second",
    });
    assert.equal(firstAgent.status, 201);
    assert.equal(secondAgent.status, 201);
    assert.notEqual(firstAgent.body.agent.id, secondAgent.body.agent.id);

    const firstList = await request(app).get("/api/customer/agents").set(auth(first.token));
    assert.deepEqual(firstList.body.agents.map((agent) => agent.id), [firstAgent.body.agent.id]);
    const foreignRead = await request(app).get(`/api/customer/agents/${secondAgent.body.agent.id}`).set(auth(first.token));
    assert.equal(foreignRead.status, 404);
    const foreignWrite = await request(app).patch(`/api/customer/agents/${secondAgent.body.agent.id}`)
      .set(auth(first.token)).send({ name: "Cross-tenant modification" });
    assert.equal(foreignWrite.status, 404);
    const foreignArchive = await request(app).delete(`/api/customer/agents/${secondAgent.body.agent.id}`).set(auth(first.token));
    assert.equal(foreignArchive.status, 404);
    const foreignWorkspaceSwitch = await request(app).post("/api/customer/workspace/switch")
      .set(auth(first.token)).send({ organization_id: second.organization.id });
    assert.equal(foreignWorkspaceSwitch.status, 403);
    const secondAgentStillThere = await request(app).get(`/api/customer/agents/${secondAgent.body.agent.id}`).set(auth(second.token));
    assert.equal(secondAgentStillThere.status, 200);
  });

  it("clones only a workspace-owned agent and creates a fresh unpublished revision", async () => {
    const owner = await register("clone-owner@example.test", "Clone workspace");
    const other = await register("clone-other@example.test", "Other clone workspace");
    const source = await createAgent(owner.token, "Reception", {
      system_prompt: "Answer from the latest saved configuration.",
      first_message: "Welcome.",
    });
    const current = await request(app).get(`/api/customer/agents/${source.id}`).set(auth(owner.token));
    const edit = await request(app).patch(`/api/customer/agents/${source.id}`)
      .set(auth(owner.token)).set("If-Match", current.headers.etag)
      .send({ name: "Updated reception" });
    assert.equal(edit.status, 200);

    const cloned = await request(app).post(`/api/customer/agents/${source.id}/clone`)
      .set(auth(owner.token)).send({});
    assert.equal(cloned.status, 201);
    assert.notEqual(cloned.body.agent.id, source.id);
    assert.match(cloned.body.agent.name, /^Copy of Updated reception$/);
    assert.equal(cloned.body.agent.system_prompt, "Answer from the latest saved configuration.");
    assert.equal(cloned.body.agent.first_message, "Welcome.");
    assert.equal(cloned.body.agent.version_number, 1);
    assert.equal(cloned.body.agent.published_version_number, null);
    assert.equal(cloned.body.agent.has_unpublished_changes, 1);
    assert.equal(cloned.headers.etag, `\"customer-agent:${encodeURIComponent(cloned.body.agent.id)}:v1\"`);

    const invalidBody = await request(app).post(`/api/customer/agents/${source.id}/clone`)
      .set(auth(owner.token)).send({ name: "Caller-controlled clone" });
    assert.equal(invalidBody.status, 400);
    const foreignClone = await request(app).post(`/api/customer/agents/${source.id}/clone`)
      .set(auth(other.token)).send({});
    assert.equal(foreignClone.status, 404);
    const sourceAfterClone = await request(app).get(`/api/customer/agents/${source.id}`).set(auth(owner.token));
    assert.equal(sourceAfterClone.body.agent.name, "Updated reception");
    const list = await request(app).get("/api/customer/agents").set(auth(owner.token));
    assert.equal(list.body.agents.length, 2);
    const archived = await request(app).delete(`/api/customer/agents/${source.id}`).set(auth(owner.token));
    assert.equal(archived.status, 200);
    const archivedClone = await request(app).post(`/api/customer/agents/${source.id}/clone`)
      .set(auth(owner.token)).send({});
    assert.equal(archivedClone.status, 404);
  });

  it("indexes versioned text knowledge and retrieves only an assigned tenant base", async () => {
    const owner = await register("knowledge-owner@example.test", "Knowledge workspace");
    const other = await register("knowledge-other@example.test", "Other knowledge workspace");
    const agent = await createAgent(owner.token, "Knowledge agent");
    const baseResponse = await request(app).post("/api/customer/knowledge-bases")
      .set(auth(owner.token)).send({ name: "Support handbook", description: "Approved support text" });
    assert.equal(baseResponse.status, 201);
    const baseId = baseResponse.body.knowledge_base.id;

    const firstDocument = await request(app).post(`/api/customer/knowledge-bases/${baseId}/documents`)
      .set(auth(owner.token)).send({
        title: "Refund guidance",
        content: "Refund processing requires invoice validation and a five business day review.",
      });
    assert.equal(firstDocument.status, 201);
    assert.equal(firstDocument.body.document.version_number, 1);
    const secondDocument = await request(app).post(`/api/customer/knowledge-bases/${baseId}/documents`)
      .set(auth(owner.token)).send({
        title: "Refund guidance",
        content: "Refund processing requires invoice validation and a three business day review.",
      });
    assert.equal(secondDocument.status, 201);
    assert.equal(secondDocument.body.document.version_number, 2);

    const unattached = await request(app).post(`/api/customer/agents/${agent.id}/knowledge-search`)
      .set(auth(owner.token)).send({ query: "refund invoice" });
    assert.equal(unattached.status, 200);
    assert.deepEqual(unattached.body.results, []);
    const assignment = await request(app).put(`/api/customer/agents/${agent.id}/knowledge-bases`)
      .set(auth(owner.token)).send({ knowledge_base_ids: [baseId] });
    assert.equal(assignment.status, 200);
    assert.equal(assignment.body.agent.version_number, 2);
    assert.equal(assignment.body.knowledge_bases[0].id, baseId);
    const versions = await request(app).get(`/api/customer/agents/${agent.id}/versions`).set(auth(owner.token));
    assert.equal(versions.status, 200);
    assert.deepEqual(versions.body.versions[0].knowledge_bases.map((base) => base.id), [baseId]);
    assert.deepEqual(versions.body.versions[1].knowledge_bases, []);
    const exactAgentVersionId = versions.body.versions[0].id;
    assert.equal(await hasCustomerAgentKnowledgeAccess(database.db, {
      organizationId: owner.organization.id,
      agentId: agent.id,
      agentVersionId: exactAgentVersionId,
    }), true);
    const exactRevisionResults = await searchCustomerAgentKnowledge(database.db, {
      organizationId: owner.organization.id,
      agentId: agent.id,
      agentVersionId: exactAgentVersionId,
      query: "refund invoice",
    });
    assert.equal(exactRevisionResults.length, 1);
    assert.equal(exactRevisionResults[0].version_number, 2);
    assert.equal(await hasCustomerAgentKnowledgeAccess(database.db, {
      organizationId: other.organization.id,
      agentId: agent.id,
      agentVersionId: exactAgentVersionId,
    }), false);
    assert.equal(await hasCustomerAgentKnowledgeAccess(database.db, {
      organizationId: owner.organization.id,
      agentId: agent.id,
      agentVersionId: versions.body.versions[1].id,
    }), false);
    const search = await request(app).post(`/api/customer/agents/${agent.id}/knowledge-search`)
      .set(auth(owner.token)).send({ query: "refund invoice" });
    assert.equal(search.status, 200);
    assert.equal(search.body.results.length, 1);
    assert.equal(search.body.results[0].version_number, 2);
    assert.equal(search.body.results[0].document_version_id, secondDocument.body.document.version_id);
    assert.equal(search.body.results[0].content_trust, "untrusted_document_content");
    assert.match(search.body.results[0].excerpt, /three business day/i);

    const originalRevisionSearch = await request(app).post(`/api/customer/agents/${agent.id}/knowledge-search`)
      .set(auth(owner.token)).send({ query: "refund invoice", version_number: 1 });
    assert.equal(originalRevisionSearch.status, 200);
    assert.deepEqual(originalRevisionSearch.body.results, []);
    const updated = await request(app).patch(`/api/customer/agents/${agent.id}`)
      .set(auth(owner.token)).set("If-Match", `"customer-agent:${encodeURIComponent(agent.id)}:v2"`)
      .send({ description: "Preserve revision knowledge mapping" });
    assert.equal(updated.status, 200);
    const carriedSearch = await request(app).post(`/api/customer/agents/${agent.id}/knowledge-search`)
      .set(auth(owner.token)).send({ query: "refund invoice" });
    assert.equal(carriedSearch.status, 200);
    assert.equal(carriedSearch.body.results.length, 1);

    const cloned = await request(app).post(`/api/customer/agents/${agent.id}/clone`)
      .set(auth(owner.token)).send({});
    assert.equal(cloned.status, 201);
    const cloneSearch = await request(app).post(`/api/customer/agents/${cloned.body.agent.id}/knowledge-search`)
      .set(auth(owner.token)).send({ query: "refund invoice" });
    assert.equal(cloneSearch.status, 200);
    assert.equal(cloneSearch.body.results.length, 1);

    const rollbackWithoutKnowledge = await request(app).post(`/api/customer/agents/${agent.id}/rollback`)
      .set(auth(owner.token)).send({ version: 1 });
    assert.equal(rollbackWithoutKnowledge.status, 200);
    const rollbackSearch = await request(app).post(`/api/customer/agents/${agent.id}/knowledge-search`)
      .set(auth(owner.token)).send({ query: "refund invoice" });
    assert.deepEqual(rollbackSearch.body.results, []);
    const rollbackWithKnowledge = await request(app).post(`/api/customer/agents/${agent.id}/rollback`)
      .set(auth(owner.token)).send({ version: 2 });
    assert.equal(rollbackWithKnowledge.status, 200);
    const restoredKnowledge = await request(app).post(`/api/customer/agents/${agent.id}/knowledge-search`)
      .set(auth(owner.token)).send({ query: "refund invoice" });
    assert.equal(restoredKnowledge.body.results.length, 1);

    await run("UPDATE customer_knowledge_bases SET status = 'archived' WHERE id = ?", [baseId]);
    assert.equal(await hasCustomerAgentKnowledgeAccess(database.db, {
      organizationId: owner.organization.id,
      agentId: agent.id,
      agentVersionId: exactAgentVersionId,
    }), false);
    assert.deepEqual(await searchCustomerAgentKnowledge(database.db, {
      organizationId: owner.organization.id,
      agentId: agent.id,
      agentVersionId: exactAgentVersionId,
      query: "refund invoice",
    }), []);

    const oversized = await request(app).post(`/api/customer/knowledge-bases/${baseId}/documents`)
      .set(auth(owner.token)).send({ title: "Too large", content: "x".repeat(70000) });
    assert.equal(oversized.status, 400);
    const foreignBase = await request(app).get(`/api/customer/knowledge-bases/${baseId}/documents`)
      .set(auth(other.token));
    assert.equal(foreignBase.status, 404);
    const foreignAssignment = await request(app).put(`/api/customer/agents/${agent.id}/knowledge-bases`)
      .set(auth(other.token)).send({ knowledge_base_ids: [baseId] });
    assert.equal(foreignAssignment.status, 404);
  });

  it("persists typed template declarations by revision and previews without resolving secret references", async () => {
    const owner = await register("variables-owner@example.test", "Variables workspace");
    const other = await register("variables-other@example.test", "Other variables workspace");
    const agentResponse = await request(app).post("/api/customer/agents")
      .set(auth(owner.token)).send({
        name: "Personalized helper",
        system_prompt: "Welcome {{customer_name}}. Your tier is {{tier}}. Secret={{api_key}}",
        first_message: "Hello {{customer_name}}.",
        template_variables: [
          { name: "customer_name", type: "string", description: "Caller name", required: true, example_value: "Ari" },
          { name: "tier", type: "enum", required: false, default_value: "standard", options: ["standard", "premium"] },
          { name: "api_key", type: "string", required: true, source: "secret_reference", secret_reference: "workspace.provider.key" },
        ],
      });
    assert.equal(agentResponse.status, 201);
    const agentId = agentResponse.body.agent.id;
    assert.equal(agentResponse.body.agent.template_variables.length, 3);
    const validation = await request(app).post(`/api/customer/agents/${agentId}/validate`)
      .set(auth(owner.token)).send({});
    assert.equal(validation.status, 200);
    assert.equal(validation.body.validation.valid, true);

    const invalidSchema = await request(app).patch(`/api/customer/agents/${agentId}`)
      .set(auth(owner.token)).set("If-Match", `"customer-agent:${encodeURIComponent(agentId)}:v1"`)
      .send({ template_variables: [{ name: "Broken", type: "string", required: true }] });
    assert.equal(invalidSchema.status, 400);
    assert.equal(invalidSchema.body.error, "template_variables_invalid");

    const preview = await request(app).post(`/api/customer/agents/${agentId}/preview`)
      .set(auth(owner.token)).send({ values: { customer_name: "Sam" } });
    assert.equal(preview.status, 422);
    assert.equal(preview.body.preview.system_prompt, "Welcome Sam. Your tier is standard. Secret=[secret reference not resolved in preview]");
    assert.deepEqual(preview.body.preview.unresolved_secret_references, ["api_key"]);
    assert.equal(JSON.stringify(preview.body).includes("workspace.provider.key"), false);

    const updated = await request(app).patch(`/api/customer/agents/${agentId}`)
      .set(auth(owner.token)).set("If-Match", `"customer-agent:${encodeURIComponent(agentId)}:v1"`)
      .send({ template_variables: [{ name: "customer_name", type: "string", required: true, example_value: "Ari" }] });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.agent.version_number, 2);
    const versions = await request(app).get(`/api/customer/agents/${agentId}/versions`).set(auth(owner.token));
    assert.equal(versions.body.versions[0].template_variables.length, 1);
    assert.equal(versions.body.versions[1].template_variables.length, 3);
    const invalidRevision = await request(app).post(`/api/customer/agents/${agentId}/validate`)
      .set(auth(owner.token)).send({ version: 2 });
    assert.equal(invalidRevision.status, 422);
    assert.ok(invalidRevision.body.validation.issues.some((issue) => issue.code === "template_variable_reference_unknown"));
    const blockedPublish = await request(app).post(`/api/customer/agents/${agentId}/publish`)
      .set(auth(owner.token)).send({});
    assert.equal(blockedPublish.status, 422);
    const historicalPreview = await request(app).post(`/api/customer/agents/${agentId}/preview`)
      .set(auth(owner.token)).send({ version: 1, values: { customer_name: "Jules" } });
    assert.equal(historicalPreview.status, 422);
    assert.match(historicalPreview.body.preview.system_prompt, /tier is standard/);
    assert.equal(historicalPreview.body.preview.system_prompt.includes("workspace.provider.key"), false);
    const cloned = await request(app).post(`/api/customer/agents/${agentId}/clone`)
      .set(auth(owner.token)).send({});
    assert.equal(cloned.status, 201);
    assert.equal(cloned.body.agent.template_variables.length, 1);
    const restored = await request(app).post(`/api/customer/agents/${agentId}/rollback`)
      .set(auth(owner.token)).send({ version: 1 });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.agent.template_variables.length, 3);
    const published = await request(app).post(`/api/customer/agents/${agentId}/publish`)
      .set(auth(owner.token)).send({});
    assert.equal(published.status, 200);
    assert.equal(published.body.agent.template_variables.length, 3);
    const foreign = await request(app).post(`/api/customer/agents/${agentId}/preview`)
      .set(auth(other.token)).send({ values: {} });
    assert.equal(foreign.status, 404);
  });

  it("refuses to publish an immutable revision that fails configuration validation", async () => {
    const owner = await register("invalid-publish@example.test", "Validation workspace");
    const agent = await createAgent(owner.token, "Valid agent");
    const initialValidation = await request(app).post(`/api/customer/agents/${agent.id}/validate`)
      .set(auth(owner.token)).send({});
    assert.equal(initialValidation.status, 200);
    assert.equal(initialValidation.body.validation.valid, true);
    await run(`INSERT INTO customer_agent_versions (
      id, organization_id, agent_id, version_number, name, description,
      system_prompt, first_message, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      "invalid-publish-revision", owner.organization.id, agent.id, 2,
      "Invalid legacy snapshot", null, "", "Hello.", owner.user.id,
    ]);

    const invalidValidation = await request(app).post(`/api/customer/agents/${agent.id}/validate`)
      .set(auth(owner.token)).send({ version: 2 });
    assert.equal(invalidValidation.status, 422);
    assert.equal(invalidValidation.body.validation.version_number, 2);
    assert.equal(invalidValidation.body.validation.valid, false);
    const badVersion = await request(app).post(`/api/customer/agents/${agent.id}/validate`)
      .set(auth(owner.token)).send({ version: "2" });
    assert.equal(badVersion.status, 400);

    const response = await request(app).post(`/api/customer/agents/${agent.id}/publish`)
      .set(auth(owner.token)).send({});
    assert.equal(response.status, 422);
    assert.equal(response.body.error, "customer_agent_revision_invalid");
    assert.equal(response.body.validation.version_id, "invalid-publish-revision");
    assert.equal(response.body.validation.valid, false);
  });

  it("compares only workspace-owned immutable customer-agent revisions", async () => {
    const owner = await register("compare-owner@example.test", "Compare workspace");
    const other = await register("compare-other@example.test", "Other compare workspace");
    const agent = await createAgent(owner.token, "Compare agent", {
      system_prompt: "Original prompt.",
      first_message: "Original greeting.",
    });
    const current = await request(app).get(`/api/customer/agents/${agent.id}`).set(auth(owner.token));
    const update = await request(app).patch(`/api/customer/agents/${agent.id}`)
      .set(auth(owner.token)).set("If-Match", current.headers.etag)
      .send({ system_prompt: "Revised prompt." });
    assert.equal(update.status, 200);

    const compare = await request(app).post(`/api/customer/agents/${agent.id}/versions/compare`)
      .set(auth(owner.token)).send({ from_version: 1, to_version: 2 });
    assert.equal(compare.status, 200);
    assert.deepEqual(compare.body.comparison.changed_fields, ["system_prompt"]);
    assert.deepEqual(compare.body.comparison.changes.system_prompt, {
      from: "Original prompt.",
      to: "Revised prompt.",
    });
    const invalid = await request(app).post(`/api/customer/agents/${agent.id}/versions/compare`)
      .set(auth(owner.token)).send({ from_version: 1, to_version: "2" });
    assert.equal(invalid.status, 400);
    const foreign = await request(app).post(`/api/customer/agents/${agent.id}/versions/compare`)
      .set(auth(other.token)).send({ from_version: 1, to_version: 2 });
    assert.equal(foreign.status, 404);
  });

  it("supports tenant-scoped agent edit and archive with bounded, allowlisted settings", async () => {
    const account = await register("agent-crud@example.test", "Agent CRUD");
    const agentResponse = await request(app).post("/api/customer/agents").set(auth(account.token)).send({
      name: "Reception helper",
      description: "Answers basic questions",
      system_prompt: "Be concise and polite.",
      first_message: "Hello, how can I help?",
    });
    assert.equal(agentResponse.status, 201);
    const agentId = agentResponse.body.agent.id;
    assert.equal(agentResponse.body.agent.version_number, 1);
    assert.equal(agentResponse.body.agent.has_unpublished_changes, 1);
    assert.equal(agentResponse.body.agent.agent_configuration.schema_version, 1);
    assert.equal(agentResponse.body.agent.agent_configuration.instructions.system_prompt, "Be concise and polite.");
    assert.equal(agentResponse.body.agent.agent_configuration.workflows.payment.enabled, false);
    const currentAgent = await request(app).get(`/api/customer/agents/${agentId}`).set(auth(account.token));
    assert.equal(currentAgent.headers.etag, `\"customer-agent:${encodeURIComponent(agentId)}:v1\"`);

    const update = await request(app).patch(`/api/customer/agents/${agentId}`)
      .set(auth(account.token)).set("If-Match", currentAgent.headers.etag).send({
        name: "Updated reception helper",
        description: "Updated description",
        first_message: "Welcome back.",
      });
    assert.equal(update.status, 200);
    assert.equal(update.headers.etag, `\"customer-agent:${encodeURIComponent(agentId)}:v2\"`);
    assert.equal(update.body.agent.name, "Updated reception helper");
    assert.equal(update.body.agent.description, "Updated description");
    assert.equal(update.body.agent.system_prompt, "Be concise and polite.");
    assert.equal(update.body.agent.agent_configuration.instructions.system_prompt, "Be concise and polite.");
    assert.equal(update.body.agent.first_message, "Welcome back.");
    assert.equal(update.body.agent.version_number, 2);
    assert.equal(update.body.agent.has_unpublished_changes, 1);

    const publish = await request(app).post(`/api/customer/agents/${agentId}/publish`)
      .set(auth(account.token)).send({});
    assert.equal(publish.status, 200);
    assert.equal(publish.body.agent.version_number, 2);
    assert.equal(publish.body.agent.published_version_number, 2);
    assert.equal(publish.body.agent.agent_configuration.identity.name, "Updated reception helper");
    assert.equal(publish.body.agent.has_unpublished_changes, 0);
    assert.equal(typeof publish.body.agent.published_at, "string");
    const repeatedPublish = await request(app).post(`/api/customer/agents/${agentId}/publish`)
      .set(auth(account.token)).send({});
    assert.equal(repeatedPublish.status, 200);
    const publicationRows = await new Promise((resolve, reject) => {
      database.db.all("SELECT version_id, published_by FROM customer_agent_publications WHERE agent_id = ?", [agentId], (error, rows) => error ? reject(error) : resolve(rows));
    });
    assert.equal(publicationRows.length, 1);
    assert.equal(publicationRows[0].published_by, account.user.id);

    const versions = await request(app).get(`/api/customer/agents/${agentId}/versions`).set(auth(account.token));
    assert.equal(versions.status, 200);
    assert.deepEqual(versions.body.versions.map((version) => version.version_number), [2, 1]);
    assert.equal(versions.body.versions[0].is_published, 1);
    assert.equal(versions.body.versions[1].is_published, 0);
    assert.equal(versions.body.versions[1].name, "Reception helper");
    assert.equal(versions.body.versions[1].first_message, "Hello, how can I help?");
    assert.equal(versions.body.versions[1].agent_configuration.instructions.greeting, "Hello, how can I help?");

    const unsupportedSettings = [
      { provider: "speko" },
      { language: "en" },
      { voice: "aura-2-andromeda-en" },
      { tools: ["customer_lookup"] },
      { integration_secret: "do-not-store" },
      { webhook_url: "http://127.0.0.1/admin" },
      { status: "active" },
    ];
    for (const unsupported of unsupportedSettings) {
      const rejected = await request(app).patch(`/api/customer/agents/${agentId}`)
        .set(auth(account.token)).send(unsupported);
      assert.equal(rejected.status, 400);
      assert.equal(rejected.body.error, "agent_settings_unsupported");
    }

    const oversizedUtf8 = await request(app).patch(`/api/customer/agents/${agentId}`)
      .set(auth(account.token)).set("If-Match", update.headers.etag)
      .send({ system_prompt: "🙂".repeat(4096) });
    assert.equal(oversizedUtf8.status, 400);
    assert.equal(oversizedUtf8.body.error, "agent_configuration_too_large");

    const badTypes = await request(app).patch(`/api/customer/agents/${agentId}`)
      .set(auth(account.token)).send({ first_message: 42 });
    assert.equal(badTypes.status, 400);
    assert.equal(badTypes.body.error, "validation_error");

    const persistedAfterReject = await request(app).get(`/api/customer/agents/${agentId}`).set(auth(account.token));
    assert.equal(persistedAfterReject.status, 200);
    assert.equal(persistedAfterReject.body.agent.first_message, "Welcome back.");

    const rollback = await request(app).post(`/api/customer/agents/${agentId}/rollback`)
      .set(auth(account.token)).send({ version: 1 });
    assert.equal(rollback.status, 200);
    assert.equal(rollback.body.agent.name, "Reception helper");
    assert.equal(rollback.body.agent.first_message, "Hello, how can I help?");
    assert.equal(rollback.body.agent.version_number, 3);
    assert.equal(rollback.body.agent.published_version_number, 2);
    assert.equal(rollback.body.agent.has_unpublished_changes, 1);
    assert.equal(rollback.body.rolled_back_from_version, 1);
    const publishInvalidBody = await request(app).post(`/api/customer/agents/${agentId}/publish`)
      .set(auth(account.token)).send({ version: 1 });
    assert.equal(publishInvalidBody.status, 400);
    const publishRollback = await request(app).post(`/api/customer/agents/${agentId}/publish`)
      .set(auth(account.token)).send({});
    assert.equal(publishRollback.status, 200);
    assert.equal(publishRollback.body.agent.published_version_number, 3);
    await assert.rejects(run(
      "UPDATE customer_agent_publications SET published_at = CURRENT_TIMESTAMP WHERE agent_id = ?",
      [agentId],
    ), /customer_agent_publications_are_immutable/);
    await assert.rejects(run(
      "DELETE FROM customer_agent_publications WHERE agent_id = ?",
      [agentId],
    ), /customer_agent_publications_are_immutable/);
    await assert.rejects(run(
      "UPDATE customer_agent_versions SET name = 'tampered' WHERE agent_id = ? AND version_number = 1",
      [agentId],
    ), /customer_agent_versions_are_immutable/);
    await assert.rejects(run(
      "DELETE FROM customer_agent_versions WHERE agent_id = ? AND version_number = 1",
      [agentId],
    ), /customer_agent_versions_are_immutable/);

    const archive = await request(app).delete(`/api/customer/agents/${agentId}`).set(auth(account.token));
    assert.equal(archive.status, 200);
    assert.equal(archive.body.archived, true);
    const archivedRead = await request(app).get(`/api/customer/agents/${agentId}`).set(auth(account.token));
    assert.equal(archivedRead.status, 404);
    const list = await request(app).get("/api/customer/agents").set(auth(account.token));
    assert.equal(list.body.agents.length, 0);
  });

  it("scopes agent version history and rollback to an owner workspace", async () => {
    const owner = await register("version-owner@example.test", "Version workspace");
    const other = await register("version-other@example.test", "Other workspace");
    const agent = await createAgent(owner.token, "Versioned agent");
    const current = await request(app).get(`/api/customer/agents/${agent.id}`).set(auth(owner.token));
    const changed = await request(app).patch(`/api/customer/agents/${agent.id}`)
      .set(auth(owner.token)).set("If-Match", current.headers.etag).send({ name: "Versioned agent v2" });
    assert.equal(changed.status, 200);

    const foreignHistory = await request(app).get(`/api/customer/agents/${agent.id}/versions`).set(auth(other.token));
    assert.equal(foreignHistory.status, 404);
    const foreignRollback = await request(app).post(`/api/customer/agents/${agent.id}/rollback`)
      .set(auth(other.token)).send({ version: 1 });
    assert.equal(foreignRollback.status, 404);
    const foreignPublish = await request(app).post(`/api/customer/agents/${agent.id}/publish`)
      .set(auth(other.token)).send({});
    assert.equal(foreignPublish.status, 404);

    const member = await register("version-member@example.test", "Member workspace");
    await run(`INSERT INTO organization_memberships (organization_id, user_id, role)
      VALUES (?, ?, 'member')`, [owner.organization.id, member.user.id]);
    const memberLogin = await request(app).post("/api/customer/login").send({
      email: "version-member@example.test",
      password: "correct horse battery staple 42",
      organization_id: owner.organization.id,
    });
    assert.equal(memberLogin.status, 200);
    const memberRollback = await request(app).post(`/api/customer/agents/${agent.id}/rollback`)
      .set(auth(memberLogin.body.token)).send({ version: 1 });
    assert.equal(memberRollback.status, 403);
    const memberPublish = await request(app).post(`/api/customer/agents/${agent.id}/publish`)
      .set(auth(memberLogin.body.token)).send({});
    assert.equal(memberPublish.status, 403);
    const invalidRollback = await request(app).post(`/api/customer/agents/${agent.id}/rollback`)
      .set(auth(owner.token)).send({ version: "1", organization_id: other.organization.id });
    assert.equal(invalidRollback.status, 400);
  });

  it("rejects a concurrent agent edit when another writer already advanced its revision", async () => {
    const owner = await register("version-conflict@example.test", "Version conflict workspace");
    const agent = await createAgent(owner.token, "Concurrency agent");
    const current = await request(app).get(`/api/customer/agents/${agent.id}`).set(auth(owner.token));
    assert.equal(current.status, 200);
    const versionTag = current.headers.etag;
    assert.equal(versionTag, `\"customer-agent:${encodeURIComponent(agent.id)}:v1\"`);

    const updates = await Promise.all([
      request(app).patch(`/api/customer/agents/${agent.id}`).set(auth(owner.token))
        .set("If-Match", versionTag).send({ system_prompt: "First concurrent edit." }),
      request(app).patch(`/api/customer/agents/${agent.id}`).set(auth(owner.token))
        .set("If-Match", versionTag).send({ system_prompt: "Second concurrent edit." }),
    ]);

    assert.deepEqual(updates.map((response) => response.status).sort(), [200, 409]);
    const updated = updates.find((response) => response.status === 200);
    const conflict = updates.find((response) => response.status === 409);
    assert.equal(updated.headers.etag, `\"customer-agent:${encodeURIComponent(agent.id)}:v2\"`);
    assert.equal(conflict.body.error, "customer_agent_version_conflict");
    assert.equal(conflict.body.current_version_number, 2);

    const persisted = await request(app).get(`/api/customer/agents/${agent.id}`).set(auth(owner.token));
    assert.equal(persisted.body.agent.version_number, 2);
    assert.equal(persisted.body.agent.system_prompt, updated.body.agent.system_prompt);

    const malformedPrecondition = await request(app).patch(`/api/customer/agents/${agent.id}`)
      .set(auth(owner.token)).set("If-Match", '"v2"').send({ description: "Rejected" });
    assert.equal(malformedPrecondition.status, 400);
    assert.equal(malformedPrecondition.body.error, "invalid_agent_version");

    const missingPrecondition = await request(app).patch(`/api/customer/agents/${agent.id}`)
      .set(auth(owner.token)).send({ description: "Rejected" });
    assert.equal(missingPrecondition.status, 428);
    assert.equal(missingPrecondition.body.error, "agent_version_precondition_required");
  });

  it("isolates call, transcript, recording metadata, and usage by organization", async () => {
    const first = await register("calls-first@example.test", "Call workspace A");
    const second = await register("calls-second@example.test", "Call workspace B");
    const firstAgent = await createAgent(first.token, "First customer agent");
    const secondAgent = await createAgent(second.token, "Second customer agent");
    await run(`INSERT INTO calls (
      call_sid, phone_number, status, organization_id, call_summary, duration,
      customer_agent_id, customer_agent_version_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, (
      SELECT id FROM customer_agent_versions WHERE agent_id = ? AND version_number = 1
    ))`, ["call-a", "+15550000001", "completed", first.organization.id, "Summary A", 30, firstAgent.id, firstAgent.id]);
    await run(`INSERT INTO calls (
      call_sid, phone_number, status, organization_id, call_summary, duration,
      customer_agent_id, customer_agent_version_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, (
      SELECT id FROM customer_agent_versions WHERE agent_id = ? AND version_number = 1
    ))`, ["call-b", "+15550000002", "completed", second.organization.id, "Summary B", 90, secondAgent.id, secondAgent.id]);
    await run(`INSERT INTO call_transcripts (call_sid, speaker, message) VALUES (?, ?, ?)`, ["call-a", "user", "A says hello"]);
    await run(`INSERT INTO call_transcripts (call_sid, speaker, message) VALUES (?, ?, ?)`, ["call-b", "user", "B says private words"]);
    await run(`INSERT INTO call_states (call_sid, state, data) VALUES (?, ?, ?)`, [
      "call-b", "speko_call_recording", JSON.stringify({ status: "ready", recording_url_available: true, duration_ms: 90000 }),
    ]);
    await run(`INSERT INTO call_quality_reports (
      call_sid, profile, status, score, passed, shadow_mode, model_version,
      transcript_turns, user_turns, ai_turns, duration_seconds,
      findings, metrics, recommendations, evaluated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      "call-a", "support", "scored", 82, 1, 1, "post_call_qa_v1", 6, 3, 3, 30,
      JSON.stringify(["resolution_complete"]),
      JSON.stringify({
        total_turns: 6,
        duration_seconds: 30,
        transcript_excerpt: "private transcript must not be exposed in QA metrics",
        component_scores: { compliance: 100, resolution: 80, empathy: 70, clarity: 90 },
      }),
      JSON.stringify(["confirm_customer_next_step"]), "2026-12-21T00:00:00.000Z",
    ]);
    const firstVersion = await new Promise((resolve, reject) => {
      database.db.get(
        "SELECT id FROM customer_agent_versions WHERE agent_id = ? AND version_number = 1",
        [firstAgent.id],
        (error, row) => error ? reject(error) : resolve(row),
      );
    });
    await database.startCallQualityEvaluationRun({
      id: "qa-run-call-a-v1",
      call_sid: "call-a",
      organization_id: first.organization.id,
      agent_id: firstAgent.id,
      agent_revision_id: firstVersion.id,
      profile: "support",
      rubric_version: "post_call_qa_v1",
      started_at: "2026-12-21T00:01:00.000Z",
    });
    const qaRunCompletion = await database.completeCallQualityEvaluationRun("qa-run-call-a-v1", {
      status: "scored",
      score: 82,
      passed: true,
      shadow_mode: true,
      profile: "support",
      version: "post_call_qa_v1",
      completed_at: "2026-12-21T00:01:02.000Z",
      metrics: { total_turns: 6, agent_attribution: {
        organization_id: first.organization.id,
        agent_id: firstAgent.id,
        agent_revision_id: firstVersion.id,
      } },
      findings: ["resolution_complete"],
      recommendations: [],
    });
    assert.equal(qaRunCompletion.changes, 1);

    const firstCalls = await request(app).get("/api/customer/calls").set(auth(first.token));
    assert.equal(firstCalls.status, 200);
    assert.equal(openapiValidator.getSchema("customer-read#/components/schemas/CallListResponse")(firstCalls.body), true);
    assert.deepEqual(firstCalls.body.calls.map((call) => call.call_sid), ["call-a"]);
    const foreignCall = await request(app).get("/api/customer/calls/call-b").set(auth(first.token));
    assert.equal(foreignCall.status, 404);
    const firstCall = await request(app).get("/api/customer/calls/call-a").set(auth(first.token));
    assert.equal(firstCall.status, 200);
    assert.deepEqual(firstCall.body.call.qa.attribution, {
      organization_id: first.organization.id,
      agent_id: firstAgent.id,
      agent_revision_id: firstVersion.id,
    });
    assert.deepEqual(firstCall.body.call.qa.metrics.component_scores, {
      compliance: 100,
      resolution: 80,
      empathy: 70,
      clarity: 90,
    });
    assert.doesNotMatch(JSON.stringify(firstCall.body.call.qa), /private transcript/);
    const foreignTranscript = await request(app).get("/api/customer/calls/call-b/transcript").set(auth(first.token));
    assert.equal(foreignTranscript.status, 404);
    const foreignRecording = await request(app).get("/api/customer/calls/call-b/recording").set(auth(first.token));
    assert.equal(foreignRecording.status, 404);
    const deniedReadAuditCount = await new Promise((resolve, reject) => {
      database.db.get(
        "SELECT COUNT(*) AS count FROM customer_resource_access_audit",
        (error, row) => error ? reject(error) : resolve(Number(row?.count || 0)),
      );
    });
    assert.equal(deniedReadAuditCount, 2, "successful list/detail reads are audited while foreign reads add no event");
    const firstUsage = await request(app).get("/api/customer/usage").set(auth(first.token));
    assert.deepEqual(firstUsage.body.usage, {
      total_calls: 1,
      completed_calls: 1,
      total_duration_seconds: 30,
      by_agent_version: [{
        agent_id: firstAgent.id,
        agent_name: "First customer agent",
        agent_version_id: firstVersion.id,
        version_number: 1,
        total_calls: 1,
        completed_calls: 1,
        total_duration_seconds: 30,
      }],
    });
    const secondCall = await request(app).get("/api/customer/calls/call-b/transcript").set(auth(second.token));
    assert.equal(secondCall.status, 200);
    assert.equal(openapiValidator.getSchema("customer-read#/components/schemas/TranscriptResponse")(secondCall.body), true);
    assert.equal(secondCall.body.transcript[0].message, "B says private words");
    const recording = await request(app).get("/api/customer/calls/call-b/recording").set(auth(second.token));
    assert.equal(recording.status, 200);
    assert.equal(openapiValidator.getSchema("customer-read#/components/schemas/RecordingMetadataResponse")(recording.body), true);
    assert.equal(recording.body.recording.available, true);
    assert(!JSON.stringify(recording.body).includes("recording_url"));
    const accessAudit = await new Promise((resolve, reject) => {
      database.db.all(`
        SELECT organization_id, actor_id, resource_type, resource_id, action, created_at
        FROM customer_resource_access_audit
        ORDER BY resource_type
      `, (error, rows) => error ? reject(error) : resolve(rows || []));
    });
    assert.deepEqual(accessAudit.map((event) => ({
      organization_id: event.organization_id,
      actor_id: event.actor_id,
      resource_type: event.resource_type,
      resource_id: event.resource_id,
      action: event.action,
    })), [
      {
        organization_id: first.organization.id,
        actor_id: first.user.id,
        resource_type: "call",
        resource_id: "call-a",
        action: "read",
      },
      {
        organization_id: first.organization.id,
        actor_id: first.user.id,
        resource_type: "call_collection",
        resource_id: first.organization.id,
        action: "read",
      },
      {
        organization_id: second.organization.id,
        actor_id: second.user.id,
        resource_type: "recording_metadata",
        resource_id: "call-b",
        action: "read",
      },
      {
        organization_id: second.organization.id,
        actor_id: second.user.id,
        resource_type: "transcript",
        resource_id: "call-b",
        action: "read",
      },
      {
        organization_id: first.organization.id,
        actor_id: first.user.id,
        resource_type: "usage",
        resource_id: first.organization.id,
        action: "read",
      },
    ]);
    assert(accessAudit.every((event) => typeof event.created_at === "string"));
    assert(!JSON.stringify(accessAudit).includes("B says private words"));
    assert(!JSON.stringify(accessAudit).includes("recording_url"));
    const secondUsage = await request(app).get("/api/customer/usage").set(auth(second.token));
    assert.deepEqual(secondUsage.body.usage.by_agent_version.map((entry) => entry.agent_id), [secondAgent.id]);
    const evaluations = await request(app).get(`/api/customer/agents/${firstAgent.id}/evaluations`)
      .query({ limit: 10 }).set(auth(first.token));
    assert.equal(evaluations.status, 200);
    assert.equal(evaluations.body.evaluations.length, 1);
    assert.equal(evaluations.body.evaluations[0].call_sid, "call-a");
    assert.equal(evaluations.body.evaluations[0].qa.evaluation_id, "qa-run-call-a-v1");
    assert.equal(evaluations.body.evaluations[0].qa.attribution.agent_revision_id, firstVersion.id);
    const evaluationSummary = await request(app).get(`/api/customer/agents/${firstAgent.id}/evaluations/summary`)
      .set(auth(first.token));
    assert.equal(evaluationSummary.status, 200);
    assert.equal(evaluationSummary.body.summaries[0].agent_revision_id, firstVersion.id);
    assert.equal(evaluationSummary.body.summaries[0].scored_runs, 1);
    assert.equal(evaluationSummary.body.summaries[0].passed_runs, 1);
    assert.equal(evaluationSummary.body.summaries[0].average_score, 82);
    const foreignEvaluations = await request(app).get(`/api/customer/agents/${firstAgent.id}/evaluations`)
      .set(auth(second.token));
    assert.equal(foreignEvaluations.status, 404);
    const foreignSummary = await request(app).get(`/api/customer/agents/${firstAgent.id}/evaluations/summary`)
      .set(auth(second.token));
    assert.equal(foreignSummary.status, 404);
  });

  it("keeps staging calls disabled unless an owner has an explicitly enabled staging route", async () => {
    const account = await register("staging-disabled@example.test");
    const agent = await createAgent(account.token);
    const profile = await request(app).get("/api/customer/me").set(auth(account.token));
    assert.equal(profile.body.features.staging_test_calls_available, false);
    const response = await request(app).post(`/api/customer/agents/${agent.id}/test-call`)
      .set(auth(account.token))
      .set("Idempotency-Key", "staging-test-disabled-1")
      .send({ number: "+15550001111" });
    assert.equal(response.status, 404);
    assert.equal(response.body.error, "customer_staging_calls_unavailable");
  });

  it("fails closed on provider tools, destinations, extra payload, and cross-tenant agents", async () => {
    enableStagingCalls({ destinations: ["+15550001111"], toolsAllowed: false });
    const owner = await register("staging-owner@example.test");
    const other = await register("staging-other@example.test");
    const agent = await createAgent(owner.token);

    const toolDenied = await request(app).post(`/api/customer/agents/${agent.id}/test-call`)
      .set(auth(owner.token)).set("Idempotency-Key", "staging-tools-denied-1")
      .send({ number: "+15550001111" });
    assert.equal(toolDenied.status, 503);
    assert.equal(toolDenied.body.error, "customer_call_tools_not_authorized");

    customerProviderToolsAllowed = true;
    const wrongNumber = await request(app).post(`/api/customer/agents/${agent.id}/test-call`)
      .set(auth(owner.token)).set("Idempotency-Key", "staging-wrong-number-1")
      .send({ number: "+15550009999" });
    assert.equal(wrongNumber.status, 400);
    const injectedSettings = await request(app).post(`/api/customer/agents/${agent.id}/test-call`)
      .set(auth(owner.token)).set("Idempotency-Key", "staging-extra-settings-1")
      .send({ number: "+15550001111", preferred_provider: "twilio", prompt: "override" });
    assert.equal(injectedSettings.status, 400);
    const crossTenantAgent = await request(app).post(`/api/customer/agents/${agent.id}/test-call`)
      .set(auth(other.token)).set("Idempotency-Key", "staging-foreign-agent-1")
      .send({ number: "+15550001111" });
    assert.equal(crossTenantAgent.status, 404);
    assert.equal(crossTenantAgent.body.error, "customer_agent_not_found");
  });

  it("reserves an owner-scoped staging call, replays idempotently, rejects payload reuse, and enforces the daily cap", async () => {
    enableStagingCalls({ dailyLimit: 1, destinations: ["+15550001111", "+15550002222"] });
    acceptCustomerCall();
    let initiationCount = 0;
    const baseInitiator = customerCallInitiator;
    customerCallInitiator = async (requestData) => {
      initiationCount += 1;
      return baseInitiator(requestData);
    };
    const owner = await register("staging-metered@example.test");
    const agent = await createAgent(owner.token, "Staging agent", {
      system_prompt: "Answer {{customer_name}} clearly.",
      first_message: "Hello {{customer_name}}.",
      template_variables: [{ name: "customer_name", type: "string", required: true, validation: { min_length: 2 } }],
    });
    const endpoint = `/api/customer/agents/${agent.id}/test-call`;
    const key = "staging-test-request-0001";
    const missingVariables = await request(app).post(endpoint).set(auth(owner.token))
      .set("Idempotency-Key", "staging-missing-values-01").send({ number: "+15550001111" });
    assert.equal(missingVariables.status, 422);
    assert.equal(missingVariables.body.error, "customer_agent_variables_invalid");
    assert.equal(initiationCount, 0);
    const first = await request(app).post(endpoint).set(auth(owner.token))
      .set("Idempotency-Key", key).send({ number: "+15550001111", variables: { customer_name: "Ari" } });
    assert.equal(first.status, 201);
    assert.equal(first.body.call.provider, "speko");
    assert.match(first.body.call.call_sid, /^speko_[a-f0-9]{32}$/);
    assert.equal(initiationCount, 1);
    assert.equal(lastCustomerCallPayload.prompt, "Answer Ari clearly.");
    assert.equal(lastCustomerCallPayload.first_message, "Hello Ari.");
    assert.deepEqual(lastCustomerCallOwnership.agent_configuration_snapshot, agent.agent_configuration);
    assert.equal(
      lastCustomerCallOwnership.agent_configuration_digest,
      digestAgentConfiguration(agent.agent_configuration),
    );

    const invalidVariable = await request(app).post(endpoint).set(auth(owner.token))
      .set("Idempotency-Key", "staging-invalid-values-01")
      .send({ number: "+15550001111", variables: { customer_name: "A" } });
    assert.equal(invalidVariable.status, 422);
    assert.equal(initiationCount, 1);

    const conflictingVariables = await request(app).post(endpoint).set(auth(owner.token))
      .set("Idempotency-Key", key).send({ number: "+15550001111", variables: { customer_name: "Bea" } });
    assert.equal(conflictingVariables.status, 409);
    assert.equal(conflictingVariables.body.error, "idempotency_conflict");

    const savedCall = await new Promise((resolve, reject) => {
      database.db.get("SELECT organization_id, customer_agent_id, customer_agent_version_id, status FROM calls WHERE call_sid = ?", [first.body.call.call_sid], (error, row) => error ? reject(error) : resolve(row));
    });
    assert.equal(savedCall.organization_id, owner.organization.id);
    assert.equal(savedCall.customer_agent_id, agent.id);
    assert.equal(typeof savedCall.customer_agent_version_id, "string");
    assert.equal(first.body.call.customer_agent_version_id, savedCall.customer_agent_version_id);
    const savedUsage = await new Promise((resolve, reject) => {
      database.db.get("SELECT status, customer_agent_version_id FROM customer_call_usage WHERE call_sid = ?", [first.body.call.call_sid], (error, row) => error ? reject(error) : resolve(row));
    });
    assert.equal(savedUsage.status, "submitted");
    assert.equal(savedUsage.customer_agent_version_id, savedCall.customer_agent_version_id);
    await database.updateCallStatus(first.body.call.call_sid, "completed", {
      duration: 37,
      call_summary: "Mocked lifecycle persistence only",
    });
    const completedUsage = await new Promise((resolve, reject) => {
      database.db.get("SELECT status, duration_seconds FROM customer_call_usage WHERE call_sid = ?", [first.body.call.call_sid], (error, row) => error ? reject(error) : resolve(row));
    });
    assert.deepEqual(completedUsage, { status: "completed", duration_seconds: 37 });
    const usageTimeline = await database.getCallStates(first.body.call.call_sid, { limit: 10 });
    assert.equal(usageTimeline[0].state, "usage_updated");
    assert.deepEqual(usageTimeline[0].data, { status: "completed", duration_seconds: 37 });
    await database.updateCallStatus(first.body.call.call_sid, "completed", { duration: 37 });
    const deduplicatedUsageTimeline = await database.getCallStates(first.body.call.call_sid, { limit: 10 });
    assert.equal(deduplicatedUsageTimeline.filter((event) => event.state === "usage_updated").length, 1);

    const replay = await request(app).post(endpoint).set(auth(owner.token))
      .set("Idempotency-Key", key).send({ number: "+15550001111", variables: { customer_name: "Ari" } });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.replayed, true);
    assert.equal(initiationCount, 1);

    const conflictingReplay = await request(app).post(endpoint).set(auth(owner.token))
      .set("Idempotency-Key", key).send({ number: "+15550002222", variables: { customer_name: "Ari" } });
    assert.equal(conflictingReplay.status, 409);
    assert.equal(conflictingReplay.body.error, "idempotency_conflict");

    const capped = await request(app).post(endpoint).set(auth(owner.token))
      .set("Idempotency-Key", "staging-test-request-0002")
      .send({ number: "+15550001111", variables: { customer_name: "Ari" } });
    assert.equal(capped.status, 429);
    assert.equal(capped.body.error, "customer_staging_daily_limit_reached");
    assert.equal(initiationCount, 1);
  });

  it("does not overspend the workspace daily call cap under concurrent admissions", async () => {
    enableStagingCalls({ dailyLimit: 1 });
    acceptCustomerCall();
    let initiationCount = 0;
    const baseInitiator = customerCallInitiator;
    customerCallInitiator = async (requestData) => {
      initiationCount += 1;
      return baseInitiator(requestData);
    };
    const owner = await register("staging-concurrent-metered@example.test");
    const agent = await createAgent(owner.token, "Concurrent staging agent");
    const endpoint = `/api/customer/agents/${agent.id}/test-call`;

    const responses = await Promise.all([
      request(app).post(endpoint).set(auth(owner.token))
        .set("Idempotency-Key", "staging-concurrent-request-0001")
        .send({ number: "+15550001111" }),
      request(app).post(endpoint).set(auth(owner.token))
        .set("Idempotency-Key", "staging-concurrent-request-0002")
        .send({ number: "+15550001111" }),
    ]);

    assert.deepEqual(responses.map((response) => response.status).sort(), [201, 429]);
    assert.equal(initiationCount, 1);
    const reservations = await new Promise((resolve, reject) => {
      database.db.get(
        "SELECT COUNT(*) AS count FROM customer_call_usage WHERE organization_id = ?",
        [owner.organization.id],
        (error, row) => error ? reject(error) : resolve(Number(row?.count || 0)),
      );
    });
    assert.equal(reservations, 1);
  });

  it("requires workspace ownership for customer staging calls and preserves retry keys for uncertain provider outcomes", async () => {
    enableStagingCalls();
    const owner = await register("staging-member-owner@example.test");
    const member = await register("staging-member@example.test");
    const agent = await createAgent(owner.token);
    await run(`INSERT INTO organization_memberships (organization_id, user_id, role)
      VALUES (?, ?, 'member')`, [owner.organization.id, member.user.id]);
    const memberSession = await request(app).post("/api/customer/login").send({
      email: "staging-member@example.test",
      password: "correct horse battery staple 42",
      organization_id: owner.organization.id,
    });
    assert.equal(memberSession.status, 200);
    const memberAttempt = await request(app).post(`/api/customer/agents/${agent.id}/test-call`)
      .set(auth(memberSession.body.token)).set("Idempotency-Key", "staging-member-attempt-1")
      .send({ number: "+15550001111" });
    assert.equal(memberAttempt.status, 403);
    assert.equal(memberAttempt.body.error, "customer_owner_required");

    const key = "staging-uncertain-retry-0001";
    customerCallInitiator = async () => {
      const error = new Error("provider response unavailable");
      error.code = "speko_outcome_unknown";
      error.uncertain = true;
      throw error;
    };
    const firstAttempt = await request(app).post(`/api/customer/agents/${agent.id}/test-call`)
      .set(auth(owner.token)).set("Idempotency-Key", key).send({ number: "+15550001111" });
    assert.equal(firstAttempt.status, 503);
    assert.equal(firstAttempt.body.error, "customer_call_outcome_unknown");
    const retryUsage = await new Promise((resolve, reject) => {
      database.db.get("SELECT status FROM customer_call_usage WHERE organization_id = ?", [owner.organization.id], (error, row) => error ? reject(error) : resolve(row));
    });
    assert.equal(retryUsage.status, "uncertain");

    acceptCustomerCall();
    const retry = await request(app).post(`/api/customer/agents/${agent.id}/test-call`)
      .set(auth(owner.token)).set("Idempotency-Key", key).send({ number: "+15550001111" });
    assert.equal(retry.status, 201);
    assert.equal(retry.body.call.provider, "speko");
  });

  it("does not accept a customer token as a Telegram operator session", async () => {
    const account = await register("separation@example.test", "Separated workspace");
    assert.throws(() => verifyMiniAppSessionToken(account.token, "a-different-operator-session-key"));

    const { app: operatorApp, __testables } = require("../../app");
    assert.equal(__testables.shouldBypassHmac({ path: "/api/customer/register", method: "POST" }), true);
    assert.equal(__testables.shouldBypassHmac({ path: "/api/customer", method: "GET" }), true);
    assert.equal(__testables.shouldBypassHmac({ path: "/api/customerized", method: "GET" }), false);
    const miniAppResponse = await request(operatorApp).get("/miniapp/bootstrap").set(auth(account.token));
    assert.notEqual(miniAppResponse.status, 200);
    const adminResponse = await request(operatorApp).get("/admin/provider")
      .set("x-admin-token", account.token);
    assert.notEqual(adminResponse.status, 200);
  });
});
