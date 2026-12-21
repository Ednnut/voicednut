"use strict";

const AGENT_CONFIGURATION_SCHEMA_VERSION = 1;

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
  if (typeof templateVariables === "string") {
    try { templateVariables = JSON.parse(templateVariables); } catch (_) { templateVariables = []; }
  }
  if (!Array.isArray(templateVariables)) templateVariables = [];
  return {
    ...result,
    template_variables: templateVariables,
    agent_configuration: buildCustomerAgentConfiguration(agent),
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

module.exports = {
  AGENT_CONFIGURATION_SCHEMA_VERSION,
  buildCustomerAgentConfiguration,
  buildLegacyCallTemplateAgentConfiguration,
  isAgentConfigurationV1,
  withCustomerAgentConfiguration,
};
