"use strict";

const assert = require("node:assert/strict");
const { createReleaseManifest, digestReleaseManifest, verifyReleaseManifest, createSpekoReleaseManifest } = require("../../agents/releaseManifest");

describe("release manifest", () => {
  it("canonicalizes dependencies and gives the same snapshot a stable digest", () => {
    const revision = {
      id: "rev-1", version_number: 1, name: "Agent", description: "", system_prompt: "Prompt",
      first_message: "Hello", template_variables: [],
    };
    const first = createReleaseManifest({
      organizationId: "org-1", agentId: "agent-1", revision,
      knowledgeBases: [{ id: "kb-b", name: "B" }, { id: "kb-a", name: "A" }],
      creatorId: "user-a", createdAt: "2026-01-01T00:00:00.000Z",
    });
    const second = createReleaseManifest({
      organizationId: "org-1", agentId: "agent-1", revision,
      knowledgeBases: [{ id: "kb-a", name: "A" }, { id: "kb-b", name: "B" }],
      creatorId: "user-b", createdAt: "2026-02-01T00:00:00.000Z",
    });
    assert.equal(first.digest, second.digest);
    assert.deepEqual(first.manifest.dependencies.knowledge_bases.map((item) => item.id), ["kb-a", "kb-b"]);
    assert.equal(digestReleaseManifest(first.manifest), first.digest);
    assert.equal(verifyReleaseManifest(first.manifest, first.digest), true);
    assert.equal(verifyReleaseManifest({ ...first.manifest, agent_id: "other-agent" }, first.digest), false);
  });

  it("creates deterministic SPEKO draft manifests, redacts secrets, and discloses unpinned dependencies", () => {
    const input = {
      agentId: "agent-1",
      draft: { agent_id: "agent-1", has_draft: true, stale: false, draft_version_number: 4,
        live_version_number: 3, config: { systemPrompt: "hello", apiKey: "secret-value" } },
      dependencies: { tools: [{ id: "tool-b" }, { id: "tool-a" }], observed_at: "2026-01-01T00:00:00.000Z" },
      creatorId: "operator-1", createdAt: "2026-01-01T00:00:00.000Z",
    };
    const first = createSpekoReleaseManifest(input);
    const second = createSpekoReleaseManifest({ ...input, dependencies: { tools: [...input.dependencies.tools].reverse(), observed_at: "2026-02-01T00:00:00.000Z" } });
    assert.equal(first.digest, second.digest);
    assert.equal(verifyReleaseManifest(first.manifest, first.digest), true);
    assert.equal(first.manifest.draft_revision.configuration.apiKey, "[REDACTED]");
    assert.equal(JSON.stringify(first.manifest).includes("secret-value"), false);
    assert.equal(first.manifest.dependencies.versioning_status, "unverified");
    assert.deepEqual(first.manifest.dependencies.tools.map((tool) => tool.id), ["tool-a", "tool-b"]);
  });
});
