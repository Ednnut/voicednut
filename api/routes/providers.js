function registerSpekoReadinessRoutes(app, dependencies = {}) {
  const {
    requireAdminToken,
    config,
    getDb = () => null,
    buildSpekoAgentToolEvidence,
    buildSpekoAgentToolRuntimeReadiness,
    buildSpekoInboundAssignmentEvidence,
    buildPublicHttpUrl,
    getProviderFunctionManifest,
    connectorPackTools,
    getSpekoVoiceAdapter,
    isE164,
    resolveInboundRoute,
  } = dependencies;

  function isExplicitSpekoStagingReadEnabled() {
    return String(process.env.NODE_ENV || "").trim().toLowerCase() !== "production" &&
      String(process.env.SPEKO_WORKSPACE_ENV || "").trim().toLowerCase() === "staging";
  }

  app.get("/admin/speko/tool-readiness", requireAdminToken, async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!isExplicitSpekoStagingReadEnabled()) {
      return res.status(409).json({
        success: false,
        evidence: buildSpekoAgentToolEvidence(),
        error: "speko_staging_read_only_check_required",
      });
    }
    const agentId = String(config.speko?.agentId || "").trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(agentId)) {
      return res.status(409).json({
        success: false,
        evidence: buildSpekoAgentToolEvidence(),
        error: "speko_agent_not_configured",
      });
    }
    try {
      const requiredTools = getProviderFunctionManifest("speko", connectorPackTools)
        .map((tool) => ({ name: tool.function?.name }));
      const adapter = getSpekoVoiceAdapter();
      const [registeredTools, availableTools] = await Promise.all([
        adapter.listAgentTools(agentId, { available: false }),
        adapter.listAgentTools(agentId, { available: true }),
      ]);
      const evidence = buildSpekoAgentToolEvidence({
        requiredTools,
        registeredTools,
        availableTools,
        checkedAt: new Date().toISOString(),
      });
      const db = getDb();
      return res.status(evidence.evaluation_allowed ? 200 : 409).json({
        success: evidence.evaluation_allowed,
        agent_id: agentId,
        evidence,
        tool_runtime: buildSpekoAgentToolRuntimeReadiness({
          enabled: config.speko?.enabled === true && config.speko?.agentToolsEnabled === true,
          secret: config.speko?.agentToolWebhookSecret,
          callbackUrl: String(process.env.SPEKO_AGENT_TOOL_WEBHOOK_URL || "").trim() ||
            buildPublicHttpUrl("/webhook/speko/tools"),
          runtimeAvailable: Boolean(db?.getSpekoCallBySessionId && db?.reserveProviderEventIdempotency),
        }),
      });
    } catch (error) {
      console.warn("Failed to read staging Speko agent tool evidence:", {
        code: error?.code || "speko_agent_tools_failed",
        agent_id: agentId,
      });
      return res.status(503).json({
        success: false,
        agent_id: agentId,
        evidence: buildSpekoAgentToolEvidence(),
        error: "speko_agent_tools_unavailable",
      });
    }
  });

  app.get("/admin/speko/inbound-readiness", requireAdminToken, async (_req, res) => {
    res.set("Cache-Control", "no-store");
    if (!isExplicitSpekoStagingReadEnabled()) {
      return res.status(409).json({
        success: false,
        provider_assignment: buildSpekoInboundAssignmentEvidence(),
        error: "speko_staging_read_only_check_required",
      });
    }
    const inboundPhoneNumber = String(config.speko?.inboundPhoneNumber || "").trim();
    const agentId = String(config.speko?.agentId || "").trim();
    if (config.speko?.inboundEnabled !== true || !isE164(inboundPhoneNumber) ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(agentId)) {
      return res.status(409).json({
        success: false,
        local_route_configured: Boolean(resolveInboundRoute(inboundPhoneNumber)),
        provider_assignment: buildSpekoInboundAssignmentEvidence({
          phoneNumbers: null,
          inboundPhoneNumber,
          expectedAgentId: agentId,
        }),
        error: "speko_inbound_configuration_incomplete",
      });
    }
    try {
      const phoneNumbers = await getSpekoVoiceAdapter().listPhoneNumbers();
      const providerAssignment = buildSpekoInboundAssignmentEvidence({
        phoneNumbers,
        inboundPhoneNumber,
        expectedAgentId: agentId,
        checkedAt: new Date().toISOString(),
      });
      const localRouteConfigured = Boolean(resolveInboundRoute(inboundPhoneNumber));
      const success = providerAssignment.status === "verified" && localRouteConfigured;
      return res.status(success ? 200 : 409).json({
        success,
        local_route_configured: localRouteConfigured,
        provider_assignment: providerAssignment,
      });
    } catch (error) {
      console.warn("Failed to read staging Speko inbound assignment:", {
        code: error?.code || "speko_inbound_assignment_failed",
      });
      return res.status(503).json({
        success: false,
        local_route_configured: Boolean(resolveInboundRoute(inboundPhoneNumber)),
        provider_assignment: buildSpekoInboundAssignmentEvidence(),
        error: "speko_inbound_assignment_unavailable",
      });
    }
  });
}

module.exports = { registerSpekoReadinessRoutes };
