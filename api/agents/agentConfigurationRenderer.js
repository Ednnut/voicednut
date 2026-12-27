"use strict";

const { canonicalize } = require("./releaseManifest");
const { digestAgentConfiguration, isAgentConfigurationV2 } = require("./agentConfiguration");

const DEFAULT_RENDERER_VERSION = "canonical-preview/1";

function normalizeCapabilities(value, field) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" ||
      !/^[a-z][a-z0-9_.:-]{0,119}$/.test(entry))) {
    throw new TypeError(`${field} must be an array of capability identifiers`);
  }
  return [...new Set(value)].sort();
}

/**
 * Build a deterministic compatibility preview from an explicit target
 * capability declaration. This does not translate configuration into a
 * provider API payload; provider-specific renderers must own that mapping.
 */
function renderAgentConfiguration({
  configuration,
  targetCapabilities,
  requiredCapabilities = [],
  optionalCapabilities = [],
  rendererVersion = DEFAULT_RENDERER_VERSION,
} = {}) {
  if (!isAgentConfigurationV2(configuration)) {
    return {
      config: null,
      warnings: [],
      unsupported: [],
      requiredMissing: [],
      rendererVersion: String(rendererVersion),
      sourceConfigurationHash: null,
      error: "agent_configuration_invalid",
    };
  }
  if (typeof rendererVersion !== "string" || !rendererVersion.trim() || rendererVersion.length > 120) {
    throw new TypeError("rendererVersion must be a non-empty string of at most 120 characters");
  }

  const supported = new Set(normalizeCapabilities(targetCapabilities, "targetCapabilities"));
  const required = normalizeCapabilities(requiredCapabilities, "requiredCapabilities");
  const optional = normalizeCapabilities(optionalCapabilities, "optionalCapabilities")
    .filter((capability) => !required.includes(capability));
  const unsupported = [...new Set([...required, ...optional])]
    .filter((capability) => !supported.has(capability)).sort();
  const requiredMissing = required.filter((capability) => !supported.has(capability));
  const optionalUnsupported = optional.filter((capability) => !supported.has(capability));

  return {
    config: requiredMissing.length ? null : canonicalize(configuration),
    warnings: optionalUnsupported.map((capability) => ({
      code: "optional_capability_unsupported",
      capability,
    })),
    unsupported,
    requiredMissing,
    rendererVersion: rendererVersion.trim(),
    sourceConfigurationHash: digestAgentConfiguration(configuration),
  };
}

module.exports = { DEFAULT_RENDERER_VERSION, renderAgentConfiguration };
