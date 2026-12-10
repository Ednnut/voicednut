"use strict";

const REPLAYABLE_EVENT_TYPES = new Set([
  "call.status",
  "call.report",
  "call.analysis",
  "call.recording",
]);

const SAFE_STATUSES = new Set([
  "pending",
  "processing",
  "retry",
  "dead_letter",
  "processed",
]);

function safeEventId(value) {
  const id = String(value || "").trim();
  return /^[A-Za-z0-9._:-]{1,512}$/.test(id) ? id : null;
}

function safeEnum(value, allowed, fallback) {
  const normalized = String(value || "").trim().toLowerCase();
  return allowed.has(normalized) ? normalized : fallback;
}

function safeTimestamp(value) {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function buildSpekoWebhookTriage(row = {}) {
  const eventId = safeEventId(row.event_id);
  if (!eventId) return null;
  const eventType = String(row.event_type || "unknown").replace(/[^a-z0-9_.-]/gi, "").slice(0, 80) || "unknown";
  const status = safeEnum(row.status, SAFE_STATUSES, "unknown");
  const attempts = Math.max(0, Math.min(99, Number(row.attempts) || 0));
  const replayable = status === "dead_letter" && REPLAYABLE_EVENT_TYPES.has(eventType);
  const reconciliationRequired =
    eventType === "call.pre_call" ||
    eventType.startsWith("human.") ||
    eventType.startsWith("call.human.") ||
    eventType.startsWith("call.transfer.");

  return {
    event_id: eventId,
    event_type: eventType,
    status,
    attempts,
    received_at: safeTimestamp(row.received_at),
    updated_at: safeTimestamp(row.updated_at),
    next_attempt_at: safeTimestamp(row.next_attempt_at),
    safe_error_code: String(row.last_error_code || "")
      .replace(/[^a-zA-Z0-9_.-]/g, "")
      .slice(0, 80) || null,
    replay_eligible: replayable,
    replay_action: replayable
      ? "explicit_admin_replay"
      : reconciliationRequired
        ? "reconciliation_required"
        : "review_only",
  };
}

function isReplaySafeEventType(eventType) {
  return REPLAYABLE_EVENT_TYPES.has(String(eventType || "").trim().toLowerCase());
}

module.exports = {
  buildSpekoWebhookTriage,
  isReplaySafeEventType,
};
