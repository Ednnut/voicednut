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
  if (digestInput.provider === "speko" && digestInput.dependencies) {
    digestInput.dependencies = { ...digestInput.dependencies };
    delete digestInput.dependencies.observed_at;
  }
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
  if (digestInput.provider === "speko" && digestInput.dependencies) {
    digestInput.dependencies = { ...digestInput.dependencies };
    delete digestInput.dependencies.observed_at;
  }
  return `sha256:${crypto.createHash("sha256").update(JSON.stringify(digestInput)).digest("hex")}`;
}

function verifyReleaseManifest(manifest, digest) {
  return typeof digest === "string" && /^sha256:[a-f0-9]{64}$/.test(digest) &&
    digestReleaseManifest(manifest) === digest;
}

const SECRET_KEY = /(?:secret|token|password|credential|api[_-]?key|authorization)/i;

function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) result[key] = "[REDACTED]";
    else result[key] = redactSecrets(child);
  }
  return result;
}

function createSpekoReleaseManifest({ agentId, draft, dependencies = {}, creatorId, createdAt }) {
  const draftVersion = Number(draft?.draft_version_number);
  if (!agentId || draft?.has_draft !== true || draft?.stale === true ||
      !Number.isSafeInteger(draftVersion) || draftVersion < 1 || !draft.config || typeof draft.config !== "object") {
    throw new TypeError("A current SPEKO agent draft is required");
  }
  const normalizeDependency = (items) => (Array.isArray(items) ? items : [])
    .map((item) => redactSecrets(item))
    .sort((left, right) => JSON.stringify(canonicalize(left)).localeCompare(JSON.stringify(canonicalize(right))));
  const manifest = canonicalize({
    schema_version: 1,
    provider: "speko",
    agent_id: String(agentId),
    provider_agent_id: String(draft.agent_id || agentId),
    draft_revision: {
      version_number: draftVersion,
      live_version_number: Number.isSafeInteger(Number(draft.live_version_number))
        ? Number(draft.live_version_number) : null,
      configuration: redactSecrets(draft.config),
    },
    dependencies: {
      observed_at: dependencies.observed_at || new Date().toISOString(),
      versioning_status: "unverified",
      tools: normalizeDependency(dependencies.tools),
      knowledge: normalizeDependency(dependencies.knowledge),
      workflows: normalizeDependency(dependencies.workflows),
      integrations: normalizeDependency(dependencies.integrations),
      linked_call_scripts: normalizeDependency(dependencies.linked_call_scripts),
      phone_numbers: normalizeDependency(dependencies.phone_numbers),
      limitations: [
        "SPEKO tools are not frozen by agent versions",
        "Some knowledge and webhook configuration may be read live",
        "Some settings can change live outside the draft lifecycle",
      ],
    },
    evaluation_evidence: normalizeDependency(dependencies.evaluation_evidence),
    creator_id: creatorId || null,
    created_at: createdAt || new Date().toISOString(),
  });
  const digest = digestReleaseManifest(manifest);
  return { manifest, digest };
}

module.exports = { canonicalize, createReleaseManifest, digestReleaseManifest, verifyReleaseManifest,
  redactSecrets, createSpekoReleaseManifest };
