"use strict";

function normalizeText(value, maxLength = 240) {
  const text = String(value || "").trim();
  if (!text) return "";
  return text.slice(0, maxLength);
}

function normalizeEmailAddress(value) {
  return String(value || "").trim().toLowerCase();
}

function isLikelyEmailAddress(value) {
  const email = normalizeEmailAddress(value);
  if (!email || !email.includes("@")) return false;
  const parts = email.split("@");
  return parts.length === 2 && Boolean(parts[0]) && Boolean(parts[1]);
}

function getEmailDomain(value) {
  const email = normalizeEmailAddress(value);
  const parts = email.split("@");
  return parts.length === 2 ? parts[1] : "";
}

function normalizeObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function parseCsvDomains(value) {
  return String(value || "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function sanitizeDomain(raw = "") {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
}

function extractDomainFromUrl(raw = "") {
  try {
    const parsed = new URL(String(raw || "").trim());
    return sanitizeDomain(parsed.hostname || "");
  } catch (_) {
    return sanitizeDomain(raw);
  }
}

function clampNumber(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function isTruthyFlag(value) {
  return value === true || String(value || "").trim().toLowerCase() === "true";
}

function truncateWords(value = "", maxWords = 25) {
  const words = String(value || "").trim().split(/\s+/).filter(Boolean);
  return words.slice(0, Math.max(1, Math.floor(maxWords))).join(" ");
}

module.exports = {
  normalizeText,
  normalizeEmailAddress,
  isLikelyEmailAddress,
  getEmailDomain,
  normalizeObject,
  parseCsvDomains,
  sanitizeDomain,
  extractDomainFromUrl,
  clampNumber,
  isTruthyFlag,
  truncateWords,
};
