"use strict";

const crypto = require("node:crypto");

function createDatabaseRateLimiter(options = {}) {
  const scope = String(options.scope || "customer").trim();
  const limit = Number(options.limit);
  const windowMs = Number(options.windowMs);
  const keySecret = String(options.keySecret || "");
  const getDatabase = options.getDatabase;
  const now = typeof options.now === "function" ? options.now : Date.now;

  if (
    !/^[a-z0-9:_-]{1,80}$/i.test(scope) ||
    !Number.isInteger(limit) || limit < 1 || limit > 100000 ||
    !Number.isInteger(windowMs) || windowMs < 1000 || windowMs > 31 * 24 * 60 * 60 * 1000
  ) {
    throw new Error("customer_rate_limit_configuration_invalid");
  }

  function sendUnavailable(req, res) {
    return res.status(503).json({
      success: false,
      error: "customer_rate_limit_unavailable",
      request_id: req.requestId || null,
    });
  }

  return async function databaseRateLimitMiddleware(req, res, next) {
    if (keySecret.length < 32 || typeof getDatabase !== "function") {
      return sendUnavailable(req, res);
    }

    const ipAddress = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 128);
    const actorKey = crypto.createHmac("sha256", keySecret)
      .update(ipAddress, "utf8")
      .digest("hex");
    const nowMs = Number(now());
    if (!Number.isFinite(nowMs)) return sendUnavailable(req, res);

    let result;
    try {
      const database = getDatabase();
      if (typeof database?.checkAndConsumeOutboundRateLimit !== "function") {
        return sendUnavailable(req, res);
      }
      result = await database.checkAndConsumeOutboundRateLimit({
        scope,
        key: actorKey,
        limit,
        windowMs,
        nowMs,
      });
    } catch (_error) {
      return sendUnavailable(req, res);
    }

    const retryAfterMs = Math.max(0, Number(result?.retryAfterMs) || 0);
    const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    const remaining = Math.max(0, limit - Math.max(0, Number(result?.count) || 0));
    const windowStart = Number(result?.windowStart);
    const resetMs = Number.isFinite(windowStart)
      ? windowStart + windowMs - nowMs
      : windowMs;
    const resetSeconds = Math.max(1, Math.ceil(Math.max(0, resetMs) / 1000));
    res.setHeader?.("RateLimit-Policy", `${limit};w=${resetSeconds}`);
    res.setHeader?.("RateLimit", `limit=${limit}, remaining=${remaining}, reset=${resetSeconds}`);

    if (result?.allowed !== true) {
      res.setHeader?.("Retry-After", String(retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: "rate_limit_exceeded",
        message: "Too many requests. Please try again later.",
        request_id: req.requestId || null,
      });
    }
    return next();
  };
}

module.exports = { createDatabaseRateLimiter };
