"use strict";

const crypto = require("crypto");

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

function createReleaseManifest({ organizationId, agentId, revision, knowledgeBases = [], creatorId, createdAt }) {
  if (!organizationId || !agentId || !revision?.id || !Number.isSafeInteger(Number(revision.version_number))) {
    throw new TypeError("A workspace, agent, and immutable revision are required");
  }
  const manifest = {
    schema_version: 1,
    organization_id: organizationId,
    agent_id: agentId,
    draft_revision: {
      id: revision.id,
      number: Number(revision.version_number),
      configuration: {
        name: revision.name,
        description: revision.description || "",
        system_prompt: revision.system_prompt,
        first_message: revision.first_message,
        template_variables: Array.isArray(revision.template_variables)
          ? revision.template_variables
          : [],
      },
    },
    dependencies: {
      provider: null,
      provider_agent_id: null,
      knowledge_bases: knowledgeBases.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id)),
      tools: [],
      workflows: [],
      integrations: [],
    },
    creator_id: creatorId,
    created_at: createdAt || new Date().toISOString(),
  };
  const canonical = canonicalize(manifest);
  // Identity, creator, and timestamp are manifest metadata, not configuration
  // inputs: recreating the same reviewed snapshot must retain the same digest.
  const digestInput = { ...canonical };
  delete digestInput.creator_id;
  delete digestInput.created_at;
  const digest = crypto.createHash("sha256").update(JSON.stringify(digestInput)).digest("hex");
  return { manifest: canonical, digest: `sha256:${digest}` };
}

function digestReleaseManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new TypeError("A release manifest is required");
  }
  const canonical = canonicalize(manifest);
  const digestInput = { ...canonical };
  delete digestInput.creator_id;
  delete digestInput.created_at;
  return `sha256:${crypto.createHash("sha256").update(JSON.stringify(digestInput)).digest("hex")}`;
}

function verifyReleaseManifest(manifest, digest) {
  return typeof digest === "string" && /^sha256:[a-f0-9]{64}$/.test(digest) &&
    digestReleaseManifest(manifest) === digest;
}

module.exports = { canonicalize, createReleaseManifest, digestReleaseManifest, verifyReleaseManifest };
