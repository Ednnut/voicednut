"use strict";

const crypto = require("crypto");
const { promisify } = require("util");
const express = require("express");
const sqlite3 = require("sqlite3").verbose();
const { createMiniAppSessionToken, verifyMiniAppSessionToken } = require("../middleware/miniappAuth");
const { createAgentService } = require("../agents/AgentService");
const { createCustomerStagingCallService } = require("../agents/CustomerStagingCallService");

const scryptAsync = promisify(crypto.scrypt);
const PASSWORD_KEY_BYTES = 64;
const PASSWORD_SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DUMMY_SALT = "9a8f6dce53e71a0b5c2d4f809a1637ce";
const DUMMY_HASH = "0".repeat(PASSWORD_KEY_BYTES * 2);
const EMAIL_RE = /^[^\s@]{1,128}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
let inMemoryRegistrationQueue = Promise.resolve();

function queryOne(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, values, (error, row) => error ? reject(error) : resolve(row || null));
  });
}

function queryAll(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, values, (error, rows) => error ? reject(error) : resolve(rows || []));
  });
}

function execute(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, values, function onRun(error) {
      if (error) reject(error);
      else resolve({ changes: this.changes || 0, lastID: this.lastID || null });
    });
  });
}

function openSqlite(filename) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(filename, (error) => error ? reject(error) : resolve(db));
  });
}

async function transactionOnConnection(db, callback) {
  await execute(db, "BEGIN IMMEDIATE");
  try {
    const result = await callback(db);
    await execute(db, "COMMIT");
    return result;
  } catch (error) {
    await execute(db, "ROLLBACK").catch(() => {});
    throw error;
  }
}

async function withRegistrationTransaction(database, memoryDb, callback) {
  const filename = String(database?.dbPath || "").trim();
  if (filename && filename !== ":memory:") {
    const transactionDb = await openSqlite(filename);
    try {
      await execute(transactionDb, "PRAGMA foreign_keys = ON");
      await execute(transactionDb, "PRAGMA busy_timeout = 5000");
      return await transactionOnConnection(transactionDb, callback);
    } finally {
      await new Promise((resolve) => transactionDb.close(() => resolve()));
    }
  }

  // In-memory SQLite cannot be shared across handles, so serialize its account transactions.
  const current = inMemoryRegistrationQueue.then(
    () => transactionOnConnection(memoryDb, callback),
    () => transactionOnConnection(memoryDb, callback),
  );
  inMemoryRegistrationQueue = current.then(() => undefined, () => undefined);
  return current;
}

function getSqlite(database) {
  return database?.db || database || null;
}

function normalizeText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function exceedsLength(value, maxLength) {
  return typeof value === "string" && value.trim().length > maxLength;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseJsonValue(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function sanitizeCustomerCallQualityReport(report, call, organizationId) {
  if (!report) return null;
  const rawMetrics = parseJsonValue(report.metrics, {});
  const sourceMetrics = isPlainObject(rawMetrics) ? rawMetrics : {};
  const normalizeMetric = (key, maximum = 14400) => {
    if (sourceMetrics[key] === null || sourceMetrics[key] === undefined || sourceMetrics[key] === "") return null;
    const value = Number(sourceMetrics[key]);
    return Number.isFinite(value) && value >= 0 && value <= maximum
      ? Number(value.toFixed(2))
      : null;
  };
  const normalizeCodes = (value) => (Array.isArray(value) ? value : [])
    .slice(0, 10)
    .map((entry) => String(entry || "").trim().toLowerCase())
    .filter((entry) => /^[a-z0-9_]{1,64}$/.test(entry));
  const rawFindings = parseJsonValue(report.findings, []);
  const rawRecommendations = parseJsonValue(report.recommendations, []);
  const rawComponentScores = sourceMetrics.component_scores;
  const componentScores = {};
  if (isPlainObject(rawComponentScores)) {
    for (const key of ["compliance", "resolution", "empathy", "clarity"]) {
      if (rawComponentScores[key] === null || rawComponentScores[key] === undefined || rawComponentScores[key] === "") continue;
      const value = Number(rawComponentScores[key]);
      if (Number.isFinite(value) && value >= 0 && value <= 100) componentScores[key] = value;
    }
  }
  const rawScore = report.score === null || report.score === undefined || report.score === ""
    ? Number.NaN
    : Number(report.score);
  const status = String(report.status || "unknown").trim().toLowerCase();
  return {
    status: ["scored", "insufficient_transcript"].includes(status) ? status : "unknown",
    score: Number.isFinite(rawScore) && rawScore >= 0 && rawScore <= 100 ? rawScore : null,
    passed: Number(report.passed) === 1 || report.passed === true,
    shadow_mode: Number(report.shadow_mode) === 1 || report.shadow_mode === true,
    profile: /^[a-z0-9_-]{1,64}$/i.test(String(report.profile || "")) ? String(report.profile) : "general",
    model_version: String(report.model_version || "").trim().slice(0, 64) || null,
    evaluated_at: String(report.evaluated_at || "").trim().slice(0, 64) || null,
    findings: normalizeCodes(rawFindings),
    recommendations: normalizeCodes(rawRecommendations),
    metrics: {
      total_turns: normalizeMetric("total_turns"),
      user_turns: normalizeMetric("user_turns"),
      ai_turns: normalizeMetric("ai_turns"),
      avg_ai_words_per_turn: normalizeMetric("avg_ai_words_per_turn", 1000),
      unanswered_user_questions: normalizeMetric("unanswered_user_questions"),
      courtesy_signals: normalizeMetric("courtesy_signals"),
      duration_seconds: normalizeMetric("duration_seconds"),
      threshold_score: normalizeMetric("threshold_score", 100),
      component_scores: componentScores,
    },
    attribution: {
      organization_id: organizationId,
      agent_id: call.customer_agent_id || null,
      agent_revision_id: call.customer_agent_version_id || null,
    },
  };
}

function customerAgentVersionEtag(agentId, versionNumber) {
  const version = Number(versionNumber);
  if (!Number.isSafeInteger(version) || version < 1) return null;
  return `"customer-agent:${encodeURIComponent(String(agentId))}:v${version}"`;
}

function parseCustomerAgentIfMatch(value, agentId) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return { ok: true, versionNumber: null };
  }
  const prefix = `"customer-agent:${encodeURIComponent(String(agentId))}:v`;
  const tag = String(value).trim();
  if (!tag.startsWith(prefix) || !tag.endsWith('"')) return { ok: false };
  const rawVersion = tag.slice(prefix.length, -1);
  if (!/^[1-9]\d*$/.test(rawVersion)) return { ok: false };
  const versionNumber = Number(rawVersion);
  if (!Number.isSafeInteger(versionNumber)) return { ok: false };
  return { ok: true, versionNumber };
}

function safeEqualHex(leftValue, rightValue) {
  const left = Buffer.from(String(leftValue || ""), "hex");
  const right = Buffer.from(String(rightValue || ""), "hex");
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function derivePasswordHash(password, saltHex) {
  const key = await scryptAsync(password, Buffer.from(saltHex, "hex"), PASSWORD_KEY_BYTES, PASSWORD_SCRYPT_OPTIONS);
  return key.toString("hex");
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: code,
    message,
    request_id: res.req?.requestId || null,
  });
}

function normalizeCustomerPublicUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return "";
    return url.toString().replace(/\/+$/, "");
  } catch (_error) {
    return "";
  }
}

function hashCustomerAuthToken(token) {
  return crypto.createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

function generateCustomerAuthToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function serializeUser(row) {
  return {
    id: row.user_id || row.id,
    email: row.email,
    display_name: row.display_name,
    status: row.user_status || row.status || "active",
    created_at: row.user_created_at || row.created_at || null,
  };
}

function serializeOrganization(row) {
  return {
    id: row.organization_id || row.id,
    name: row.organization_name || row.name,
    status: row.organization_status || row.status || "active",
    role: row.role || null,
    created_at: row.organization_created_at || row.created_at || null,
  };
}

function createCustomerAccountRouter(options = {}) {
  const router = express.Router();
  const getDatabase = typeof options.getDb === "function" ? options.getDb : () => options.db;
  const sessionSecret = String(options.sessionSecret || "").trim();
  const customerPublicUrl = normalizeCustomerPublicUrl(options.publicUrl);
  const sendCustomerEmail = typeof options.sendCustomerEmail === "function"
    ? options.sendCustomerEmail
    : null;
  const isCustomerEmailConfigured = typeof options.isCustomerEmailConfigured === "function"
    ? options.isCustomerEmailConfigured
    : () => Boolean(sendCustomerEmail);
  const registrationEnabled = options.registrationEnabled === true;
  const sessionTtlSeconds = Math.max(60, Math.floor(Number(options.sessionTtlSeconds) || 3600));
  const authLimiter = options.authLimiter || ((_req, _res, next) => next());
  const customerCallLimiter = options.customerCallLimiter || ((_req, _res, next) => next());
  const stagingCalls = options.stagingCalls && typeof options.stagingCalls === "object"
    ? options.stagingCalls
    : {};
  const validateCustomerProviderToolset = options.validateCustomerProviderToolset;
  const initiateCustomerCall = options.initiateCustomerCall;

  function rawDb() {
    return getSqlite(getDatabase());
  }

  const agentService = options.agentService || createAgentService({
    getDatabase,
    withTransaction: (callback) => withRegistrationTransaction(
      getDatabase(),
      rawDb(),
      callback,
    ),
  });
  const customerStagingCallService = options.customerStagingCallService ||
    createCustomerStagingCallService({
      getDatabase,
      getRawDatabase: rawDb,
      agentService,
      validateCustomerProviderToolset,
      initiateCustomerCall,
    });

  function requireSessionConfiguration(_req, res, next) {
    if (sessionSecret.length < 32) {
      return sendError(
        res,
        503,
        "customer_auth_unavailable",
        "Customer authentication is not configured",
      );
    }
    return next();
  }

  function issueSession(userId, organizationId, role, sessionVersion = 0) {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const jti = crypto.randomUUID();
    const token = createMiniAppSessionToken({
      typ: "customer_session",
      sub: `customer:${userId}`,
      customer_user_id: userId,
      organization_id: organizationId,
      role,
      session_version: Number(sessionVersion) || 0,
      jti,
    }, sessionSecret, { nowSeconds, ttlSeconds: sessionTtlSeconds });
    return {
      token_type: "Bearer",
      token,
      expires_in: sessionTtlSeconds,
      expires_at: nowSeconds + sessionTtlSeconds,
    };
  }

  async function loadMembership(db, userId, organizationId) {
    return queryOne(db, `
      SELECT
        u.id AS user_id, u.email, u.display_name, u.status AS user_status,
        u.created_at AS user_created_at, u.email_verified_at,
        u.session_version,
        o.id AS organization_id, o.name AS organization_name,
        o.status AS organization_status, o.created_at AS organization_created_at,
        m.role, m.status AS membership_status
      FROM customer_users u
      JOIN organization_memberships m ON m.user_id = u.id
      JOIN organizations o ON o.id = m.organization_id
      WHERE u.id = ? AND o.id = ?
    `, [userId, organizationId]);
  }

  async function requireCustomerSession(req, res, next) {
    if (sessionSecret.length < 32) {
      return sendError(res, 503, "customer_auth_unavailable", "Customer authentication is not configured");
    }
    const authorization = String(req.headers.authorization || "");
    const bearer = authorization.match(/^Bearer\s+(.+)$/i);
    const token = bearer?.[1]?.trim() || "";
    if (!token) return sendError(res, 401, "customer_auth_required", "Customer session token required");

    try {
      const claims = verifyMiniAppSessionToken(token, sessionSecret, { skewSeconds: 0 });
      const userId = normalizeText(claims.customer_user_id, 80);
      const organizationId = normalizeText(claims.organization_id, 80);
      const jti = normalizeText(claims.jti, 100);
      if (claims.typ !== "customer_session" || !userId || !organizationId || !jti) {
        return sendError(res, 401, "customer_session_invalid", "Customer session token is invalid");
      }
      const db = rawDb();
      if (!db) return sendError(res, 503, "customer_database_unavailable", "Customer account storage is unavailable");
      const revocation = await queryOne(db,
        "SELECT jti FROM customer_session_revocations WHERE jti = ? AND expires_at > ?",
        [jti, Math.floor(Date.now() / 1000)],
      );
      if (revocation) return sendError(res, 401, "customer_session_revoked", "Customer session has been revoked");
      const membership = await loadMembership(db, userId, organizationId);
      if (!membership || membership.membership_status !== "active") {
        return sendError(res, 403, "customer_membership_required", "Active workspace membership is required");
      }
      if (membership.user_status !== "active" || membership.organization_status !== "active") {
        return sendError(res, 403, "customer_account_suspended", "This account or workspace is suspended");
      }
      if (!membership.email_verified_at) {
        return sendError(res, 403, "customer_email_unverified", "Verify your email before using the customer workspace");
      }
      if (Number(claims.session_version || 0) !== Number(membership.session_version || 0)) {
        return sendError(res, 401, "customer_session_revoked", "Customer session is no longer valid");
      }
      req.customerSession = claims;
      req.customer = {
        userId,
        organizationId,
        role: membership.role,
        sessionVersion: Number(membership.session_version) || 0,
        user: serializeUser(membership),
        organization: serializeOrganization(membership),
      };
      return next();
    } catch (error) {
      if (error?.name === "MiniAppAuthError") {
        return sendError(res, 401, error.code || "customer_session_invalid", "Customer session is invalid or expired");
      }
      console.error("customer_session_validation_failed", {
        request_id: req.requestId || null,
        code: error?.code || "database_error",
      });
      return sendError(res, 500, "customer_session_validation_failed", "Unable to validate customer session");
    }
  }

  function requireOwner(req, res, next) {
    if (req.customer?.role !== "owner") {
      return sendError(res, 403, "customer_owner_required", "Workspace owner permission is required");
    }
    return next();
  }

  function requireCustomerEmailConfiguration(_req, res, next) {
    let emailReady = false;
    try {
      emailReady = isCustomerEmailConfigured() === true;
    } catch (_error) {
      emailReady = false;
    }
    if (!customerPublicUrl || !sendCustomerEmail || !emailReady) {
      return sendError(res, 503, "customer_email_unavailable", "Customer email delivery is not configured");
    }
    return next();
  }

  function buildCustomerAuthEmail(purpose, token) {
    const isVerification = purpose === "email_verification";
    const actionPath = isVerification ? "/customer/verify-email" : "/customer/reset-password";
    const actionUrl = `${customerPublicUrl}/#${actionPath}?token=${encodeURIComponent(token)}`;
    return {
      subject: isVerification ? "Verify your Voicednut account" : "Reset your Voicednut password",
      text: isVerification
        ? `Verify your Voicednut customer account by opening this link: ${actionUrl}\n\nThis link expires in 30 minutes and can be used once. If you did not create this account, you can ignore this email.`
        : `Reset your Voicednut password by opening this link: ${actionUrl}\n\nThis link expires in 30 minutes and can be used once. If you did not request this reset, you can ignore this email.`,
      is_marketing: false,
      metadata: { source: "customer_auth", purpose },
    };
  }

  async function queueCustomerAuthEmail(email, purpose, token) {
    const tokenHash = hashCustomerAuthToken(token);
    await sendCustomerEmail({ to: email, ...buildCustomerAuthEmail(purpose, token) }, {
      idempotencyKey: `customer-auth:${purpose}:${tokenHash}`,
    });
  }

  async function issueCustomerAuthToken(userId, purpose) {
    const token = generateCustomerAuthToken();
    const tokenHash = hashCustomerAuthToken(token);
    const database = getDatabase();
    const db = rawDb();
    if (!database || !db) throw new Error("customer_database_unavailable");
    const expiresAt = Math.floor(Date.now() / 1000) + 30 * 60;
    await withRegistrationTransaction(database, db, async (transactionDb) => {
      await execute(transactionDb, `
        UPDATE customer_auth_tokens
        SET consumed_at = CURRENT_TIMESTAMP
        WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL
      `, [userId, purpose]);
      await execute(transactionDb, `
        INSERT INTO customer_auth_tokens (token_hash, user_id, purpose, expires_at)
        VALUES (?, ?, ?, ?)
      `, [tokenHash, userId, purpose, expiresAt]);
    });
    return token;
  }

  async function consumeCustomerAuthToken(token, purpose, updateAccount) {
    const normalizedToken = typeof token === "string" ? token.trim() : "";
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(normalizedToken)) return null;
    const database = getDatabase();
    const db = rawDb();
    if (!database || !db) throw new Error("customer_database_unavailable");
    const tokenHash = hashCustomerAuthToken(normalizedToken);
    const nowSeconds = Math.floor(Date.now() / 1000);
    return withRegistrationTransaction(database, db, async (transactionDb) => {
      const record = await queryOne(transactionDb, `
        SELECT u.id, u.email, u.display_name, u.status, u.session_version
        FROM customer_auth_tokens t
        JOIN customer_users u ON u.id = t.user_id
        WHERE t.token_hash = ? AND t.purpose = ? AND t.consumed_at IS NULL
          AND t.expires_at > ? AND u.status = 'active'
        LIMIT 1
      `, [tokenHash, purpose, nowSeconds]);
      if (!record) return null;
      const consumed = await execute(transactionDb, `
        UPDATE customer_auth_tokens SET consumed_at = CURRENT_TIMESTAMP
        WHERE token_hash = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ?
      `, [tokenHash, purpose, nowSeconds]);
      if (consumed.changes !== 1) return null;
      await updateAccount(transactionDb, record);
      return record;
    });
  }

  router.post("/register", requireSessionConfiguration, authLimiter, (req, res, next) => {
    if (!registrationEnabled) {
      return sendError(res, 403, "customer_registration_disabled", "Customer registration is currently disabled");
    }
    return requireCustomerEmailConfiguration(req, res, next);
  }, async (req, res) => {
    if (!isPlainObject(req.body)) return sendError(res, 400, "validation_error", "A JSON request body is required");
    if (
      exceedsLength(req.body.email, 254) ||
      exceedsLength(req.body.display_name, 80) ||
      exceedsLength(req.body.organization_name, 100)
    ) return sendError(res, 400, "validation_error", "One or more registration fields exceed the allowed length");
    const email = normalizeText(req.body.email, 254).toLowerCase();
    const displayName = normalizeText(req.body.display_name, 80);
    const organizationName = normalizeText(req.body.organization_name, 100);
    const password = typeof req.body.password === "string" ? req.body.password : "";
    if (!EMAIL_RE.test(email)) return sendError(res, 400, "validation_error", "A valid email address is required");
    if (displayName.length < 2) return sendError(res, 400, "validation_error", "display_name must contain at least 2 characters");
    if (organizationName.length < 2) return sendError(res, 400, "validation_error", "organization_name must contain at least 2 characters");
    if (password.length < 12 || Buffer.byteLength(password, "utf8") > 256) {
      return sendError(res, 400, "validation_error", "password must be between 12 and 256 bytes");
    }

    const db = rawDb();
    if (!db) return sendError(res, 503, "customer_database_unavailable", "Customer account storage is unavailable");
    const userId = crypto.randomUUID();
    const organizationId = crypto.randomUUID();
    const salt = crypto.randomBytes(16).toString("hex");
    const verificationToken = generateCustomerAuthToken();
    const verificationTokenHash = hashCustomerAuthToken(verificationToken);
    try {
      const passwordHash = await derivePasswordHash(password, salt);
      const database = getDatabase();
      await withRegistrationTransaction(database, db, async (transactionDb) => {
        await execute(transactionDb, `
          INSERT INTO customer_users (id, email, display_name, password_hash, password_salt)
          VALUES (?, ?, ?, ?, ?)
        `, [userId, email, displayName, passwordHash, salt]);
        await execute(transactionDb, `
          INSERT INTO organizations (id, name, owner_user_id)
          VALUES (?, ?, ?)
        `, [organizationId, organizationName, userId]);
        await execute(transactionDb, `
          INSERT INTO organization_memberships (organization_id, user_id, role)
          VALUES (?, ?, 'owner')
        `, [organizationId, userId]);
        await execute(transactionDb, `
          INSERT INTO customer_auth_tokens (token_hash, user_id, purpose, expires_at)
          VALUES (?, ?, 'email_verification', ?)
        `, [verificationTokenHash, userId, Math.floor(Date.now() / 1000) + 30 * 60]);
      });
      await queueCustomerAuthEmail(email, "email_verification", verificationToken);
      return res.status(202).json({
        success: true,
        verification_required: true,
        message: "If the account can be created, a verification email will be sent.",
        request_id: req.requestId || null,
      });
    } catch (error) {
      if (String(error?.code || "").includes("CONSTRAINT") || /unique/i.test(String(error?.message || ""))) {
        return res.status(202).json({
          success: true,
          verification_required: true,
          message: "If the account can be created, a verification email will be sent.",
          request_id: req.requestId || null,
        });
      }
      console.error("customer_registration_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 503, "customer_registration_unavailable", "Unable to complete customer registration; you can request a verification email again");
    }
  });

  router.post("/email/verification/resend", requireSessionConfiguration, authLimiter, requireCustomerEmailConfiguration, async (req, res) => {
    if (!isPlainObject(req.body)) return sendError(res, 400, "validation_error", "A JSON request body is required");
    const email = normalizeText(req.body.email, 254).toLowerCase();
    if (exceedsLength(req.body.email, 254) || !EMAIL_RE.test(email)) {
      return sendError(res, 400, "validation_error", "A valid email address is required");
    }
    const genericResponse = () => res.status(202).json({
      success: true,
      message: "If the account needs verification, an email will be sent.",
      request_id: req.requestId || null,
    });
    try {
      const row = await queryOne(rawDb(), `
        SELECT id, email FROM customer_users
        WHERE email = ? AND status = 'active' AND email_verified_at IS NULL
      `, [email]);
      if (row) {
        const token = await issueCustomerAuthToken(row.id, "email_verification");
        await queueCustomerAuthEmail(row.email, "email_verification", token).catch((error) => {
          console.warn("customer_verification_email_queue_failed", {
            request_id: req.requestId || null,
            code: error?.code || "email_queue_failed",
          });
        });
      }
      return genericResponse();
    } catch (error) {
      console.error("customer_verification_resend_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 503, "customer_email_unavailable", "Customer email delivery is temporarily unavailable");
    }
  });

  router.post("/email/verify", requireSessionConfiguration, authLimiter, async (req, res) => {
    if (!isPlainObject(req.body)) return sendError(res, 400, "validation_error", "A JSON request body is required");
    try {
      const account = await consumeCustomerAuthToken(req.body.token, "email_verification", async (transactionDb, record) => {
        await execute(transactionDb, `
          UPDATE customer_users SET email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP),
            session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `, [record.id]);
      });
      if (!account) return sendError(res, 400, "customer_verification_token_invalid", "Verification link is invalid or expired");
      const membership = await queryOne(rawDb(), `
        SELECT o.id AS organization_id, o.name AS organization_name, o.status AS organization_status,
          o.created_at AS organization_created_at, m.role, m.status AS membership_status
        FROM organization_memberships m JOIN organizations o ON o.id = m.organization_id
        WHERE m.user_id = ? AND m.status = 'active' AND o.status = 'active'
        ORDER BY m.created_at ASC LIMIT 1
      `, [account.id]);
      if (!membership) return sendError(res, 403, "customer_membership_required", "No active workspace membership is available");
      const session = issueSession(account.id, membership.organization_id, membership.role, Number(account.session_version || 0) + 1);
      return res.json({
        success: true,
        ...session,
        user: { id: account.id, email: account.email, display_name: account.display_name, status: account.status },
        organization: serializeOrganization(membership),
        request_id: req.requestId || null,
      });
    } catch (error) {
      console.error("customer_email_verification_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 503, "customer_verification_unavailable", "Unable to verify the customer account");
    }
  });

  router.post("/password/forgot", requireSessionConfiguration, authLimiter, requireCustomerEmailConfiguration, async (req, res) => {
    if (!isPlainObject(req.body)) return sendError(res, 400, "validation_error", "A JSON request body is required");
    const email = normalizeText(req.body.email, 254).toLowerCase();
    if (exceedsLength(req.body.email, 254) || !EMAIL_RE.test(email)) {
      return sendError(res, 400, "validation_error", "A valid email address is required");
    }
    const genericResponse = () => res.status(202).json({
      success: true,
      message: "If a verified account matches that email, password reset instructions will be sent.",
      request_id: req.requestId || null,
    });
    try {
      const row = await queryOne(rawDb(), `
        SELECT id, email FROM customer_users
        WHERE email = ? AND status = 'active' AND email_verified_at IS NOT NULL
      `, [email]);
      if (row) {
        const token = await issueCustomerAuthToken(row.id, "password_reset");
        await queueCustomerAuthEmail(row.email, "password_reset", token).catch((error) => {
          console.warn("customer_password_reset_email_queue_failed", {
            request_id: req.requestId || null,
            code: error?.code || "email_queue_failed",
          });
        });
      }
      return genericResponse();
    } catch (error) {
      console.error("customer_password_reset_request_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 503, "customer_email_unavailable", "Customer email delivery is temporarily unavailable");
    }
  });

  router.post("/password/reset", requireSessionConfiguration, authLimiter, async (req, res) => {
    if (!isPlainObject(req.body)) return sendError(res, 400, "validation_error", "A JSON request body is required");
    const password = typeof req.body.password === "string" ? req.body.password : "";
    if (password.length < 12 || Buffer.byteLength(password, "utf8") > 256) {
      return sendError(res, 400, "validation_error", "password must be between 12 and 256 bytes");
    }
    const salt = crypto.randomBytes(16).toString("hex");
    try {
      const passwordHash = await derivePasswordHash(password, salt);
      const account = await consumeCustomerAuthToken(req.body.token, "password_reset", async (transactionDb, record) => {
        await execute(transactionDb, `
          UPDATE customer_users SET password_hash = ?, password_salt = ?,
            session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `, [passwordHash, salt, record.id]);
      });
      if (!account) return sendError(res, 400, "customer_reset_token_invalid", "Password reset link is invalid or expired");
      return res.json({ success: true, message: "Password updated. Sign in with your new password.", request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_password_reset_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 503, "customer_password_reset_unavailable", "Unable to reset the customer password");
    }
  });

  router.post("/login", requireSessionConfiguration, authLimiter, async (req, res) => {
    if (!isPlainObject(req.body)) return sendError(res, 400, "validation_error", "A JSON request body is required");
    const email = normalizeText(req.body.email, 254).toLowerCase();
    const password = typeof req.body.password === "string" ? req.body.password : "";
    if (!password || Buffer.byteLength(password, "utf8") > 256 || exceedsLength(req.body.email, 254) || !EMAIL_RE.test(email)) {
      return sendError(res, 401, "customer_credentials_invalid", "Email or password is incorrect");
    }
    const db = rawDb();
    if (!db) return sendError(res, 503, "customer_database_unavailable", "Customer account storage is unavailable");
    try {
      const row = await queryOne(db, `
        SELECT id, email, display_name, password_hash, password_salt, status,
          email_verified_at, session_version
        FROM customer_users WHERE email = ?
      `, [email]);
      const salt = row?.password_salt || DUMMY_SALT;
      const expectedHash = row?.password_hash || DUMMY_HASH;
      const actualHash = await derivePasswordHash(password, salt);
      const passwordMatches = safeEqualHex(actualHash, expectedHash);
      if (!row || !passwordMatches) {
        return sendError(res, 401, "customer_credentials_invalid", "Email or password is incorrect");
      }
      if (row.status !== "active") {
        return sendError(res, 403, "customer_account_suspended", "This account is suspended");
      }
      if (!row.email_verified_at) {
        return sendError(res, 403, "customer_email_unverified", "Verify your email before signing in");
      }
      const memberships = await queryAll(db, `
        SELECT o.id AS organization_id, o.name AS organization_name,
          o.status AS organization_status, o.created_at AS organization_created_at,
          m.role, m.status AS membership_status
        FROM organization_memberships m
        JOIN organizations o ON o.id = m.organization_id
        WHERE m.user_id = ? AND m.status = 'active' AND o.status = 'active'
        ORDER BY m.created_at ASC, o.id ASC
      `, [row.id]);
      const requestedOrganizationId = normalizeText(req.body.organization_id, 80);
      const membership = requestedOrganizationId
        ? memberships.find((entry) => entry.organization_id === requestedOrganizationId)
        : memberships[0];
      if (!membership) return sendError(res, 403, "customer_membership_required", "No active workspace membership is available");
      const session = issueSession(row.id, membership.organization_id, membership.role, row.session_version);
      return res.json({
        success: true,
        ...session,
        user: { id: row.id, email: row.email, display_name: row.display_name, status: row.status },
        organization: serializeOrganization(membership),
        memberships: memberships.map(serializeOrganization),
        request_id: req.requestId || null,
      });
    } catch (error) {
      console.error("customer_login_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_login_failed", "Unable to sign in");
    }
  });

  router.use(requireCustomerSession);

  router.post("/logout", async (req, res) => {
    const expiresAt = Number(req.customerSession?.exp);
    const jti = normalizeText(req.customerSession?.jti, 100);
    if (jti && Number.isFinite(expiresAt)) {
      try {
        const db = rawDb();
        await execute(db, "DELETE FROM customer_session_revocations WHERE expires_at <= ?", [Math.floor(Date.now() / 1000)]);
        await execute(db, `
          INSERT OR REPLACE INTO customer_session_revocations (jti, expires_at)
          VALUES (?, ?)
        `, [jti, Math.floor(expiresAt)]);
      } catch (error) {
        console.error("customer_logout_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
        return sendError(res, 500, "customer_logout_failed", "Unable to end customer session");
      }
    }
    return res.json({ success: true, revoked: Boolean(jti), request_id: req.requestId || null });
  });

  router.get("/me", async (req, res) => {
    try {
      const db = rawDb();
      const memberships = await queryAll(db, `
        SELECT o.id AS organization_id, o.name AS organization_name,
          o.status AS organization_status, o.created_at AS organization_created_at,
          m.role, m.status AS membership_status
        FROM organization_memberships m
        JOIN organizations o ON o.id = m.organization_id
        WHERE m.user_id = ? AND m.status = 'active' AND o.status = 'active'
        ORDER BY m.created_at ASC, o.id ASC
      `, [req.customer.userId]);
      return res.json({
        success: true,
        user: req.customer.user,
        organization: req.customer.organization,
        memberships: memberships.map(serializeOrganization),
        features: {
          staging_test_calls_available: stagingCalls.enabled === true &&
            req.customer.role === "owner" &&
            typeof validateCustomerProviderToolset === "function" &&
            typeof initiateCustomerCall === "function",
        },
        request_id: req.requestId || null,
      });
    } catch (error) {
      console.error("customer_profile_load_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_profile_load_failed", "Unable to load customer profile");
    }
  });

  router.patch("/me", async (req, res) => {
    if (exceedsLength(req.body?.display_name, 80)) {
      return sendError(res, 400, "validation_error", "display_name must contain 2 to 80 characters");
    }
    const displayName = normalizeText(req.body?.display_name, 80);
    if (!isPlainObject(req.body) || displayName.length < 2) {
      return sendError(res, 400, "validation_error", "display_name must contain 2 to 80 characters");
    }
    try {
      await execute(rawDb(), `
        UPDATE customer_users SET display_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
      `, [displayName, req.customer.userId]);
      const user = await queryOne(rawDb(), "SELECT id, email, display_name, status, created_at FROM customer_users WHERE id = ?", [req.customer.userId]);
      return res.json({ success: true, user: serializeUser(user), request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_profile_update_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_profile_update_failed", "Unable to update customer profile");
    }
  });

  router.get("/organization", async (req, res) => {
    return res.json({ success: true, organization: req.customer.organization, request_id: req.requestId || null });
  });

  router.patch("/organization", requireOwner, async (req, res) => {
    if (exceedsLength(req.body?.name, 100)) {
      return sendError(res, 400, "validation_error", "name must contain 2 to 100 characters");
    }
    const name = normalizeText(req.body?.name, 100);
    if (!isPlainObject(req.body) || name.length < 2) {
      return sendError(res, 400, "validation_error", "name must contain 2 to 100 characters");
    }
    try {
      await execute(rawDb(), `
        UPDATE organizations SET name = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'active'
      `, [name, req.customer.organizationId]);
      const row = await queryOne(rawDb(), `
        SELECT id AS organization_id, name AS organization_name, status AS organization_status,
          created_at AS organization_created_at, ? AS role
        FROM organizations WHERE id = ?
      `, [req.customer.role, req.customer.organizationId]);
      return res.json({ success: true, organization: serializeOrganization(row), request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_organization_update_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_organization_update_failed", "Unable to update workspace");
    }
  });

  router.get("/organization/members", async (req, res) => {
    try {
      const members = await queryAll(rawDb(), `
        SELECT u.id, u.email, u.display_name, u.status, m.role, m.created_at
        FROM organization_memberships m
        JOIN customer_users u ON u.id = m.user_id
        WHERE m.organization_id = ? AND m.status = 'active'
        ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.created_at ASC
      `, [req.customer.organizationId]);
      return res.json({ success: true, members, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_members_load_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_members_load_failed", "Unable to load workspace members");
    }
  });

  router.post("/organization/members", requireOwner, async (req, res) => {
    if (exceedsLength(req.body?.email, 254)) {
      return sendError(res, 400, "validation_error", "A valid member email address is required");
    }
    const email = normalizeText(req.body?.email, 254).toLowerCase();
    if (!isPlainObject(req.body) || !EMAIL_RE.test(email)) {
      return sendError(res, 400, "validation_error", "A valid member email address is required");
    }
    try {
      const db = rawDb();
      const member = await queryOne(db,
        "SELECT id, email, display_name, status FROM customer_users WHERE email = ?",
        [email],
      );
      if (!member || member.status !== "active") {
        return sendError(res, 404, "customer_member_not_found", "An active customer account with that email was not found");
      }
      if (member.id === req.customer.userId) {
        return sendError(res, 400, "customer_member_invalid", "The workspace owner is already a member");
      }
      await execute(db, `
        INSERT INTO organization_memberships (organization_id, user_id, role)
        VALUES (?, ?, 'member')
      `, [req.customer.organizationId, member.id]);
      return res.status(201).json({
        success: true,
        member: { ...member, role: "member" },
        request_id: req.requestId || null,
      });
    } catch (error) {
      if (String(error?.code || "").includes("CONSTRAINT") || /unique/i.test(String(error?.message || ""))) {
        return sendError(res, 409, "customer_member_exists", "That account is already a workspace member");
      }
      console.error("customer_member_add_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_member_add_failed", "Unable to add workspace member");
    }
  });

  router.post("/workspace/switch", async (req, res) => {
    const organizationId = normalizeText(req.body?.organization_id, 80);
    if (!organizationId) return sendError(res, 400, "validation_error", "organization_id is required");
    try {
      const membership = await loadMembership(rawDb(), req.customer.userId, organizationId);
      if (!membership || membership.membership_status !== "active" || membership.organization_status !== "active") {
        return sendError(res, 403, "customer_membership_required", "Active workspace membership is required");
      }
      const session = issueSession(req.customer.userId, organizationId, membership.role, req.customer.sessionVersion);
      return res.json({
        success: true,
        ...session,
        organization: serializeOrganization(membership),
        request_id: req.requestId || null,
      });
    } catch (error) {
      console.error("customer_workspace_switch_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_workspace_switch_failed", "Unable to switch workspace");
    }
  });

  router.get("/agents", async (req, res) => {
    try {
      const agents = await agentService.list({
        organizationId: req.customer.organizationId,
      });
      return res.json({ success: true, agents, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_agents_load_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agents_load_failed", "Unable to load workspace agents");
    }
  });

  router.post("/agents", async (req, res) => {
    const validation = agentService.validateConfiguration(req.body);
    if (!validation.ok) return sendError(res, 400, validation.code, validation.message);
    try {
      const agent = await agentService.create({
        organizationId: req.customer.organizationId,
        userId: req.customer.userId,
        values: validation.values,
      });
      return res.status(201).json({ success: true, agent, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_agent_create_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agent_create_failed", "Unable to create workspace agent");
    }
  });

  router.post("/agents/:agentId/clone", async (req, res) => {
    if (req.body !== undefined && (!isPlainObject(req.body) || Object.keys(req.body).length !== 0)) {
      return sendError(res, 400, "validation_error", "Cloning does not accept configuration fields");
    }
    try {
      const agent = await agentService.clone({
        agentId: req.params.agentId,
        organizationId: req.customer.organizationId,
        userId: req.customer.userId,
      });
      if (!agent) return sendError(res, 404, "customer_agent_not_found", "Agent not found");
      const etag = customerAgentVersionEtag(agent.id, agent.version_number);
      if (etag) res.set("ETag", etag);
      return res.status(201).json({ success: true, agent, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_agent_clone_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agent_clone_failed", "Unable to clone agent");
    }
  });

  router.get("/agents/:agentId", async (req, res) => {
    try {
      const agent = await agentService.get({
        agentId: req.params.agentId,
        organizationId: req.customer.organizationId,
      });
      if (!agent) return sendError(res, 404, "customer_agent_not_found", "Agent not found");
      const etag = customerAgentVersionEtag(agent.id, agent.version_number);
      if (etag) res.set("ETag", etag);
      return res.json({ success: true, agent, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_agent_load_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agent_load_failed", "Unable to load agent");
    }
  });

  router.patch("/agents/:agentId", async (req, res) => {
    const validation = agentService.validateConfiguration(req.body, { partial: true });
    if (!validation.ok) return sendError(res, 400, validation.code, validation.message);
    const precondition = parseCustomerAgentIfMatch(req.get("If-Match"), req.params.agentId);
    if (!precondition.ok) {
      return sendError(res, 400, "invalid_agent_version", "If-Match must contain the current customer-agent ETag");
    }
    try {
      const updateResult = await agentService.update({
        agentId: req.params.agentId,
        organizationId: req.customer.organizationId,
        userId: req.customer.userId,
        values: validation.values,
        expectedVersionNumber: precondition.versionNumber,
      });
      if (!updateResult.agent) {
        if (!updateResult.exists) return sendError(res, 404, "customer_agent_not_found", "Agent not found");
        if (updateResult.conflict) {
          return res.status(409).json({
            success: false,
            error: "customer_agent_version_conflict",
            message: "This agent changed since it was loaded. Reload it and reapply your changes.",
            current_version_number: updateResult.currentVersionNumber,
            request_id: req.requestId || null,
          });
        }
        if (updateResult.preconditionRequired) {
          return res.status(428).json({
            success: false,
            error: "agent_version_precondition_required",
            message: "Reload this agent and send its current ETag in the If-Match header before updating it.",
            current_version_number: updateResult.currentVersionNumber,
            request_id: req.requestId || null,
          });
        }
        if (updateResult.invalidExpectedVersion) {
          return sendError(res, 400, "invalid_agent_version", "A positive expected agent version is required");
        }
        return sendError(res, 400, "agent_configuration_too_large", updateResult.message);
      }
      const etag = customerAgentVersionEtag(updateResult.agent.id, updateResult.agent.version_number);
      if (etag) res.set("ETag", etag);
      return res.json({ success: true, agent: updateResult.agent, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_agent_update_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agent_update_failed", "Unable to update agent");
    }
  });

  router.get("/agents/:agentId/versions", async (req, res) => {
    try {
      const versions = await agentService.listVersions({
        agentId: req.params.agentId,
        organizationId: req.customer.organizationId,
      });
      if (!versions) return sendError(res, 404, "customer_agent_not_found", "Agent not found");
      return res.json({ success: true, versions, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_agent_versions_load_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agent_versions_load_failed", "Unable to load agent versions");
    }
  });

  router.post("/agents/:agentId/versions/compare", async (req, res) => {
    if (!isPlainObject(req.body) || Object.keys(req.body).length !== 2 ||
        !Number.isSafeInteger(req.body.from_version) || req.body.from_version < 1 ||
        !Number.isSafeInteger(req.body.to_version) || req.body.to_version < 1) {
      return sendError(res, 400, "validation_error", "Two positive version numbers are required");
    }
    try {
      const comparison = await agentService.compareRevisions({
        agentId: req.params.agentId,
        organizationId: req.customer.organizationId,
        fromVersion: req.body.from_version,
        toVersion: req.body.to_version,
      });
      if (!comparison) return sendError(res, 404, "customer_agent_version_not_found", "Agent or version not found");
      return res.json({ success: true, comparison, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_agent_revision_compare_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agent_revision_compare_failed", "Unable to compare agent revisions");
    }
  });

  router.post("/agents/:agentId/validate", async (req, res) => {
    const body = req.body === undefined ? {} : req.body;
    if (!isPlainObject(body) || Object.keys(body).some((key) => key !== "version") ||
        (Object.hasOwn(body, "version") && (!Number.isSafeInteger(body.version) || body.version < 1))) {
      return sendError(res, 400, "validation_error", "Provide no fields or one positive immutable version number");
    }
    try {
      const validation = await agentService.validateRevision({
        agentId: req.params.agentId,
        organizationId: req.customer.organizationId,
        versionNumber: body.version ?? null,
      });
      if (!validation) return sendError(res, 404, "customer_agent_version_not_found", "Agent or version not found");
      return res.status(validation.valid ? 200 : 422).json({
        success: validation.valid,
        validation,
        request_id: req.requestId || null,
      });
    } catch (error) {
      console.error("customer_agent_validation_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agent_validation_failed", "Unable to validate agent revision");
    }
  });

  router.post("/agents/:agentId/publish", requireOwner, async (req, res) => {
    if (!isPlainObject(req.body) || Object.keys(req.body).length !== 0) {
      return sendError(res, 400, "validation_error", "Publishing does not accept configuration fields");
    }
    try {
      const result = await agentService.publish({
        agentId: req.params.agentId,
        organizationId: req.customer.organizationId,
        userId: req.customer.userId,
      });
      if (result.error === "customer_agent_revision_invalid") {
        return res.status(422).json({
          success: false,
          error: result.error,
          message: "The latest saved agent revision does not pass configuration validation",
          validation: result.validation,
          request_id: req.requestId || null,
        });
      }
      if (result.error) return sendError(res, 404, result.error, "Agent not found");
      return res.json({ success: true, ...result, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_agent_publish_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agent_publish_failed", "Unable to publish agent configuration");
    }
  });

  router.post("/agents/:agentId/rollback", requireOwner, async (req, res) => {
    if (!isPlainObject(req.body) || Object.keys(req.body).length !== 1 ||
        !Number.isSafeInteger(req.body.version) || req.body.version < 1) {
      return sendError(res, 400, "validation_error", "A positive version number is required");
    }
    try {
      const result = await agentService.rollback({
        agentId: req.params.agentId,
        organizationId: req.customer.organizationId,
        userId: req.customer.userId,
        versionNumber: req.body.version,
      });
      if (result.error) return sendError(res, 404, result.error, result.error === "customer_agent_not_found" ? "Agent not found" : "Agent version not found");
      return res.json({ success: true, ...result, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_agent_rollback_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agent_rollback_failed", "Unable to roll back agent configuration");
    }
  });

  router.delete("/agents/:agentId", async (req, res) => {
    try {
      const archived = await agentService.archive({
        agentId: req.params.agentId,
        organizationId: req.customer.organizationId,
      });
      if (!archived) return sendError(res, 404, "customer_agent_not_found", "Agent not found");
      return res.json({ success: true, archived: true, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_agent_archive_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_agent_archive_failed", "Unable to archive agent");
    }
  });

  router.post("/agents/:agentId/test-call", requireOwner, customerCallLimiter, async (req, res) => {
    if (
      stagingCalls.enabled !== true ||
      typeof validateCustomerProviderToolset !== "function" ||
      typeof initiateCustomerCall !== "function"
    ) {
      return sendError(res, 404, "customer_staging_calls_unavailable", "Staging test calls are not available");
    }
    if (!isPlainObject(req.body)) {
      return sendError(res, 400, "validation_error", "A JSON request body is required");
    }
    const unsupportedFields = Object.keys(req.body).filter((field) => field !== "number");
    if (unsupportedFields.length) {
      return sendError(res, 400, "validation_error", "Only the approved staging destination may be provided");
    }
    const number = typeof req.body.number === "string" ? req.body.number.trim() : "";
    const allowedNumbers = Array.isArray(stagingCalls.allowedNumbers)
      ? stagingCalls.allowedNumbers.filter((entry) => typeof entry === "string")
      : [];
    if (!/^\+[1-9]\d{1,14}$/.test(number) || !allowedNumbers.includes(number)) {
      return sendError(res, 400, "customer_staging_destination_not_allowed", "Use an operator-approved staging test destination");
    }
    const idempotencyKey = String(req.get("Idempotency-Key") || "").trim();
    if (!/^[A-Za-z0-9._:-]{12,128}$/.test(idempotencyKey)) {
      return sendError(res, 400, "idempotency_key_required", "A 12 to 128 character Idempotency-Key header is required");
    }

    const dailyLimit = Number(stagingCalls.dailyLimit);
    if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 20) {
      return sendError(res, 503, "customer_staging_calls_unavailable", "Staging test-call limits are not configured");
    }

    try {
      const outcome = await customerStagingCallService.start({
        organizationId: req.customer.organizationId,
        userId: req.customer.userId,
        agentId: req.params.agentId,
        number,
        idempotencyKey,
        dailyLimit,
        requestId: req.requestId || null,
      });
      return res.status(outcome.status).json(outcome.body);
    } catch (error) {
      console.error("customer_staging_call_service_failed", {
        request_id: req.requestId || null,
        code: error?.code || "customer_staging_call_failed",
      });
      return sendError(
        res,
        500,
        "customer_staging_call_failed",
        "Unable to process the staging test call",
      );
    }
  });

  router.get("/calls", async (req, res) => {
    const requestedLimit = Number(req.query.limit);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(100, Math.floor(requestedLimit))) : 50;
    try {
      const calls = await queryAll(rawDb(), `
        SELECT c.call_sid, c.phone_number, c.status, c.direction, c.created_at,
          c.started_at, c.ended_at, c.duration, c.call_summary,
          c.customer_agent_id, c.customer_agent_version_id, a.name AS agent_name
        FROM calls c
        LEFT JOIN customer_agents a
          ON a.id = c.customer_agent_id AND a.organization_id = c.organization_id
        WHERE c.organization_id = ?
        ORDER BY c.created_at DESC, c.id DESC
        LIMIT ?
      `, [req.customer.organizationId, limit]);
      return res.json({ success: true, calls, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_calls_load_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_calls_load_failed", "Unable to load workspace calls");
    }
  });

  router.get("/calls/:callSid", async (req, res) => {
    try {
      const call = await queryOne(rawDb(), `
        SELECT c.call_sid, c.phone_number, c.status, c.direction, c.created_at,
          c.started_at, c.ended_at, c.duration, c.call_summary,
          c.customer_agent_id, c.customer_agent_version_id, a.name AS agent_name,
          q.status AS qa_status, q.score AS qa_score, q.passed AS qa_passed,
          q.shadow_mode AS qa_shadow_mode, q.profile AS qa_profile,
          q.model_version AS qa_model_version, q.evaluated_at AS qa_evaluated_at,
          q.findings AS qa_findings, q.metrics AS qa_metrics,
          q.recommendations AS qa_recommendations
        FROM calls c
        LEFT JOIN customer_agents a
          ON a.id = c.customer_agent_id AND a.organization_id = c.organization_id
        LEFT JOIN call_quality_reports q ON q.call_sid = c.call_sid
        WHERE c.call_sid = ? AND c.organization_id = ?
      `, [req.params.callSid, req.customer.organizationId]);
      if (!call) return sendError(res, 404, "customer_call_not_found", "Call not found");
      const qa = call.qa_status
        ? sanitizeCustomerCallQualityReport({
          status: call.qa_status,
          score: call.qa_score,
          passed: call.qa_passed,
          shadow_mode: call.qa_shadow_mode,
          profile: call.qa_profile,
          model_version: call.qa_model_version,
          evaluated_at: call.qa_evaluated_at,
          findings: call.qa_findings,
          metrics: call.qa_metrics,
          recommendations: call.qa_recommendations,
        }, call, req.customer.organizationId)
        : null;
      const callDetails = { ...call };
      for (const field of [
        "qa_status", "qa_score", "qa_passed", "qa_shadow_mode", "qa_profile",
        "qa_model_version", "qa_evaluated_at", "qa_findings", "qa_metrics",
        "qa_recommendations",
      ]) delete callDetails[field];
      return res.json({ success: true, call: { ...callDetails, qa }, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_call_load_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_call_load_failed", "Unable to load call");
    }
  });

  router.get("/calls/:callSid/transcript", async (req, res) => {
    try {
      const call = await queryOne(rawDb(),
        "SELECT call_sid FROM calls WHERE call_sid = ? AND organization_id = ?",
        [req.params.callSid, req.customer.organizationId],
      );
      if (!call) return sendError(res, 404, "customer_call_not_found", "Call not found");
      const turns = await queryAll(rawDb(), `
        SELECT t.id, t.speaker, t.message, t.interaction_count, t.timestamp
        FROM call_transcripts t
        JOIN calls c ON c.call_sid = t.call_sid
        WHERE t.call_sid = ? AND c.organization_id = ?
        ORDER BY t.id ASC
      `, [req.params.callSid, req.customer.organizationId]);
      return res.json({ success: true, call_sid: call.call_sid, transcript: turns, request_id: req.requestId || null });
    } catch (error) {
      console.error("customer_transcript_load_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_transcript_load_failed", "Unable to load call transcript");
    }
  });

  router.get("/calls/:callSid/recording", async (req, res) => {
    try {
      const call = await queryOne(rawDb(),
        "SELECT call_sid FROM calls WHERE call_sid = ? AND organization_id = ?",
        [req.params.callSid, req.customer.organizationId],
      );
      if (!call) return sendError(res, 404, "customer_call_not_found", "Call not found");
      const row = await queryOne(rawDb(), `
        SELECT data FROM call_states
        WHERE call_sid = ? AND state = 'speko_call_recording'
        ORDER BY timestamp DESC, id DESC LIMIT 1
      `, [req.params.callSid]);
      let data = {};
      try { data = row?.data ? JSON.parse(row.data) : {}; } catch { data = {}; }
      const allowedStatuses = new Set(["pending", "processing", "ready", "failed"]);
      const status = String(data.status || "").toLowerCase();
      return res.json({
        success: true,
        recording: {
          status: allowedStatuses.has(status) ? status : "not_recorded",
          available: data.recording_url_available === true,
          duration_ms: Number.isFinite(Number(data.duration_ms)) ? Math.min(14400000, Math.max(0, Number(data.duration_ms))) : null,
        },
        request_id: req.requestId || null,
      });
    } catch (error) {
      console.error("customer_recording_metadata_load_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_recording_metadata_load_failed", "Unable to load recording metadata");
    }
  });

  router.get("/usage", async (req, res) => {
    try {
      const usage = await queryOne(rawDb(), `
        SELECT
          (SELECT COUNT(*) FROM calls WHERE organization_id = ?) +
            (SELECT COUNT(*) FROM customer_call_usage u
              WHERE u.organization_id = ? AND NOT EXISTS (
                SELECT 1 FROM calls c WHERE c.call_sid = u.call_sid
              )) AS total_calls,
          (SELECT COUNT(*) FROM calls WHERE organization_id = ? AND status = 'completed') +
            (SELECT COUNT(*) FROM customer_call_usage u
              WHERE u.organization_id = ? AND u.status = 'completed' AND NOT EXISTS (
                SELECT 1 FROM calls c WHERE c.call_sid = u.call_sid
              )) AS completed_calls,
          COALESCE((SELECT SUM(duration) FROM calls WHERE organization_id = ?), 0) +
            COALESCE((SELECT SUM(u.duration_seconds) FROM customer_call_usage u
              WHERE u.organization_id = ? AND NOT EXISTS (
                SELECT 1 FROM calls c WHERE c.call_sid = u.call_sid
              )), 0) AS total_duration_seconds
      `, [
        req.customer.organizationId,
        req.customer.organizationId,
        req.customer.organizationId,
        req.customer.organizationId,
        req.customer.organizationId,
        req.customer.organizationId,
      ]);
      const byAgentVersion = await queryAll(rawDb(), `
        SELECT activity.agent_id, a.name AS agent_name,
          activity.version_id AS agent_version_id, v.version_number,
          SUM(activity.total_calls) AS total_calls,
          SUM(activity.completed_calls) AS completed_calls,
          SUM(activity.total_duration_seconds) AS total_duration_seconds
        FROM (
          SELECT c.customer_agent_id AS agent_id,
            c.customer_agent_version_id AS version_id,
            COUNT(*) AS total_calls,
            SUM(CASE WHEN c.status = 'completed' THEN 1 ELSE 0 END) AS completed_calls,
            COALESCE(SUM(c.duration), 0) AS total_duration_seconds
          FROM calls c
          WHERE c.organization_id = ? AND c.customer_agent_id IS NOT NULL
          GROUP BY c.customer_agent_id, c.customer_agent_version_id
          UNION ALL
          SELECT u.customer_agent_id AS agent_id,
            u.customer_agent_version_id AS version_id,
            COUNT(*) AS total_calls,
            SUM(CASE WHEN u.status = 'completed' THEN 1 ELSE 0 END) AS completed_calls,
            COALESCE(SUM(u.duration_seconds), 0) AS total_duration_seconds
          FROM customer_call_usage u
          WHERE u.organization_id = ? AND NOT EXISTS (
            SELECT 1 FROM calls c WHERE c.call_sid = u.call_sid
          )
          GROUP BY u.customer_agent_id, u.customer_agent_version_id
        ) activity
        LEFT JOIN customer_agents a
          ON a.id = activity.agent_id AND a.organization_id = ?
        LEFT JOIN customer_agent_versions v
          ON v.id = activity.version_id AND v.agent_id = activity.agent_id
          AND v.organization_id = ?
        GROUP BY activity.agent_id, activity.version_id
        ORDER BY a.name COLLATE NOCASE, v.version_number, activity.agent_id, activity.version_id
      `, [
        req.customer.organizationId,
        req.customer.organizationId,
        req.customer.organizationId,
        req.customer.organizationId,
      ]);
      return res.json({
        success: true,
        usage: {
          total_calls: Number(usage?.total_calls || 0),
          completed_calls: Number(usage?.completed_calls || 0),
          total_duration_seconds: Number(usage?.total_duration_seconds || 0),
          by_agent_version: byAgentVersion.map((entry) => ({
            agent_id: entry.agent_id,
            agent_name: entry.agent_name || null,
            agent_version_id: entry.agent_version_id || null,
            version_number: entry.version_number === null || entry.version_number === undefined
              ? null
              : Number(entry.version_number),
            total_calls: Number(entry.total_calls || 0),
            completed_calls: Number(entry.completed_calls || 0),
            total_duration_seconds: Number(entry.total_duration_seconds || 0),
          })),
        },
        request_id: req.requestId || null,
      });
    } catch (error) {
      console.error("customer_usage_load_failed", { request_id: req.requestId || null, code: error?.code || "database_error" });
      return sendError(res, 500, "customer_usage_load_failed", "Unable to load workspace usage");
    }
  });

  return router;
}

module.exports = { createCustomerAccountRouter };
