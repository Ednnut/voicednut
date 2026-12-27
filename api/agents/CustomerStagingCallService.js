"use strict";

const crypto = require("crypto");
const { digestAgentConfiguration } = require("./agentConfiguration");
const { resolveTemplatePreview } = require("./templateVariables");

function queryOne(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, values, (error, row) => error ? reject(error) : resolve(row || null));
  });
}

function result(status, body) {
  return { status, body };
}

function errorResult(status, code, message, requestId) {
  return result(status, {
    success: false,
    error: code,
    message,
    request_id: requestId || null,
  });
}

class CustomerStagingCallService {
  constructor(options = {}) {
    if (
      typeof options.getDatabase !== "function" ||
      typeof options.getRawDatabase !== "function" ||
      !options.agentService
    ) {
      throw new TypeError("CustomerStagingCallService requires database and agent services");
    }
    this.getDatabase = options.getDatabase;
    this.getRawDatabase = options.getRawDatabase;
    this.agentService = options.agentService;
    this.validateCustomerProviderToolset = options.validateCustomerProviderToolset;
    this.initiateCustomerCall = options.initiateCustomerCall;
  }

  async start({
    organizationId,
    userId,
    agentId,
    number,
    idempotencyKey,
    variables = {},
    dailyLimit,
    requestId,
  }) {
    let agent;
    try {
      agent = await this.agentService.getLatestVersionForCall({
        agentId,
        organizationId,
      });
    } catch (error) {
      console.error("customer_test_call_agent_load_failed", {
        request_id: requestId || null,
        code: error?.code || "database_error",
      });
      return errorResult(500, "customer_test_call_unavailable", "Unable to load the workspace agent", requestId);
    }
    if (!agent) {
      return errorResult(404, "customer_agent_not_found", "Agent not found", requestId);
    }

    const instructions = agent.agent_configuration?.instructions || {};
    const rawSystemPrompt = instructions.system_prompt || agent.system_prompt;
    const rawGreeting = instructions.greeting || agent.first_message;
    const systemPreview = resolveTemplatePreview({
      text: rawSystemPrompt,
      declarations: agent.template_variables || [],
      values: variables,
      useExamples: false,
    });
    const greetingPreview = resolveTemplatePreview({
      text: rawGreeting,
      declarations: agent.template_variables || [],
      values: variables,
      useExamples: false,
    });
    if (!systemPreview.ok || !greetingPreview.ok || systemPreview.unresolved_secret_references.length ||
        greetingPreview.unresolved_secret_references.length) {
      return errorResult(
        422,
        "customer_agent_variables_invalid",
        "Provide valid values for the required agent template variables; unresolved secret references are unavailable",
        requestId,
      );
    }
    const systemPrompt = systemPreview.rendered;
    const greeting = greetingPreview.rendered;

    try {
      // Customer calls remain deny-all for tools. Fail closed if the configured provider agent
      // has an enabled provider-side tool or the read-only inspection cannot be completed.
      if (
        typeof this.validateCustomerProviderToolset !== "function" ||
        await this.validateCustomerProviderToolset() !== true
      ) {
        return errorResult(
          503,
          "customer_call_tools_not_authorized",
          "Customer calls are unavailable while provider tools are enabled",
          requestId,
        );
      }
    } catch (error) {
      console.error("customer_test_call_tool_preflight_failed", {
        request_id: requestId || null,
        code: error?.code || "provider_preflight_failed",
      });
      return errorResult(
        503,
        "customer_call_tools_not_authorized",
        "Customer calls are unavailable until provider tool authorization can be verified",
        requestId,
      );
    }

    const idempotencyKeyHash = crypto.createHash("sha256")
      .update(`${organizationId}:${idempotencyKey}`)
      .digest("hex");
    const providerIdempotencyKey = `customer_${idempotencyKeyHash}`;
    const callSid = `speko_${crypto.createHash("sha256")
      .update(providerIdempotencyKey)
      .digest("hex")
      .slice(0, 32)}`;
    const requestHash = crypto.createHash("sha256")
      .update(JSON.stringify([
        organizationId,
        agentId,
        agent.customer_agent_version_id,
        number,
        systemPrompt,
        greeting,
        Object.entries(variables).sort(([left], [right]) => left.localeCompare(right)),
      ]))
      .digest("hex");

    let reservation;
    try {
      const database = this.getDatabase();
      if (typeof database?.reserveCustomerCallUsage !== "function") {
        return errorResult(
          503,
          "customer_call_usage_unavailable",
          "Staging call usage storage is unavailable",
          requestId,
        );
      }
      reservation = await database.reserveCustomerCallUsage({
        organization_id: organizationId,
        user_id: userId,
        customer_agent_id: agent.id,
        customer_agent_version_id: agent.customer_agent_version_id,
        idempotency_key_hash: idempotencyKeyHash,
        request_hash: requestHash,
        call_sid: callSid,
        daily_limit: dailyLimit,
      });
    } catch (error) {
      console.error("customer_test_call_reservation_failed", {
        request_id: requestId || null,
        code: error?.code || "database_error",
      });
      return errorResult(
        503,
        "customer_call_usage_unavailable",
        "Unable to reserve a staging call attempt",
        requestId,
      );
    }

    if (!reservation?.row) {
      return errorResult(
        429,
        "customer_staging_daily_limit_reached",
        "The workspace staging call limit has been reached",
        requestId,
      );
    }
    if (reservation.row.request_hash !== requestHash || reservation.row.call_sid !== callSid) {
      return errorResult(
        409,
        "idempotency_conflict",
        "This Idempotency-Key was already used for a different call request",
        requestId,
      );
    }
    const existingUsageStatus = String(reservation.row.status || "").toLowerCase();
    if (existingUsageStatus === "failed") {
      return errorResult(
        409,
        "customer_call_attempt_failed",
        "This call attempt failed; use a new Idempotency-Key for a new attempt",
        requestId,
      );
    }

    if (!["reserved", "uncertain", "submitted", "completed"].includes(existingUsageStatus)) {
      return errorResult(
        503,
        "customer_call_outcome_unknown",
        "The saved call outcome could not be verified; retry with the same Idempotency-Key",
        requestId,
      );
    }

    if (["submitted", "completed"].includes(existingUsageStatus)) {
      try {
        const existingCall = await queryOne(this.getRawDatabase(), `
          SELECT call_sid, status, customer_agent_version_id FROM calls
          WHERE call_sid = ? AND organization_id = ? AND customer_agent_id = ?
          LIMIT 1
        `, [callSid, organizationId, agent.id]);
        if (!existingCall || (existingCall.customer_agent_version_id || null) !==
            (reservation.row.customer_agent_version_id || null)) {
          await this.getDatabase().updateCustomerCallUsageStatus(
            organizationId,
            idempotencyKeyHash,
            "uncertain",
          );
          return errorResult(
            503,
            "customer_call_outcome_unknown",
            "The saved call record is incomplete; retry with the same Idempotency-Key",
            requestId,
          );
        }
        return result(200, {
          success: true,
          call: {
            call_sid: existingCall.call_sid,
            status: existingCall.status,
            provider: "speko",
            customer_agent_version_id: existingCall.customer_agent_version_id || null,
          },
          replayed: true,
          request_id: requestId || null,
        });
      } catch (error) {
        console.error("customer_test_call_replay_failed", {
          request_id: requestId || null,
          code: error?.code || "database_error",
        });
        return errorResult(
          503,
          "customer_call_outcome_unknown",
          "Unable to verify the saved call; retry with the same Idempotency-Key",
          requestId,
        );
      }
    }

    let providerAccepted = false;
    try {
      const resultValue = await this.initiateCustomerCall({
        payload: {
          number,
          prompt: systemPrompt,
          first_message: greeting,
          preferred_provider: "speko",
          idempotency_key: providerIdempotencyKey,
        },
        requestId: requestId || null,
        ownership: {
          organization_id: organizationId,
          customer_agent_id: agent.id,
          customer_agent_version_id: reservation.row.customer_agent_version_id || null,
          agent_configuration_snapshot: agent.agent_configuration,
          agent_configuration_digest: digestAgentConfiguration(agent.agent_configuration),
          customer_user_id: userId,
          customer_retry_requires_existing_idempotency: reservation.reserved !== true,
        },
      });
      providerAccepted = true;
      if (resultValue?.provider !== "speko" || resultValue?.callId !== callSid) {
        await this.getDatabase().updateCustomerCallUsageStatus(
          organizationId,
          idempotencyKeyHash,
          "uncertain",
        );
        return errorResult(
          503,
          "customer_call_outcome_unknown",
          "The provider result could not be matched to this workspace call; retry with the same Idempotency-Key",
          requestId,
        );
      }
      const persistedCall = await queryOne(this.getRawDatabase(), `
        SELECT call_sid, status, customer_agent_version_id FROM calls
        WHERE call_sid = ? AND organization_id = ? AND customer_agent_id = ?
        LIMIT 1
      `, [callSid, organizationId, agent.id]);
      if (!persistedCall || (persistedCall.customer_agent_version_id || null) !==
          (reservation.row.customer_agent_version_id || null)) {
        await this.getDatabase().updateCustomerCallUsageStatus(
          organizationId,
          idempotencyKeyHash,
          "uncertain",
        );
        return errorResult(
          503,
          "customer_call_outcome_unknown",
          "The call was submitted but its workspace record could not be verified; retry with the same Idempotency-Key",
          requestId,
        );
      }
      await this.getDatabase().updateCustomerCallUsageStatus(
        organizationId,
        idempotencyKeyHash,
        "submitted",
      );
      return result(201, {
        success: true,
        call: {
          call_sid: callSid,
          status: persistedCall.status || resultValue.callStatus || "queued",
          provider: "speko",
          customer_agent_version_id: persistedCall.customer_agent_version_id || null,
        },
        replayed: resultValue.idempotentReplay === true,
        request_id: requestId || null,
      });
    } catch (error) {
      const uncertain = providerAccepted || error?.uncertain === true || [
        "speko_outcome_unknown",
        "outbound_call_outcome_unknown",
        "outbound_persistence_failed",
        "idempotency_in_progress",
        "speko_idempotency_outcome_unknown",
      ].includes(String(error?.code || ""));
      try {
        await this.getDatabase().updateCustomerCallUsageStatus(
          organizationId,
          idempotencyKeyHash,
          uncertain ? "uncertain" : "failed",
        );
        if (!uncertain) {
          await this.getDatabase().updateCallStatus(callSid, "failed", {
            error_code: "customer_staging_call_failed",
          }).catch(() => {});
        }
      } catch (persistenceError) {
        console.error("customer_test_call_result_persist_failed", {
          request_id: requestId || null,
          code: persistenceError?.code || "database_error",
        });
      }
      console.error("customer_test_call_failed", {
        request_id: requestId || null,
        code: error?.code || "provider_call_failed",
        uncertain,
      });
      if (uncertain) {
        return errorResult(
          503,
          "customer_call_outcome_unknown",
          "The call outcome could not be confirmed; retry with the same Idempotency-Key",
          requestId,
        );
      }
      return errorResult(
        502,
        "customer_staging_call_failed",
        "The staging test call could not be started",
        requestId,
      );
    }
  }
}

function createCustomerStagingCallService(options) {
  return new CustomerStagingCallService(options);
}

module.exports = {
  CustomerStagingCallService,
  createCustomerStagingCallService,
};
