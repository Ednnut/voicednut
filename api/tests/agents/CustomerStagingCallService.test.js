"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createCustomerStagingCallService } = require("../../agents/CustomerStagingCallService");
const {
  buildCustomerAgentConfiguration,
  digestAgentConfiguration,
} = require("../../agents/agentConfiguration");

describe("CustomerStagingCallService", () => {
  it("passes a digest of the exact agent snapshot into call ownership", async () => {
    const agentConfiguration = buildCustomerAgentConfiguration({
      name: "Support",
      system_prompt: "Help {{customer_name}}.",
      first_message: "Hello {{customer_name}}.",
    });
    const agent = {
      id: "agent-1",
      customer_agent_version_id: "version-3",
      agent_configuration: agentConfiguration,
      template_variables: [{
        name: "customer_name",
        type: "string",
        required: true,
        source: "runtime",
      }],
    };
    let persistedCall = null;
    let submittedOwnership = null;
    const service = createCustomerStagingCallService({
      agentService: {
        async getLatestVersionForCall() { return agent; },
      },
      validateCustomerProviderToolset: async () => true,
      getDatabase: () => ({
        async reserveCustomerCallUsage(input) {
          return { reserved: true, row: { ...input, status: "reserved" } };
        },
        async updateCustomerCallUsageStatus() {},
      }),
      getRawDatabase: () => ({
        get(sql, values, callback) {
          persistedCall = {
            call_sid: values[0],
            status: "queued",
            customer_agent_version_id: "version-3",
          };
          process.nextTick(() => callback(null, persistedCall));
        },
      }),
      async initiateCustomerCall({ payload, ownership }) {
        submittedOwnership = ownership;
        const callId = `speko_${crypto.createHash("sha256")
          .update(payload.idempotency_key)
          .digest("hex")
          .slice(0, 32)}`;
        persistedCall = {
          call_sid: callId,
          status: "queued",
          customer_agent_version_id: "version-3",
        };
        return { provider: "speko", callId, callStatus: "queued" };
      },
    });

    const response = await service.start({
      organizationId: "workspace-1",
      userId: "user-1",
      agentId: agent.id,
      number: "+15550001111",
      idempotencyKey: "test-key-1",
      variables: { customer_name: "Ari" },
      dailyLimit: 2,
    });

    assert.equal(response.status, 201);
    assert.deepEqual(submittedOwnership.agent_configuration_snapshot, agentConfiguration);
    assert.equal(
      submittedOwnership.agent_configuration_digest,
      digestAgentConfiguration(agentConfiguration),
    );
  });

  it("delegates an existing reserved row with an existing-idempotency requirement", async () => {
    let initiationCount = 0;
    let requiresExistingIdempotency = false;
    const agent = {
      id: "agent-1",
      customer_agent_version_id: "version-3",
      agent_configuration: buildCustomerAgentConfiguration({ name: "Support", system_prompt: "Help callers." }),
      template_variables: [],
    };
    const service = createCustomerStagingCallService({
      agentService: { async getLatestVersionForCall() { return agent; } },
      validateCustomerProviderToolset: async () => true,
      getDatabase: () => ({
        async reserveCustomerCallUsage(input) {
          return { reserved: false, row: { ...input, status: "reserved" } };
        },
        async updateCustomerCallUsageStatus() { return 1; },
      }),
      getRawDatabase: () => ({ get() { throw new Error("leased attempt should not read call state"); } }),
      async initiateCustomerCall({ ownership }) {
        initiationCount += 1;
        requiresExistingIdempotency = ownership.customer_retry_requires_existing_idempotency;
        const error = new Error("provider idempotency lease is held");
        error.code = "idempotency_in_progress";
        error.status = 409;
        error.uncertain = true;
        throw error;
      },
    });

    const response = await service.start({
      organizationId: "workspace-1", userId: "user-1", agentId: agent.id,
      number: "+15550001111", idempotencyKey: "same-key", dailyLimit: 2,
    });

    assert.equal(response.status, 503);
    assert.equal(response.body.error, "customer_call_outcome_unknown");
    assert.equal(initiationCount, 1);
    assert.equal(requiresExistingIdempotency, true);
  });

  it("allows an uncertain customer row to return the provider orchestrator's recovered result", async () => {
    let initiationCount = 0;
    let persistedCall = null;
    const agent = {
      id: "agent-1",
      customer_agent_version_id: "version-3",
      agent_configuration: buildCustomerAgentConfiguration({ name: "Support", system_prompt: "Help callers." }),
      template_variables: [],
    };
    const service = createCustomerStagingCallService({
      agentService: { async getLatestVersionForCall() { return agent; } },
      validateCustomerProviderToolset: async () => true,
      getDatabase: () => ({
        async reserveCustomerCallUsage(input) {
          return { reserved: false, row: { ...input, status: "uncertain" } };
        },
        async updateCustomerCallUsageStatus() { return 1; },
      }),
      getRawDatabase: () => ({
        get(_sql, values, callback) {
          process.nextTick(() => callback(null, persistedCall && persistedCall.call_sid === values[0]
            ? persistedCall : null));
        },
      }),
      async initiateCustomerCall({ payload, ownership }) {
        initiationCount += 1;
        assert.equal(ownership.customer_retry_requires_existing_idempotency, true);
        const callId = `speko_${crypto.createHash("sha256")
          .update(payload.idempotency_key).digest("hex").slice(0, 32)}`;
        persistedCall = { call_sid: callId, status: "initiated", customer_agent_version_id: "version-3" };
        return { provider: "speko", callId, callStatus: "initiated", idempotentReplay: true };
      },
    });

    const response = await service.start({
      organizationId: "workspace-1", userId: "user-1", agentId: agent.id,
      number: "+15550001111", idempotencyKey: "same-key", dailyLimit: 2,
    });

    assert.equal(response.status, 201);
    assert.equal(response.body.call.call_sid, persistedCall.call_sid);
    assert.equal(response.body.replayed, true);
    assert.equal(initiationCount, 1);
  });
});
