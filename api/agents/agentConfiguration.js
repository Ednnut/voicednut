"use strict";

const crypto = require("crypto");
const { canonicalize } = require("./releaseManifest");
const AGENT_CONFIGURATION_SCHEMA_VERSION = 1;
const AGENT_CONFIGURATION_V2_SCHEMA_VERSION = 2;
const { validateTemplateVariables } = require("./templateVariables");

// V2 limits follow the existing agent authoring limits and keep canonical
// snapshots bounded. V1 remains permissive so historical records stay readable.
const AGENT_CONFIGURATION_V2_LIMITS = Object.freeze({
  name: 120,
  description: 2000,
  businessId: 120,
  instructions: 12000,
  objectiveTag: 120,
  objectiveTags: 50,
  profile: 120,
  modelPreference: 120,
  paymentText: 12000,
  serializedBytes: 65536,
});

function nullableString(value) {
  if (value === null || value === undefined || value === "") return null;
  return String(value);
}

function normalizeOptionalBoolean(value) {
  if (value === true || value === 1 || value === "1" || value === "true") {
    return true;
  }
  if (value === false || value === 0 || value === "0" || value === "false") {
    return false;
  }
  return null;
}

function normalizeBoolean(value, fallback = false) {
  const normalized = normalizeOptionalBoolean(value);
  return normalized === null ? fallback : normalized;
}

function nullableNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function cloneSerializableValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (_) {
    return null;
  }
}

/**
 * Build the shared, read-only configuration shape. Provider bindings and
 * lifecycle state stay outside it; storage-specific fields are retained by the
 * owning customer or operator service for existing consumers.
 */
function createAgentConfiguration({
  identity = {},
  context = {},
  instructions = {},
  objectives = {},
  voice = {},
  workflows = {},
} = {}) {
  const digitCapture = workflows.digit_capture || {};
  const payment = workflows.payment || {};
  const paymentMessages = payment.messages || {};
  return {
    schema_version: AGENT_CONFIGURATION_SCHEMA_VERSION,
    identity: {
      name: nullableString(identity.name),
      description: nullableString(identity.description),
    },
    context: {
      business_id: nullableString(context.business_id),
    },
    instructions: {
      system_prompt: nullableString(instructions.system_prompt),
      greeting: nullableString(instructions.greeting),
    },
    objectives: {
      tags: Array.isArray(objectives.tags)
        ? objectives.tags.map((tag) => String(tag))
        : [],
      profile: nullableString(objectives.profile),
    },
    voice: {
      model_preference: nullableString(voice.model_preference),
    },
    workflows: {
      digit_capture: {
        supported: normalizeOptionalBoolean(digitCapture.supported),
        requires_otp: normalizeBoolean(digitCapture.requires_otp),
        expected_length: nullableNumber(digitCapture.expected_length),
        allow_terminator: normalizeBoolean(digitCapture.allow_terminator),
        terminator_char: nullableString(digitCapture.terminator_char),
      },
      payment: {
        supported: normalizeOptionalBoolean(payment.supported),
        enabled: normalizeBoolean(payment.enabled),
        connector: nullableString(payment.connector),
        // Payment amounts stay decimal strings to avoid floating-point loss.
        amount: nullableString(payment.amount),
        currency: nullableString(payment.currency),
        description: nullableString(payment.description),
        policy: cloneSerializableValue(payment.policy),
        messages: {
          start: nullableString(paymentMessages.start),
          success: nullableString(paymentMessages.success),
          failure: nullableString(paymentMessages.failure),
          retry: nullableString(paymentMessages.retry),
        },
      },
    },
  };
}

function buildLegacyCallTemplateAgentConfiguration(template = {}) {
  return createAgentConfiguration({
    identity: { name: template.name, description: template.description },
    context: { business_id: template.business_id },
    instructions: {
      system_prompt: template.prompt,
      greeting: template.first_message,
    },
    objectives: {
      tags: template.objective_tags,
      profile: template.default_profile,
    },
    voice: { model_preference: template.voice_model },
    workflows: {
      digit_capture: {
        supported: template.supports_digit_capture,
        requires_otp: template.requires_otp,
        expected_length: template.expected_length,
        allow_terminator: template.allow_terminator,
        terminator_char: template.terminator_char,
      },
      payment: {
        supported: template.supports_payment,
        enabled: template.payment_enabled,
        connector: template.payment_connector,
        amount: template.payment_amount,
        currency: template.payment_currency,
        description: template.payment_description,
        policy: template.payment_policy,
        messages: {
          start: template.payment_start_message,
          success: template.payment_success_message,
          failure: template.payment_failure_message,
          retry: template.payment_retry_message,
        },
      },
    },
  });
}

function buildCustomerAgentConfiguration(agent = {}) {
  return createAgentConfiguration({
    identity: { name: agent.name, description: agent.description },
    instructions: {
      system_prompt: agent.system_prompt,
      greeting: agent.first_message,
    },
  });
}

function withCustomerAgentConfiguration(agent) {
  if (!agent || typeof agent !== "object") return agent;
  const { template_variables_json: _templateVariablesJson, ...result } = agent;
  let templateVariables = agent.template_variables ?? agent.template_variables_json;
  let templateVariablesValid = true;
  if (typeof templateVariables === "string") {
    try { templateVariables = JSON.parse(templateVariables); } catch (_) {
      templateVariables = [];
      templateVariablesValid = false;
    }
  }
  if (!Array.isArray(templateVariables)) {
    templateVariables = [];
    templateVariablesValid = false;
  }
  const configuration = buildCustomerAgentConfiguration(agent);
  const configurationV2 = templateVariablesValid
    ? upgradeAgentConfigurationV1ToV2(configuration, templateVariables, {
      workspace_id: agent.organization_id ?? null,
      agent_type: "customer",
      lifecycle_status: agent.status ?? null,
    })
    : { ok: false };
  return {
    ...result,
    template_variables: templateVariables,
    agent_configuration: configuration,
    agent_configuration_v2: configurationV2.ok ? configurationV2.value : null,
  };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value, expectedKeys) {
  if (!isRecord(value)) return false;
  const actualKeys = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  return actualKeys.length === expected.length &&
    actualKeys.every((key, index) => key === expected[index]);
}

function isNullableString(value) {
  return value === null || typeof value === "string";
}

function isNullableBoolean(value) {
  return value === null || typeof value === "boolean";
}

function isNullableFiniteNumber(value) {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isNullableStringWithin(value, maxLength) {
  return value === null || (typeof value === "string" && value.length <= maxLength);
}

function isAgentConfigurationV2WithinLimits(value) {
  if (!isRecord(value)) return false;
  const { identity, context, instructions, objectives, voice, workflows } = value;
  if (!isRecord(identity) || !isRecord(context) || !isRecord(instructions) ||
      !isRecord(objectives) || !isRecord(voice) || !isRecord(workflows) ||
      !isRecord(workflows.payment) || !isRecord(workflows.payment.messages)) return false;
  if (
    !hasExactKeys(identity, ["name", "description", "workspace_id", "agent_type", "lifecycle_status"]) ||
    !isNullableStringWithin(identity.name, AGENT_CONFIGURATION_V2_LIMITS.name) ||
    !isNullableStringWithin(identity.description, AGENT_CONFIGURATION_V2_LIMITS.description) ||
    !isNullableStringWithin(identity.workspace_id, AGENT_CONFIGURATION_V2_LIMITS.businessId) ||
    !isNullableStringWithin(identity.agent_type, AGENT_CONFIGURATION_V2_LIMITS.profile) ||
    !isNullableStringWithin(identity.lifecycle_status, AGENT_CONFIGURATION_V2_LIMITS.profile) ||
    !isNullableStringWithin(context.business_id, AGENT_CONFIGURATION_V2_LIMITS.businessId) ||
    !isNullableStringWithin(instructions.system_prompt, AGENT_CONFIGURATION_V2_LIMITS.instructions) ||
    !isNullableStringWithin(instructions.greeting, AGENT_CONFIGURATION_V2_LIMITS.instructions) ||
    !Array.isArray(objectives.tags) ||
    objectives.tags.length > AGENT_CONFIGURATION_V2_LIMITS.objectiveTags ||
    !objectives.tags.every((tag) => typeof tag === "string" && tag.length <= AGENT_CONFIGURATION_V2_LIMITS.objectiveTag) ||
    !isNullableStringWithin(objectives.profile, AGENT_CONFIGURATION_V2_LIMITS.profile) ||
    !isNullableStringWithin(voice.model_preference, AGENT_CONFIGURATION_V2_LIMITS.modelPreference) ||
    !isNullableStringWithin(workflows.payment.connector, AGENT_CONFIGURATION_V2_LIMITS.profile) ||
    !isNullableStringWithin(workflows.payment.amount, 200) ||
    !isNullableStringWithin(workflows.payment.currency, 16) ||
    !isNullableStringWithin(workflows.payment.description, AGENT_CONFIGURATION_V2_LIMITS.paymentText) ||
    !Object.values(workflows.payment.messages).every((message) =>
      isNullableStringWithin(message, AGENT_CONFIGURATION_V2_LIMITS.paymentText))
  ) return false;

  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8") <= AGENT_CONFIGURATION_V2_LIMITS.serializedBytes;
  } catch (_) {
    return false;
  }
}

function isAgentConfigurationV1(value) {
  if (!hasExactKeys(value, [
    "schema_version",
    "identity",
    "context",
    "instructions",
    "objectives",
    "voice",
    "workflows",
  ]) || value.schema_version !== AGENT_CONFIGURATION_SCHEMA_VERSION) {
    return false;
  }

  const { identity, context, instructions, objectives, voice, workflows } = value;
  if (
    !hasExactKeys(identity, ["name", "description"]) ||
    !isNullableString(identity.name) ||
    !isNullableString(identity.description) ||
    !hasExactKeys(context, ["business_id"]) ||
    !isNullableString(context.business_id) ||
    !hasExactKeys(instructions, ["system_prompt", "greeting"]) ||
    !isNullableString(instructions.system_prompt) ||
    !isNullableString(instructions.greeting) ||
    !hasExactKeys(objectives, ["tags", "profile"]) ||
    !Array.isArray(objectives.tags) ||
    !objectives.tags.every((tag) => typeof tag === "string") ||
    !isNullableString(objectives.profile) ||
    !hasExactKeys(voice, ["model_preference"]) ||
    !isNullableString(voice.model_preference) ||
    !hasExactKeys(workflows, ["digit_capture", "payment"])
  ) {
    return false;
  }

  const { digit_capture: digitCapture, payment } = workflows;
  if (
    !hasExactKeys(digitCapture, [
      "supported",
      "requires_otp",
      "expected_length",
      "allow_terminator",
      "terminator_char",
    ]) ||
    !isNullableBoolean(digitCapture.supported) ||
    typeof digitCapture.requires_otp !== "boolean" ||
    !isNullableFiniteNumber(digitCapture.expected_length) ||
    typeof digitCapture.allow_terminator !== "boolean" ||
    !isNullableString(digitCapture.terminator_char) ||
    !hasExactKeys(payment, [
      "supported",
      "enabled",
      "connector",
      "amount",
      "currency",
      "description",
      "policy",
      "messages",
    ]) ||
    !isNullableBoolean(payment.supported) ||
    typeof payment.enabled !== "boolean" ||
    !isNullableString(payment.connector) ||
    !isNullableString(payment.amount) ||
    !isNullableString(payment.currency) ||
    !isNullableString(payment.description) ||
    (payment.policy !== null && !isRecord(payment.policy)) ||
    !hasExactKeys(payment.messages, ["start", "success", "failure", "retry"]) ||
    !["start", "success", "failure", "retry"].every((key) =>
      isNullableString(payment.messages[key]))
  ) {
    return false;
  }

  return true;
}

function upgradeAgentConfigurationV1ToV2(configuration, templateVariables = [], identityMetadata = {}) {
  if (!isAgentConfigurationV1(configuration)) {
    return {
      ok: false,
      code: "agent_configuration_invalid",
      message: "A valid v1 agent configuration is required for conversion",
    };
  }
  const declarations = validateTemplateVariables(templateVariables);
  if (!declarations.ok) {
    return {
      ok: false,
      code: declarations.code,
      message: declarations.message,
    };
  }
  const normalizedConfiguration = cloneSerializableValue(configuration);
  const normalizedDeclarations = cloneSerializableValue(declarations.values);
  if (!isRecord(normalizedConfiguration) || !Array.isArray(normalizedDeclarations)) {
    return {
      ok: false,
      code: "agent_configuration_not_serializable",
      message: "Agent configuration cannot be safely converted to a canonical JSON value",
    };
  }
  const value = {
    ...normalizedConfiguration,
    identity: {
      ...normalizedConfiguration.identity,
      workspace_id: identityMetadata.workspace_id ?? null,
      agent_type: identityMetadata.agent_type ?? null,
      lifecycle_status: identityMetadata.lifecycle_status ?? null,
    },
    schema_version: AGENT_CONFIGURATION_V2_SCHEMA_VERSION,
    template_variables: normalizedDeclarations,
  };
  if (!isAgentConfigurationV2WithinLimits(value)) {
    return {
      ok: false,
      code: "agent_configuration_limits_exceeded",
      message: "Agent configuration exceeds one or more v2 field or size limits",
    };
  }
  return {
    ok: true,
    value,
  };
}

function isAgentConfigurationV2(value) {
  if (!hasExactKeys(value, [
    "schema_version",
    "identity",
    "context",
    "instructions",
    "objectives",
    "voice",
    "workflows",
    "template_variables",
  ]) || value.schema_version !== AGENT_CONFIGURATION_V2_SCHEMA_VERSION) {
    return false;
  }
  const { template_variables: templateVariables, ...configurationV1 } = value;
  const { workspace_id: _workspaceId, agent_type: _agentType,
    lifecycle_status: _lifecycleStatus, ...identityV1 } = configurationV1.identity || {};
  const supportedLifecycleStatuses = new Set(["draft", "active", "archived"]);
  return isAgentConfigurationV1({
    ...configurationV1,
    identity: identityV1,
    schema_version: AGENT_CONFIGURATION_SCHEMA_VERSION,
  }) && isAgentConfigurationV2WithinLimits(value) &&
    (value.identity.lifecycle_status === null || supportedLifecycleStatuses.has(value.identity.lifecycle_status)) &&
    validateTemplateVariables(templateVariables).ok;
}

function digestAgentConfiguration(configuration) {
  if (!isAgentConfigurationV1(configuration) && !isAgentConfigurationV2(configuration)) {
    return null;
  }
  try {
    return `sha256:${crypto.createHash("sha256")
      .update(JSON.stringify(canonicalize(configuration)), "utf8")
      .digest("hex")}`;
  } catch (_) {
    return null;
  }
}

module.exports = {
  AGENT_CONFIGURATION_SCHEMA_VERSION,
  AGENT_CONFIGURATION_V2_SCHEMA_VERSION,
  buildCustomerAgentConfiguration,
  buildLegacyCallTemplateAgentConfiguration,
  digestAgentConfiguration,
  isAgentConfigurationV1,
  isAgentConfigurationV2,
  upgradeAgentConfigurationV1ToV2,
  withCustomerAgentConfiguration,
};
