"use strict";

const assert = require("node:assert/strict");
const { createReleaseManifest, digestReleaseManifest, verifyReleaseManifest } = require("../../agents/releaseManifest");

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
});
