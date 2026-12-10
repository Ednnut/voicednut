"use strict";

const SUPPORT_REFERENCE_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/;
const CALL_STATUSES = new Set([
  "queued", "initiated", "ringing", "in-progress", "active", "completed",
  "voicemail", "busy", "no-answer", "failed", "canceled",
]);
const ATTEMPT_STATUSES = new Set(["pending", "completed", "failed"]);
const RECONCILIATION_STATUSES = new Set(["started", "complete", "failed"]);
const INBOX_STATUSES = new Set(["pending", "processing", "retry", "processed", "dead_letter"]);

function normalizeSupportReference(value) {
  const requestId = String(value || "").trim();
  return SUPPORT_REFERENCE_PATTERN.test(requestId) ? requestId : null;
}

function safeIdentifier(value, maxLength = 160) {
  const identifier = String(value || "");
  return identifier.length > 0 && identifier.length <= maxLength && /^[A-Za-z0-9._:-]+$/.test(identifier)
    ? identifier
    : null;
}

function safeTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function safeEnum(value, allowed) {
  const normalized = String(value || "").trim().toLowerCase();
  return allowed.has(normalized) ? normalized : "unknown";
}

function buildSpekoSupportReferenceResponse(requestId, source = {}) {
  const rawCalls = Array.isArray(source.calls) ? source.calls : [];
  const rawEvents = Array.isArray(source.webhook_events) ? source.webhook_events : [];
  const calls = rawCalls.slice(0, 5).map((call = {}) => ({
    call_id: safeIdentifier(call.call_id, 128),
    call_status: safeEnum(call.call_status || call.status, CALL_STATUSES),
    created_at: safeTimestamp(call.created_at),
    session_id: safeIdentifier(call.session_id, 256),
    attempt_status: safeEnum(call.attempt_status, ATTEMPT_STATUSES),
    attempt_updated_at: safeTimestamp(call.attempt_updated_at),
    reconciliation: {
      status: safeEnum(call.reconciliation_status, RECONCILIATION_STATUSES),
      attempted_at: safeTimestamp(call.reconciliation_attempted_at),
      reconciled_at: safeTimestamp(call.reconciled_at),
    },
  }));
  const webhookEvents = rawEvents.slice(0, 10).map((event = {}) => ({
    event_id: safeIdentifier(event.event_id, 160),
    event_type: /^[a-z][a-z0-9_.-]{0,80}$/.test(String(event.event_type || "").toLowerCase())
      ? String(event.event_type).toLowerCase()
      : "unknown",
    session_id: safeIdentifier(event.session_id, 256),
    status: safeEnum(event.status, INBOX_STATUSES),
    attempts: Number.isSafeInteger(Number(event.attempts))
      ? Math.max(0, Math.min(1000, Number(event.attempts)))
      : 0,
    received_at: safeTimestamp(event.received_at),
    processed_at: safeTimestamp(event.processed_at),
    updated_at: safeTimestamp(event.updated_at),
  }));
  const callCount = Math.max(calls.length, Math.min(100000, Number(source.call_count) || rawCalls.length));
  const webhookEventCount = Math.max(
    webhookEvents.length,
    Math.min(100000, Number(source.webhook_event_count) || rawEvents.length),
  );
  const status = callCount > 0 && webhookEventCount > 0
    ? "complete"
    : callCount > 0 || webhookEventCount > 0
      ? "partial"
      : "not_found";

  return {
    request_id: requestId,
    status,
    call_count: callCount,
    calls,
    webhook_event_count: webhookEventCount,
    webhook_events: webhookEvents,
    truncated: callCount > calls.length || webhookEventCount > webhookEvents.length,
  };
}

function createSpekoSupportReferenceLookupHandler(ctx = {}) {
  return async function handleSpekoSupportReferenceLookup(req, res) {
    const requestId = normalizeSupportReference(req.params?.requestId);
    if (!requestId) {
      return res.status(400).json({ success: false, error: "invalid_support_reference" });
    }
    const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
    if (typeof db?.getSpekoSupportReference !== "function") {
      return res.status(503).json({ success: false, error: "speko_support_lookup_unavailable" });
    }
    try {
      const records = await db.getSpekoSupportReference(requestId);
      res.set?.("Cache-Control", "no-store");
      return res.json({
        success: true,
        ...buildSpekoSupportReferenceResponse(requestId, records),
      });
    } catch (error) {
      console.error("Speko support-reference lookup failed:", {
        code: error?.code || "speko_support_lookup_failed",
      });
      return res.status(503).json({ success: false, error: "speko_support_lookup_unavailable" });
    }
  };
}

module.exports = {
  SUPPORT_REFERENCE_PATTERN,
  normalizeSupportReference,
  buildSpekoSupportReferenceResponse,
  createSpekoSupportReferenceLookupHandler,
};
