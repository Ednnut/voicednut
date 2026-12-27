"use strict";

const SENSITIVE_KEY = /(?:password|passcode|secret|token|authorization|api.?key|private.?key|cvv|cvc|security.?code|one.?time.?code|\botp\b|dtmf.?digits|ssn|social.?security|card.?number|\bpan\b|account.?number|phone|mobile|email|first.?name|last.?name|full.?name|customer.?name|address|date.?of.?birth|birth.?date|\bdob\b)/i;
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const BEARER_TOKEN = /\bBearer\s+[A-Z0-9._~+/-]{16,}={0,2}\b/gi;
const E164_PHONE = /(?<!\w)\+[1-9]\d{7,14}(?!\w)/g;
const NANP_PHONE = /(?<!\w)(?:\+?1[ .-]?)?(?:\([2-9]\d{2}\)|[2-9]\d{2})[ .-][2-9]\d{2}[ .-]\d{4}(?!\w)/g;
const DIGIT_SEQUENCE = /\b(?:\d[ -]?){13,19}\b/g;

function passesLuhn(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if (doubleDigit) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

function redactText(value) {
  return String(value)
    .replace(EMAIL, "[REDACTED_EMAIL]")
    .replace(SSN, "[REDACTED_SSN]")
    .replace(BEARER_TOKEN, "Bearer [REDACTED_TOKEN]")
    .replace(E164_PHONE, "[REDACTED_PHONE]")
    .replace(NANP_PHONE, "[REDACTED_PHONE]")
    .replace(DIGIT_SEQUENCE, (candidate) =>
      passesLuhn(candidate) ? "[REDACTED_PAYMENT_CARD]" : candidate,
    );
}

function redactValue(value, depth = 0) {
  if (depth > 20) return "[REDACTED]";
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    key,
    SENSITIVE_KEY.test(key) ? "[REDACTED]" : redactValue(child, depth + 1),
  ]));
}

module.exports = { redactToolOutput: redactValue };
