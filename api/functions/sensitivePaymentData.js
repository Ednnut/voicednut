"use strict";

const FORBIDDEN_PAYMENT_KEYS = new Set([
  "card_number", "cardnumber", "cvv", "cvc", "expiry", "exp",
  "exp_month", "exp_year", "security_code",
]);
const CARD_NUMBER_PATTERN = /^\d{13,19}$/;

function hasSensitiveCardData(payload = {}) {
  const pending = [payload];
  const visited = new WeakSet();
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === "string" || typeof value === "number") {
      if (CARD_NUMBER_PATTERN.test(String(value).replace(/[\s-]/g, ""))) return true;
      continue;
    }
    if (!value || typeof value !== "object" || visited.has(value)) continue;
    visited.add(value);
    if (Array.isArray(value)) {
      pending.push(...value);
      continue;
    }
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_PAYMENT_KEYS.has(key.trim().toLowerCase())) return true;
      pending.push(entry);
    }
  }
  return false;
}

module.exports = { hasSensitiveCardData };
