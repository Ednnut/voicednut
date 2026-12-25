const assert = require("node:assert/strict");
const { compareReleaseSnapshots, compareDependencySnapshots } = require("../../agents/spekoReleasePreview");

describe("SPEKO release preview", () => {
  it("categorizes configuration changes and assigns deterministic risk", () => {
    const preview = compareReleaseSnapshots({
      current: { systemPrompt: "new", firstMessage: "hello" },
      live: { systemPrompt: "old", firstMessage: "hi" },
      previous: { systemPrompt: "older", firstMessage: "hello" },
      evaluationEvidence: [{ report_id: "r1" }],
    });
    assert.equal(preview.risk, "high");
    assert.deepEqual(preview.changes.map((entry) => [entry.path, entry.category, entry.risk]), [
      ["firstMessage", "greeting", "medium"], ["systemPrompt", "instructions", "high"],
    ]);
    assert.equal(preview.previous_release_changes.length, 1);
    assert.equal(preview.dependency_drift_review_required, true);
  });

  it("blocks stale drafts and missing evaluation evidence", () => {
    const preview = compareReleaseSnapshots({ current: {}, live: {}, draftStale: true });
    assert.equal(preview.risk, "blocking");
    assert.deepEqual(preview.issues.map((entry) => entry.code), ["draft_stale", "evaluation_evidence_missing"]);
  });

  it("detects added and removed dependency identifiers as material drift", () => {
    const result = compareDependencySnapshots({ tools: [{ id: "old" }], knowledge: [{ id: "kb" }] },
      { tools: [{ id: "new" }], knowledge: [{ id: "kb" }] });
    assert.equal(result.drift, true);
    assert.deepEqual(result.changes, [
      { kind: "tools", id: "old", change: "removed" },
      { kind: "tools", id: "new", change: "added" },
    ]);
    assert.equal(result.versioning_status, "unverified");
  });
});
