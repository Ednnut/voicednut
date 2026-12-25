"use strict";

const { canonicalize } = require("./releaseManifest");

function flatten(value, prefix = "", result = {}) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of Object.keys(value).sort()) flatten(value[key], prefix ? `${prefix}.${key}` : key, result);
  } else {
    result[prefix || "$"] = value;
  }
  return result;
}

function categoryFor(path) {
  const key = path.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (/name|description/.test(key)) return "identity";
  if (/systemprompt|instructions|intent/.test(key)) return "instructions";
  if (/firstmessage|greeting/.test(key)) return "greeting";
  if (/voice/.test(key)) return "voice";
  if (/model|llmoptions/.test(key)) return "models";
  if (/language|timezone/.test(key)) return "language";
  if (/turnhandling|runmode|runtime|stackpreferences|sttoptions|ttsoptions/.test(key)) return "conversation_behavior";
  if (/workflow/.test(key)) return "workflow";
  return "configuration";
}

function classifyRisk(path) {
  const key = path.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (/systemprompt|instructions|model|tool|knowledge|workflow|integration/.test(key)) return "high";
  if (/firstmessage|greeting|voice|language|turnhandling|runtime/.test(key)) return "medium";
  return "low";
}

function compareReleaseSnapshots({ current, live, previous, draftStale = false, evaluationEvidence = [], dependencyChanges = [], activeOperation = null }) {
  const currentValues = flatten(current || {});
  const liveValues = flatten(live || {});
  const previousValues = flatten(previous || {});
  const changed = (left, right) => [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter((path) => JSON.stringify(canonicalize(left[path])) !== JSON.stringify(canonicalize(right[path])))
    .sort()
    .map((path) => ({ path, category: categoryFor(path), risk: classifyRisk(path),
      before: Object.hasOwn(right, path) ? right[path] : null,
      after: Object.hasOwn(left, path) ? left[path] : null }));
  const issues = [];
  if (draftStale) issues.push({ severity: "blocking", code: "draft_stale", path: "draft" });
  if (!Array.isArray(evaluationEvidence) || !evaluationEvidence.length) {
    issues.push({ severity: "blocking", code: "evaluation_evidence_missing", path: "evaluation_evidence" });
  }
  if (activeOperation) {
    issues.push({ severity: "blocking", code: "unresolved_release_operation", path: "operations",
      details: { operation_id: activeOperation.id, operation_type: activeOperation.operation_type, status: activeOperation.status } });
  }
  if (!Array.isArray(dependencyChanges)) dependencyChanges = [];
  const changes = changed(currentValues, liveValues);
  const priorChanges = changed(currentValues, previousValues);
  const rank = { low: 1, medium: 2, high: 3, blocking: 4 };
  const configRisk = changes.reduce((highest, entry) => rank[entry.risk] > rank[highest] ? entry.risk : highest, "low");
  const risk = issues.length ? "blocking" : dependencyChanges.length ? "high" : configRisk;
  return { changes, previous_release_changes: priorChanges, dependency_changes: dependencyChanges, issues, risk,
    dependency_versioning: "unverified", dependency_drift_review_required: true };
}

function compareDependencySnapshots(reviewed = {}, current = {}) {
  const kinds = ["tools", "knowledge", "workflows", "integrations", "linked_call_scripts", "phone_numbers"];
  const changes = [];
  for (const kind of kinds) {
    const byId = (items) => new Map((Array.isArray(items) ? items : [])
      .map((item) => [String(item?.id || "").trim(), item]).filter(([id]) => id));
    const before = byId(reviewed[kind]);
    const after = byId(current[kind]);
    for (const [id, item] of before) {
      if (!after.has(id)) changes.push({ kind, id, change: "removed" });
      else if (item?.fingerprint && after.get(id)?.fingerprint && item.fingerprint !== after.get(id).fingerprint) {
        changes.push({ kind, id, change: "configuration_changed" });
      }
    }
    for (const id of after.keys()) if (!before.has(id)) changes.push({ kind, id, change: "added" });
  }
  return { changes, drift: changes.length > 0, versioning_status: "unverified" };
}

module.exports = { flatten, categoryFor, classifyRisk, compareReleaseSnapshots, compareDependencySnapshots };
