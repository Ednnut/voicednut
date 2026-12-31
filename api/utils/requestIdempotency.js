"use strict";

const crypto = require("crypto");

function normalizeKey(value) {
  return String(value || "").trim().slice(0, 160);
}

function createRequestIdempotency(options = {}) {
  const ttlMs = Math.max(1000, Math.min(24 * 60 * 60 * 1000, Number(options.ttlMs) || 10 * 60 * 1000));
  const entries = new Map();

  function prune(now = Date.now()) {
    for (const [key, value] of entries) {
      if (!value.expiresAt || value.expiresAt <= now) entries.delete(key);
    }
  }

  function claim(kind, idempotencyKey) {
    const kindValue = String(kind || "request").trim().slice(0, 64);
    const keyValue = normalizeKey(idempotencyKey);
    if (!keyValue) return { accepted: false, reason: "missing_key" };
    prune();
    const fingerprint = crypto.createHash("sha256").update(`${kindValue}\0${keyValue}`).digest("hex");
    if (entries.has(fingerprint)) return { accepted: false, reason: "duplicate" };
    entries.set(fingerprint, { expiresAt: Date.now() + ttlMs });
    return { accepted: true, fingerprint };
  }

  function clear(kind, idempotencyKey) {
    const kindValue = String(kind || "request").trim().slice(0, 64);
    const keyValue = normalizeKey(idempotencyKey);
    if (!keyValue) return false;
    const fingerprint = crypto.createHash("sha256").update(`${kindValue}\0${keyValue}`).digest("hex");
    return entries.delete(fingerprint);
  }

  return { claim, clear, prune };
}

module.exports = { createRequestIdempotency, normalizeKey };
