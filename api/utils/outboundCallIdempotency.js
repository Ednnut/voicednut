"use strict";

const crypto = require("crypto");

function getOutboundCallIdempotencyScope(payload = {}, customerOwnership = null) {
  const customer = customerOwnership && typeof customerOwnership === "object"
    ? customerOwnership
    : null;
  const organizationId = String(customer?.organization_id || "").trim();
  const customerUserId = String(customer?.customer_user_id || "").trim();
  if (organizationId && customerUserId) {
    return `customer:${organizationId}:${customerUserId}`;
  }
  const operatorId = String(payload?.user_chat_id || "").trim();
  return operatorId ? `operator:${operatorId}` : "";
}

function scopeOutboundCallIdempotencyKey(keyValue, scopeValue = "") {
  const key = String(keyValue || "").trim();
  const scope = String(scopeValue || "").trim();
  if (!key || !scope) return key;
  const digest = crypto
    .createHash("sha256")
    .update(`outbound-call-idempotency-scope-v1\0${scope}\0${key}`)
    .digest("hex");
  return `scoped_${digest}`;
}

module.exports = {
  getOutboundCallIdempotencyScope,
  scopeOutboundCallIdempotencyKey,
};
