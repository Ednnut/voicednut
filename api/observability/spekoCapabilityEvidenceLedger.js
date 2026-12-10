"use strict";

const ALLOWED_SOURCES = new Set([
  "offline_configuration",
  "staging_preflight_read_only",
  "staging_provider_fixture",
  "staging_live_acceptance",
  "manual_provider_console",
]);

const ALLOWED_CAPABILITIES = new Set([
  "outbound_voice",
  "inbound_voice",
  "agent_tools",
  "tool_simulation",
  "webhook_lifecycle",
  "call_features",
  "reconciliation",
]);

const ALLOWED_STATUSES = new Set([
  "verified",
  "failed",
  "configuration_only",
  "unknown",
]);

const ALLOWED_REASONS = new Set([
  "configuration_missing",
  "check_not_run",
  "check_failed",
  "check_succeeded",
  "evidence_stale",
  "evidence_malformed",
  "provider_console_manual",
]);

function normalizeAge(value) {
  const age = Number(value);
  return Number.isFinite(age) && age >= 0 ? Math.floor(age) : null;
}

function buildCapabilityEvidence(key, input = {}, options = {}) {
  const normalizedKey = String(key || "").trim().slice(0, 40);
  if (!ALLOWED_CAPABILITIES.has(normalizedKey)) return null;

  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const maxAgeMs = Number.isFinite(options.maxAgeMs)
    ? Math.max(60 * 1000, Math.floor(options.maxAgeMs))
    : 24 * 60 * 60 * 1000;
  const retentionMs = Number.isFinite(options.retentionMs)
    ? Math.max(maxAgeMs, Math.floor(options.retentionMs))
    : 30 * 24 * 60 * 60 * 1000;
  const source = ALLOWED_SOURCES.has(String(input.source || ""))
    ? String(input.source)
    : "offline_configuration";
  const status = ALLOWED_STATUSES.has(String(input.status || ""))
    ? String(input.status)
    : "unknown";
  const reason = ALLOWED_REASONS.has(String(input.reason || ""))
    ? String(input.reason)
    : "check_not_run";
  const checkedMs = typeof input.checked_at === "string"
    ? Date.parse(input.checked_at)
    : NaN;
  let freshness = "unknown";
  let ageSeconds = null;

  if (Number.isFinite(checkedMs)) {
    const ageMs = nowMs - checkedMs;
    if (ageMs < 0) {
      freshness = "unknown";
      ageSeconds = null;
    } else if (ageMs > retentionMs) {
      freshness = "purged";
    } else if (status !== "configuration_only" && ageMs > maxAgeMs) {
      freshness = "stale";
      ageSeconds = normalizeAge(ageMs / 1000);
    } else {
      freshness = status === "configuration_only" ? "configuration_only" : "fresh";
      ageSeconds = normalizeAge(ageMs / 1000);
    }
  } else if (input.checked_at != null) {
    freshness = "unknown";
  }

  if (freshness === "purged") {
    return null;
  }
  const effectiveStatus = freshness === "stale" ? "unknown" : status;

  return {
    key: normalizedKey,
    source,
    status: freshness === "unknown" ? "unknown" : effectiveStatus,
    freshness,
    checked_at: Number.isFinite(checkedMs) ? new Date(checkedMs).toISOString() : null,
    age_seconds: ageSeconds,
    reason,
  };
}

function buildSpekoCapabilityEvidenceLedger(evidence = {}, options = {}) {
  const entries = [];
  for (const key of ALLOWED_CAPABILITIES) {
    const record = buildCapabilityEvidence(key, evidence[key], options);
    entries.push(record || {
      key,
      source: "offline_configuration",
      status: "unknown",
      freshness: "unknown",
      checked_at: null,
      age_seconds: null,
      reason: "check_not_run",
    });
  }
  const staleCount = entries.filter((entry) => entry.freshness === "stale").length;
  const unknownCount = entries.filter((entry) =>
    entry.status === "unknown" && entry.freshness === "unknown"
  ).length;
  const failedCount = entries.filter((entry) => entry.status === "failed").length;
  const verifiedCount = entries.filter((entry) => entry.status === "verified").length;
  return {
    status: failedCount || staleCount || unknownCount ? "blocked" : "verified",
    verified_count: verifiedCount,
    failed_count: failedCount,
    stale_count: staleCount,
    unknown_count: unknownCount,
    entries: entries.slice(0, 7),
  };
}

function purgeSpekoCapabilityEvidence(records, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const retentionMs = Number.isFinite(options.retentionMs)
    ? Math.max(60 * 1000, Math.floor(options.retentionMs))
    : 30 * 24 * 60 * 60 * 1000;
  if (!Array.isArray(records)) return [];
  return records.filter((record) => {
    const checkedMs = typeof record?.checked_at === "string" ? Date.parse(record.checked_at) : NaN;
    const ageMs = nowMs - checkedMs;
    return Number.isFinite(checkedMs) && ageMs >= 0 && ageMs <= retentionMs;
  }).slice(0, 7);
}

module.exports = {
  buildCapabilityEvidence,
  buildSpekoCapabilityEvidenceLedger,
  purgeSpekoCapabilityEvidence,
};
