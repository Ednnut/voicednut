"use strict";

const assert = require("node:assert/strict");
const {
  buildCustomerAgentConfiguration,
  buildLegacyCallTemplateAgentConfiguration,
  isAgentConfigurationV1,
} = require("../../agents/agentConfiguration");

describe("agent configuration v1 contract", () => {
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
});
