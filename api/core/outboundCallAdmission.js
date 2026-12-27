"use strict";

const crypto = require("crypto");
const { getOutboundCallIdempotencyScope } = require("../utils/outboundCallIdempotency");

const TERMINAL_CALL_STATUSES = new Set([
  "completed",
  "failed",
  "busy",
  "no-answer",
  "no_answer",
  "canceled",
  "cancelled",
]);

function sha256(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest("hex");
}

function createOutboundCallAdmissionContext({
  payload = {},
  customerOwnership = null,
  idempotencyKey = "",
} = {}) {
  const key = String(idempotencyKey || "").trim() || `non_idempotent_${crypto.randomUUID()}`;
  const scope = getOutboundCallIdempotencyScope(payload, customerOwnership) || "operator:unassigned";
  return Object.freeze({
    idempotencyKey: key,
    actorKey: sha256(`outbound-call-actor-v1\0${scope}`),
    destinationKey: sha256(`outbound-call-destination-v1\0${String(payload.number || "").trim()}`),
  });
}

function createAdmissionError(code, message, status, options = {}) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  error.uncertain = false;
  if (options.retryAfterSeconds !== undefined) {
    error.retryAfterSeconds = options.retryAfterSeconds;
  }
  if (options.cause) error.cause = options.cause;
  return error;
}

async function reserveOutboundCallAdmission({ database, limits = {}, context } = {}) {
  if (!context?.idempotencyKey || !context?.actorKey || !context?.destinationKey) {
    throw createAdmissionError(
      "outbound_call_admission_unavailable",
      "Outbound call admission could not be verified",
      503,
    );
  }
  if (typeof database?.reserveOutboundCallAdmission !== "function") {
    throw createAdmissionError(
      "outbound_call_admission_unavailable",
      "Outbound call admission could not be verified",
      503,
    );
  }

  let result;
  try {
    result = await database.reserveOutboundCallAdmission({
      idempotency_key: context.idempotencyKey,
      actor_key: context.actorKey,
      destination_key: context.destinationKey,
      daily_limit: limits.perOperatorDaily || 40,
      concurrency_limit: limits.maxConcurrentPerOperator || 3,
      destination_cooldown_ms: limits.destinationCooldownMs ?? 600000,
    });
  } catch (cause) {
    throw createAdmissionError(
      "outbound_call_admission_unavailable",
      "Outbound call admission could not be verified",
      503,
      { cause },
    );
  }

  if (!result?.reserved) {
    throw createAdmissionError(
      "outbound_call_limit_exceeded",
      "Outbound call admission limits are currently reached",
      429,
      { retryAfterSeconds: Math.max(1, Number(result?.retry_after_seconds) || 60) },
    );
  }
  return { reserved: true, reused: result.reused === true };
}

async function completeOutboundCallAdmission({
  database,
  context,
  callSid = null,
  callStatus = "",
  status = null,
} = {}) {
  if (!context?.idempotencyKey || typeof database?.completeOutboundCallAdmission !== "function") {
    return 0;
  }
  const admissionStatus = status || (TERMINAL_CALL_STATUSES.has(String(callStatus || "").toLowerCase())
    ? "completed"
    : "active");
  return database.completeOutboundCallAdmission({
    idempotency_key: context.idempotencyKey,
    call_sid: callSid,
    status: admissionStatus,
  });
}

module.exports = {
  createOutboundCallAdmissionContext,
  reserveOutboundCallAdmission,
  completeOutboundCallAdmission,
};
