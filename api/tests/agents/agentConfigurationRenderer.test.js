"use strict";

const assert = require("node:assert/strict");
const { renderAgentConfiguration } = require("../../agents/agentConfigurationRenderer");
const { upgradeAgentConfigurationV1ToV2, buildCustomerAgentConfiguration } = require("../../agents/agentConfiguration");

function configuration() {
  const v1 = buildCustomerAgentConfiguration({ name: "Support", system_prompt: "Help {{account_key}}." });
  return upgradeAgentConfigurationV1ToV2(v1, [{
    name: "account_key", type: "string", required: true, source: "secret_reference",
    secret_reference: "workspace.account.key",
  }], { workspace_id: "workspace-1", agent_type: "customer", lifecycle_status: "draft" }).value;
}

describe("agent configuration compatibility preview", () => {
  it("returns deterministic canonical output and a source digest", () => {
    const source = configuration();
    const reordered = JSON.parse(JSON.stringify(source));
    reordered.identity = Object.fromEntries(Object.entries(reordered.identity).reverse());
    const first = renderAgentConfiguration({
      configuration: source, targetCapabilities: ["voice.basic", "vars.symbolic_secret"],
      requiredCapabilities: ["voice.basic"], optionalCapabilities: ["vars.symbolic_secret"],
    });
    const second = renderAgentConfiguration({
      configuration: reordered, targetCapabilities: ["vars.symbolic_secret", "voice.basic"],
      requiredCapabilities: ["voice.basic"], optionalCapabilities: ["vars.symbolic_secret"],
    });
    assert.deepEqual(first, second);
    assert.match(first.sourceConfigurationHash, /^sha256:[a-f0-9]{64}$/);
    assert.equal(first.config.template_variables[0].secret_reference, "workspace.account.key");
    assert.equal(JSON.stringify(first).includes("secret-value"), false);
  });

  it("blocks a missing required capability and warns about an optional one", () => {
    const result = renderAgentConfiguration({
      configuration: configuration(), targetCapabilities: [],
      requiredCapabilities: ["voice.transfer"], optionalCapabilities: ["voice.recording"],
    });
    assert.equal(result.config, null);
    assert.deepEqual(result.requiredMissing, ["voice.transfer"]);
    assert.deepEqual(result.unsupported, ["voice.recording", "voice.transfer"]);
    assert.deepEqual(result.warnings, [{ code: "optional_capability_unsupported", capability: "voice.recording" }]);
  });

  it("returns a bounded invalid-configuration result and rejects malformed capability declarations", () => {
    const invalid = renderAgentConfiguration({ configuration: { schema_version: 2 }, targetCapabilities: [] });
    assert.equal(invalid.config, null);
    assert.equal(invalid.error, "agent_configuration_invalid");
    assert.equal(invalid.sourceConfigurationHash, null);
    assert.throws(() => renderAgentConfiguration({ configuration: configuration(), targetCapabilities: ["bad capability"] }), TypeError);
  });
});
