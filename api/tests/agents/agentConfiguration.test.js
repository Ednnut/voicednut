"use strict";

const assert = require("node:assert/strict");
const {
  buildCustomerAgentConfiguration,
  digestAgentConfiguration,
  buildLegacyCallTemplateAgentConfiguration,
  isAgentConfigurationV1,
  isAgentConfigurationV2,
  upgradeAgentConfigurationV1ToV2,
  withCustomerAgentConfiguration,
} = require("../../agents/agentConfiguration");
const { resolveTemplatePreview } = require("../../agents/templateVariables");

describe("agent configuration v1 contract", () => {
  it("digests valid configurations deterministically independent of object key order", () => {
    const configuration = buildCustomerAgentConfiguration({
      name: "Support",
      system_prompt: "Help callers.",
    });
    const reordered = {
      schema_version: configuration.schema_version,
      voice: { model_preference: configuration.voice.model_preference },
      objectives: { profile: configuration.objectives.profile, tags: configuration.objectives.tags },
      instructions: {
        greeting: configuration.instructions.greeting,
        system_prompt: configuration.instructions.system_prompt,
      },
      context: { business_id: configuration.context.business_id },
      identity: {
        description: configuration.identity.description,
        name: configuration.identity.name,
      },
      workflows: {
        payment: {
          messages: { ...configuration.workflows.payment.messages },
          policy: configuration.workflows.payment.policy,
          description: configuration.workflows.payment.description,
          currency: configuration.workflows.payment.currency,
          amount: configuration.workflows.payment.amount,
          connector: configuration.workflows.payment.connector,
          enabled: configuration.workflows.payment.enabled,
          supported: configuration.workflows.payment.supported,
        },
        digit_capture: { ...configuration.workflows.digit_capture },
      },
    };
    assert.match(digestAgentConfiguration(configuration), /^sha256:[a-f0-9]{64}$/);
    assert.equal(digestAgentConfiguration(configuration), digestAgentConfiguration(reordered));
    assert.notEqual(
      digestAgentConfiguration(configuration),
      digestAgentConfiguration({
        ...configuration,
        instructions: { ...configuration.instructions, system_prompt: "Different prompt." },
      }),
    );
    assert.equal(digestAgentConfiguration({ schema_version: 99 }), null);
  });

  it("builds a valid configuration from both current storage models", () => {
    const customer = buildCustomerAgentConfiguration({
      name: "Support",
      description: "Customer support",
      system_prompt: "Help callers.",
      first_message: "Hello.",
    });
    const operator = buildLegacyCallTemplateAgentConfiguration({
      name: "Operator script",
      prompt: "Help callers.",
      first_message: "Hello.",
      expected_length: "6",
      payment_policy: { confirmation_required: true },
    });

    assert.equal(isAgentConfigurationV1(customer), true);
    assert.equal(isAgentConfigurationV1(operator), true);
  });

  it("rejects malformed or unknown nested fields before a snapshot is consumed", () => {
    const valid = buildLegacyCallTemplateAgentConfiguration({
      name: "Operator script",
      prompt: "Help callers.",
      first_message: "Hello.",
    });

    const malformedCases = [
      { ...valid, schema_version: 2 },
      { ...valid, provider: "speko" },
      { ...valid, identity: { ...valid.identity, name: 7 } },
      {
        ...valid,
        objectives: { ...valid.objectives, tags: ["valid", 4] },
      },
      {
        ...valid,
        workflows: {
          ...valid.workflows,
          digit_capture: {
            ...valid.workflows.digit_capture,
            requires_otp: "true",
          },
        },
      },
      {
        ...valid,
        workflows: {
          ...valid.workflows,
          payment: {
            ...valid.workflows.payment,
            enabled: false,
            messages: null,
          },
        },
      },
      {
        ...valid,
        workflows: {
          ...valid.workflows,
          payment: {
            ...valid.workflows.payment,
            messages: {
              ...valid.workflows.payment.messages,
              extra: "unexpected",
            },
          },
        },
      },
    ];

    for (const value of malformedCases) {
      assert.equal(isAgentConfigurationV1(value), false);
    }
  });

  it("rejects non-record values", () => {
    for (const value of [null, [], "configuration", 1]) {
      assert.equal(isAgentConfigurationV1(value), false);
    }
  });

  it("adds validated typed variables through an explicit v1-to-v2 conversion", () => {
    const v1 = buildCustomerAgentConfiguration({
      name: "Support",
      system_prompt: "Help {{customer_name}} with {{account_key}}.",
    });
    const declarations = [
      { name: "customer_name", type: "string", required: true, example_value: "Taylor" },
      {
        name: "account_key",
        type: "string",
        required: true,
        source: "secret_reference",
        secret_reference: "workspace.account.key",
      },
    ];

    const converted = upgradeAgentConfigurationV1ToV2(v1, declarations);

    assert.equal(converted.ok, true);
    assert.equal(isAgentConfigurationV1(v1), true);
    assert.equal(converted.value.schema_version, 2);
    assert.equal(isAgentConfigurationV2(converted.value), true);
    assert.equal(converted.value.template_variables[0].source, "runtime");
    assert.equal(converted.value.template_variables[1].secret_reference, "workspace.account.key");
    const preview = resolveTemplatePreview({
      text: converted.value.instructions.system_prompt,
      declarations: converted.value.template_variables,
    });
    assert.equal(preview.rendered, "Help Taylor with [secret reference not resolved in preview].");
    assert.deepEqual(preview.unresolved_secret_references, ["account_key"]);
  });

  it("enforces documented v2 field and collection limits without narrowing v1 reads", () => {
    const base = buildCustomerAgentConfiguration({ name: "Support" });
    const atLimits = {
      ...base,
      identity: { name: "n".repeat(120), description: "d".repeat(2000) },
      context: { business_id: "b".repeat(120) },
      instructions: { system_prompt: "p".repeat(12000), greeting: "g".repeat(12000) },
      objectives: {
        tags: Array.from({ length: 50 }, () => "t".repeat(120)),
        profile: "r".repeat(120),
      },
      voice: { model_preference: "m".repeat(120) },
    };
    const accepted = upgradeAgentConfigurationV1ToV2(atLimits, []);
    assert.equal(accepted.ok, true);
    assert.equal(isAgentConfigurationV2(accepted.value), true);

    const overlongPrompt = {
      ...atLimits,
      instructions: { ...atLimits.instructions, system_prompt: "p".repeat(12001) },
    };
    assert.equal(isAgentConfigurationV1(overlongPrompt), true);
    assert.equal(upgradeAgentConfigurationV1ToV2(overlongPrompt, []).code, "agent_configuration_limits_exceeded");

    const tooManyTags = {
      ...atLimits,
      objectives: { ...atLimits.objectives, tags: Array.from({ length: 51 }, () => "tag") },
    };
    assert.equal(isAgentConfigurationV1(tooManyTags), true);
    assert.equal(upgradeAgentConfigurationV1ToV2(tooManyTags, []).code, "agent_configuration_limits_exceeded");

    const oversizedPolicy = {
      ...base,
      workflows: {
        ...base.workflows,
        payment: { ...base.workflows.payment, policy: { note: "x".repeat(66000) } },
      },
    };
    assert.equal(isAgentConfigurationV1(oversizedPolicy), true);
    assert.equal(upgradeAgentConfigurationV1ToV2(oversizedPolicy, []).code, "agent_configuration_limits_exceeded");
  });

  it("rejects invalid declarations and unknown v2 fields without changing v1", () => {
    const v1 = buildCustomerAgentConfiguration({ name: "Support" });
    assert.deepEqual(
      upgradeAgentConfigurationV1ToV2(v1, [{ name: "BadName", type: "string", required: true }]),
      {
        ok: false,
        code: "template_variables_invalid",
        message: "Variable names must be unique lowercase identifiers with a supported type and required flag",
      },
    );
    const converted = upgradeAgentConfigurationV1ToV2(v1, []);
    assert.equal(converted.ok, true);
    assert.equal(isAgentConfigurationV2({ ...converted.value, extra: true }), false);
    assert.equal(isAgentConfigurationV2({
      ...converted.value,
      template_variables: [{
        name: "api_key",
        type: "string",
        required: true,
        source: "secret_reference",
        secret_reference: "workspace.account.key",
        default_value: "raw-secret",
      }],
    }), false);
    const cyclicPolicy = {
      ...v1,
      workflows: {
        ...v1.workflows,
        payment: { ...v1.workflows.payment, policy: {} },
      },
    };
    cyclicPolicy.workflows.payment.policy.self = cyclicPolicy.workflows.payment.policy;
    assert.equal(
      upgradeAgentConfigurationV1ToV2(cyclicPolicy, []).code,
      "agent_configuration_not_serializable",
    );
  });

  it("exposes v2 alongside the existing customer v1 projection", () => {
    const agent = withCustomerAgentConfiguration({
      id: "agent-1",
      organization_id: "workspace-1",
      name: "Support",
      status: "draft",
      template_variables_json: JSON.stringify([
        { name: "customer_name", type: "string", required: true },
      ]),
    });
    assert.equal(isAgentConfigurationV1(agent.agent_configuration), true);
    assert.equal(isAgentConfigurationV2(agent.agent_configuration_v2), true);
    assert.equal(agent.agent_configuration_v2.template_variables[0].name, "customer_name");
    assert.deepEqual(agent.agent_configuration_v2.identity, {
      name: "Support",
      description: null,
      workspace_id: "workspace-1",
      agent_type: "customer",
      lifecycle_status: "draft",
    });
    assert.equal(isAgentConfigurationV2({
      ...agent.agent_configuration_v2,
      identity: { ...agent.agent_configuration_v2.identity, unexpected: true },
    }), false);
    assert.equal(isAgentConfigurationV2({
      ...agent.agent_configuration_v2,
      identity: { ...agent.agent_configuration_v2.identity, lifecycle_status: "released" },
    }), false);
    const malformed = withCustomerAgentConfiguration({
      name: "Legacy",
      template_variables_json: "not-json",
    });
    assert.equal(isAgentConfigurationV1(malformed.agent_configuration), true);
    assert.equal(malformed.agent_configuration_v2, null);
  });
});
