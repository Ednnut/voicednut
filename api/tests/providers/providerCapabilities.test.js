const assert = require("node:assert/strict");
const {
  PROVIDER_CAPABILITY_REGISTRY,
  PROVIDER_CHANNELS,
  listProviderCapabilities,
  getProviderToolCallingMode,
  providerSupportsCapability,
  resolveProviderExecutionOrder,
} = require("../../providers/providerFlowPolicy");
const providerState = require("../../providers/providerState");

describe("provider capability registry", () => {
  it("is the source for provider selection support lists", () => {
    for (const channel of Object.values(PROVIDER_CHANNELS)) {
      assert.deepEqual(
        providerState.getSupportedProviders(channel),
        Object.keys(PROVIDER_CAPABILITY_REGISTRY[channel]),
      );
    }
  });

  it("declares only application-integrated call capabilities", () => {
    assert.equal(providerSupportsCapability("call", "speko", "outbound_voice"), true);
    assert.equal(providerSupportsCapability("call", "speko", "inbound_voice"), true);
    assert.equal(providerSupportsCapability("call", "speko", "status_webhooks"), true);
    assert.equal(providerSupportsCapability("call", "speko", "digit_capture"), false);
    assert.equal(providerSupportsCapability("call", "speko", "payment_native"), false);
    assert.equal(providerSupportsCapability("call", "vonage", "digit_capture"), false);
    assert.equal(
      providerSupportsCapability("call", "vonage", "digit_capture", {
        vonageDtmfWebhookEnabled: true,
      }),
      true,
    );
    assert.deepEqual(listProviderCapabilities("call", "unknown"), []);
  });

  it("declares the execution bridge each voice provider supports", () => {
    assert.equal(getProviderToolCallingMode("twilio"), "native_runtime");
    assert.equal(getProviderToolCallingMode("vonage"), "native_runtime");
    assert.equal(getProviderToolCallingMode("plivo"), "native_runtime");
    assert.equal(getProviderToolCallingMode("speko"), "signed_webhook");
    assert.equal(getProviderToolCallingMode("unknown"), "unsupported");
  });

  it("excludes providers that lack a requested capability", () => {
    const plan = resolveProviderExecutionOrder({
      channel: "call",
      providers: ["speko", "twilio"],
      readiness: { speko: true, twilio: true },
      requestedFlow: "outbound_voice",
      requiredCapabilities: ["digit_capture"],
      failoverEnabled: false,
    });
    assert.deepEqual(plan.blocked_providers, [
      {
        provider: "speko",
        reason: "capability_unsupported",
        capability: "digit_capture",
        score: null,
      },
    ]);
    assert.deepEqual(plan.attempt_order, ["twilio"]);
  });

  it("blocks Plivo and Vonage before dialing when they lack a required capability", () => {
    const plan = resolveProviderExecutionOrder({
      channel: "call",
      providers: ["plivo", "vonage"],
      readiness: { plivo: true, vonage: true },
      requestedFlow: "outbound_voice",
      requiredCapabilities: ["transfer"],
      failoverEnabled: false,
    });

    assert.deepEqual(plan.blocked_providers.map(({ provider, reason, capability }) => ({
      provider,
      reason,
      capability,
    })), [
      { provider: "plivo", reason: "capability_unsupported", capability: "transfer" },
      { provider: "vonage", reason: "capability_unsupported", capability: "transfer" },
    ]);
    assert.deepEqual(plan.attempt_order, []);
  });
});
