const assert = require("node:assert/strict");
const sqlite3 = require("sqlite3").verbose();
const request = require("supertest");
const config = require("../../config");
const { app, __testables } = require("../../app");
const { createDraftUpdateOperation } = require("../../agents/spekoDraftUpdateStore");

describe("Speko agent management routes", () => {
  const priorAdminToken = config.admin.apiToken;
  const priorAdminUserTokens = config.admin.userTokens;
  const priorAdminUserScopes = config.admin.userScopes;
  const priorNamedScopesEnforced = config.admin.namedScopesEnforced;
  const priorSpekoConfig = {
    callControlEnabled: config.speko.callControlEnabled,
    brokerId: config.speko.brokerId,
    agentId: config.speko.agentId,
    agentVersion: config.speko.agentVersion,
    agentToolsEnabled: config.speko.agentToolsEnabled,
    agentToolWebhookSecret: config.speko.agentToolWebhookSecret,
    agentReleaseGateRequired: config.speko.agentReleaseGateRequired,
  };
  const priorOperators = config.telegram.operatorUserIds;
  const priorPublicHttpBaseUrl = config.server.publicHttpBaseUrl;
  const priorPublicWsBaseUrl = config.server.publicWsBaseUrl;
  const adminToken = "speko-agent-management-test-token";
  let adapter;

  before(() => {
    config.admin.apiToken = adminToken;
  });

  beforeEach(() => {
    let liveVersion = 5;
    adapter = {
      getAgent: async () => ({ version_number: liveVersion }),
      listAgentVersions: async () => [2, 5, 6].map((version_number) => ({ version_number })),
      getAgentDraft: async () => ({
        has_draft: true,
        stale: false,
        draft_version_number: 4,
        changed_fields: ["systemPrompt"],
      }),
      deployAgentDraft: async () => ({ published_draft: true, version_number: 5 }),
      rollbackAgent: async (_agentId, targetVersion) => {
        liveVersion = 6;
        return { version_number: 6, restored: targetVersion };
      },
    };
    __testables.setSpekoVoiceAdapterForTests(adapter);
  });

  afterEach(() => {
    __testables.setSpekoVoiceAdapterForTests(null);
  });

  after(() => {
    config.admin.apiToken = priorAdminToken;
    config.admin.userTokens = priorAdminUserTokens;
    config.admin.userScopes = priorAdminUserScopes;
    config.admin.namedScopesEnforced = priorNamedScopesEnforced;
    config.speko.callControlEnabled = priorSpekoConfig.callControlEnabled;
    config.speko.brokerId = priorSpekoConfig.brokerId;
    config.speko.agentId = priorSpekoConfig.agentId;
    config.speko.agentVersion = priorSpekoConfig.agentVersion;
    config.speko.agentToolsEnabled = priorSpekoConfig.agentToolsEnabled;
    config.speko.agentToolWebhookSecret = priorSpekoConfig.agentToolWebhookSecret;
    config.speko.agentReleaseGateRequired = priorSpekoConfig.agentReleaseGateRequired;
    config.telegram.operatorUserIds = priorOperators;
    config.server.publicHttpBaseUrl = priorPublicHttpBaseUrl;
    config.server.publicWsBaseUrl = priorPublicWsBaseUrl;
  });

  it("normalizes script-level Speko agent settings into version snapshots", () => {
    const script = __testables.normalizeScriptTemplateRecord({
      id: 7,
      name: "Sales",
      speko_agent_id: " agent_sales ",
      speko_agent_version: "3",
    });
    assert.equal(script.speko_agent_id, "agent_sales");
    assert.equal(script.speko_agent_version, 3);
    const snapshot = __testables.buildCallTemplateVersionSnapshot(script);
    assert.equal(snapshot.speko_agent_id, "agent_sales");
    assert.equal(snapshot.speko_agent_version, 3);
  });

  it("projects call-template fields into a versioned agent configuration without merging provider or lifecycle data", () => {
    const script = __testables.normalizeScriptTemplateRecord({
      id: 9,
      name: "Renewal",
      description: "Customer renewal calls",
      prompt: "Confirm the renewal details.",
      first_message: "Hello from Voicednut.",
      business_id: "business_7",
      voice_model: "legacy_voice_model",
      speko_agent_id: "agent_renewal",
      speko_agent_version: "6",
      objective_tags: ["collect_payment"],
      supports_payment: true,
      supports_digit_capture: null,
      requires_otp: true,
      default_profile: "support",
      expected_length: 6,
      allow_terminator: true,
      terminator_char: "#",
      payment_enabled: true,
      payment_connector: "stripe",
      payment_amount: "25.50",
      payment_currency: "USD",
      payment_description: "Renewal fee",
      payment_policy: { confirmation_required: true },
      payment_start_message: "Starting payment.",
      payment_success_message: "Payment received.",
      payment_failure_message: "Payment failed.",
      payment_retry_message: "Please try again.",
      lifecycle_state: "review",
    });

    const snapshot = __testables.buildCallTemplateVersionSnapshot(script);
    assert.deepEqual(snapshot.agent_configuration, {
      schema_version: 1,
      identity: { name: "Renewal", description: "Customer renewal calls" },
      context: { business_id: "business_7" },
      instructions: {
        system_prompt: "Confirm the renewal details.",
        greeting: "Hello from Voicednut.",
      },
      objectives: { tags: ["collect_payment"], profile: "support" },
      voice: { model_preference: "legacy_voice_model" },
      workflows: {
        digit_capture: {
          supported: null,
          requires_otp: true,
          expected_length: 6,
          allow_terminator: true,
          terminator_char: "#",
        },
        payment: {
          supported: true,
          enabled: true,
          connector: "stripe",
          amount: "25.50",
          currency: "USD",
          description: "Renewal fee",
          policy: { confirmation_required: true },
          messages: {
            start: "Starting payment.",
            success: "Payment received.",
            failure: "Payment failed.",
            retry: "Please try again.",
          },
        },
      },
    });
    assert.equal(snapshot.speko_agent_id, "agent_renewal");
    assert.equal(snapshot.speko_agent_version, 6);
    assert.equal(snapshot.lifecycle_state, "review");
    assert.equal("speko_agent_version" in snapshot.agent_configuration, false);

    const changedProjection = {
      ...snapshot.agent_configuration,
      identity: { ...snapshot.agent_configuration.identity, name: "Ignored projection edit" },
    };
    assert.deepEqual(
      __testables.buildCallTemplateSnapshotDiff(
        snapshot,
        { ...snapshot, agent_configuration: changedProjection },
      ),
      [],
    );
  });

  it("simulates a selected immutable script version without contacting a provider", async () => {
    const scriptId = 17;
    const currentScript = __testables.normalizeScriptTemplateRecord({
      id: scriptId,
      name: "Versioned support",
      prompt: "Current prompt for {customer}.",
      first_message: "Current greeting for {customer}.",
      version: 2,
    });
    const oldVersion = __testables.normalizeScriptTemplateRecord({
      id: scriptId,
      name: "Versioned support",
      prompt: "Saved v1 prompt for {customer}.",
      first_message: "Saved v1 greeting for {customer}.",
      version: 1,
    });
    const oldSnapshot = __testables.buildCallTemplateVersionSnapshot(oldVersion);
    const persistedRuns = [];
    __testables.setDbForTests({
      getCallTemplateById: async () => currentScript,
      getCallTemplateVersion: async (_id, version) => version === 1
        ? { version: 1, snapshot: JSON.stringify(oldSnapshot) }
        : null,
      createCallTemplateTestRun: async (run) => {
        persistedRuns.push(run);
        return run.run_id;
      },
    });

    try {
      const selectedVersion = await request(app)
        .get(`/api/call-scripts/${scriptId}/versions/1`)
        .set("x-admin-token", adminToken);
      assert.equal(selectedVersion.status, 200);
      assert.equal(selectedVersion.body.version, 1);
      assert.equal(
        selectedVersion.body.script.prompt,
        "Saved v1 prompt for {customer}.",
      );

      const missingVersion = await request(app)
        .get(`/api/call-scripts/${scriptId}/versions/3`)
        .set("x-admin-token", adminToken);
      assert.equal(missingVersion.status, 404);

      const historical = await request(app)
        .post(`/api/call-scripts/${scriptId}/simulate?version=1`)
        .set("x-admin-token", adminToken)
        .send({ variables: { customer: "Ari" } });
      assert.equal(historical.status, 200);
      assert.equal(historical.body.simulation.script_version, 1);
      assert.equal(historical.body.simulation.validation_status, "passed");
      assert.match(historical.body.simulation.test_run_id, /^[a-f0-9-]{36}$/i);
      assert.equal(
        historical.body.simulation.rendered_prompt,
        "Saved v1 prompt for Ari.",
      );
      assert.equal(
        historical.body.simulation.rendered_first_message,
        "Saved v1 greeting for Ari.",
      );

      const latest = await request(app)
        .post(`/api/call-scripts/${scriptId}/simulate`)
        .set("x-admin-token", adminToken)
        .send({ variables: { customer: "Ari" } });
      assert.equal(latest.status, 200);
      assert.equal(latest.body.simulation.script_version, 2);
      assert.equal(latest.body.simulation.validation_status, "passed");
      assert.equal(
        latest.body.simulation.rendered_prompt,
        "Current prompt for Ari.",
      );

      const missingVariables = await request(app)
        .post(`/api/call-scripts/${scriptId}/simulate`)
        .set("x-admin-token", adminToken)
        .send({ variables: {} });
      assert.equal(missingVariables.status, 200);
      assert.equal(missingVariables.body.simulation.validation_status, "failed");
      assert.equal(missingVariables.body.simulation.missing_variables.length, 1);

      const missing = await request(app)
        .post(`/api/call-scripts/${scriptId}/simulate?version=3`)
        .set("x-admin-token", adminToken)
        .send({ variables: {} });
      assert.equal(missing.status, 404);
      assert.equal(missing.body.error, "Script version not found");

      const invalid = await request(app)
        .post(`/api/call-scripts/${scriptId}/simulate?version=0`)
        .set("x-admin-token", adminToken)
        .send({ variables: {} });
      assert.equal(invalid.status, 400);
      assert.equal(persistedRuns.length, 3);
      assert.equal(persistedRuns[0].status, "passed");
      assert.equal(persistedRuns[0].template_version, 1);
      assert.equal(persistedRuns[0].missing_variable_count, 0);
      assert.equal("variables" in persistedRuns[0], false);
      assert.equal("rendered_prompt" in persistedRuns[0], false);
      assert.equal(persistedRuns[2].status, "failed");
      assert.equal(persistedRuns[2].missing_variable_count, 1);
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("returns a bounded Speko draft summary behind admin authentication", async () => {
    adapter.getAgentDraftSummary = async (agentId) => ({
      agent_id: agentId,
      has_draft: true,
      stale: false,
      draft_version_number: 4,
      changed_fields: ["systemPrompt"],
      live_deployment_unchanged: true,
    });

    const denied = await request(app).get("/admin/speko/agents/agent_1/draft/summary");
    assert.equal(denied.status, 403);

    const response = await request(app)
      .get("/admin/speko/agents/agent_1/draft/summary")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.body.summary.changed_fields, ["systemPrompt"]);
  });

  it("requires admin authentication for agent draft management", async () => {
    const response = await request(app).get("/admin/speko/agents/agent_1/draft");
    assert.equal(response.status, 403);
  });

  it("returns agent catalog with only a listed configured default agent", async () => {
    adapter.listAgents = async () => [{ id: "agent_1", name: "Agent One" }];
    config.speko.agentId = "agent_1";
    const response = await request(app)
      .get("/admin/speko/agents")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.agents, [{ id: "agent_1", name: "Agent One" }]);
    assert.equal(response.body.default_agent_id, "agent_1");
  });

  it("returns bounded metadata-only call history for the selected agent", async () => {
    let requestArgs;
    adapter.listAgentCalls = async (agentId, params) => {
      requestArgs = { agentId, params };
      return {
        calls: [{
          id: "session_123",
          call_id: "internal_call_123",
          agent_id: agentId,
          status: "ended",
          kind: "cascade",
          language: "en-US",
          created_at: "2026-12-15T12:00:00.000Z",
          ended_at: "2026-12-15T12:01:00.000Z",
          duration_seconds: 60,
          recording_status: "ready",
          phone_number: "+12015550123",
          transcript: { entries: [{ text: "private call content" }] },
        }],
        next_cursor: "2026-12-15T12:00:00.000Z",
      };
    };

    const denied = await request(app).get("/admin/speko/agents/agent_1/calls");
    assert.equal(denied.status, 403);

    const response = await request(app)
      .get("/admin/speko/agents/agent_1/calls?limit=8&cursor=2026-12-15T12%3A00%3A00.000Z&since=2026-12-01T00%3A00%3A00.000Z")
      .set("x-admin-token", adminToken);

    assert.equal(response.status, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(requestArgs, {
      agentId: "agent_1",
      params: {
        limit: 8,
        cursor: "2026-12-15T12:00:00.000Z",
        since: "2026-12-01T00:00:00.000Z",
      },
    });
    assert.deepEqual(response.body.calls, [{
      id: "session_123",
      status: "ended",
      kind: "cascade",
      language: "en-US",
      created_at: "2026-12-15T12:00:00.000Z",
      ended_at: "2026-12-15T12:01:00.000Z",
      duration_seconds: 60,
      recording_status: "ready",
    }]);
    assert.doesNotMatch(JSON.stringify(response.body), /internal_call_123|12015550123|private call content/);
  });

  it("rejects invalid agent-call pagination before contacting Speko", async () => {
    let requested = false;
    adapter.listAgentCalls = async () => {
      requested = true;
      return { calls: [], next_cursor: null };
    };

    const response = await request(app)
      .get("/admin/speko/agents/agent_1/calls?limit=101")
      .set("x-admin-token", adminToken);

    assert.equal(response.status, 400);
    assert.equal(requested, false);
  });

  it("rejects provider call pages that exceed the requested bound", async () => {
    adapter.listAgentCalls = async () => ({
      calls: [
        {
          id: "session_1",
          status: "ended",
          kind: "cascade",
          language: "en-US",
          created_at: "2026-12-15T12:00:00.000Z",
          ended_at: null,
          duration_seconds: null,
          recording_status: null,
        },
        {
          id: "session_2",
          status: "ended",
          kind: "cascade",
          language: "en-US",
          created_at: "2026-12-15T12:00:00.000Z",
          ended_at: null,
          duration_seconds: null,
          recording_status: null,
        },
      ],
      next_cursor: null,
    });

    const response = await request(app)
      .get("/admin/speko/agents/agent_1/calls?limit=1")
      .set("x-admin-token", adminToken);

    assert.equal(response.status, 502);
    assert.equal(response.body.error, "speko_agent_calls_invalid_response");
  });

  it("does not query the provider for tool evidence outside the explicit staging gate", async () => {
    const priorWorkspaceEnv = process.env.SPEKO_WORKSPACE_ENV;
    const priorNodeEnv = process.env.NODE_ENV;
    const priorAgentId = config.speko.agentId;
    let providerReads = 0;
    adapter.listAgentTools = async () => {
      providerReads += 1;
      return [];
    };
    config.speko.agentId = "agent_staging";
    process.env.NODE_ENV = "test";
    delete process.env.SPEKO_WORKSPACE_ENV;
    try {
      const response = await request(app)
        .get("/admin/speko/tool-readiness")
        .set("x-admin-token", adminToken);
      assert.equal(response.status, 409);
      assert.equal(response.body.evidence.status, "unknown");
      assert.equal(response.body.evidence.simulation_mode, "unknown");
      assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(providerReads, 0);
    } finally {
      config.speko.agentId = priorAgentId;
      if (priorWorkspaceEnv === undefined) delete process.env.SPEKO_WORKSPACE_ENV;
      else process.env.SPEKO_WORKSPACE_ENV = priorWorkspaceEnv;
      if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = priorNodeEnv;
    }
  });

  it("reads only selected-agent tool catalog evidence in explicitly marked staging", async () => {
    const priorWorkspaceEnv = process.env.SPEKO_WORKSPACE_ENV;
    const priorNodeEnv = process.env.NODE_ENV;
    const priorAgentId = config.speko.agentId;
    const providerReads = [];
    adapter.listAgentTools = async (...args) => {
      providerReads.push(args);
      return [];
    };
    config.speko.agentId = "agent_staging";
    process.env.NODE_ENV = "test";
    process.env.SPEKO_WORKSPACE_ENV = "staging";
    try {
      const response = await request(app)
        .get("/admin/speko/tool-readiness")
        .set("x-admin-token", adminToken);
      assert.equal(response.status, 409);
      assert.equal(response.body.evidence.status, "partial");
      assert.equal(response.body.evidence.simulation_mode, "unknown");
      assert.equal(response.body.evidence.evaluation_allowed, false);
      assert.equal(response.body.success, false);
      assert.deepEqual(providerReads, [
        ["agent_staging", { available: false }],
        ["agent_staging", { available: true }],
      ]);
    } finally {
      config.speko.agentId = priorAgentId;
      if (priorWorkspaceEnv === undefined) delete process.env.SPEKO_WORKSPACE_ENV;
      else process.env.SPEKO_WORKSPACE_ENV = priorWorkspaceEnv;
      if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = priorNodeEnv;
    }
  });

  it("verifies inbound provider assignment only in staging and never mutates the number", async () => {
    const priorWorkspaceEnv = process.env.SPEKO_WORKSPACE_ENV;
    const priorNodeEnv = process.env.NODE_ENV;
    const priorAgentId = config.speko.agentId;
    const priorInboundEnabled = config.speko.inboundEnabled;
    const priorInboundPhoneNumber = config.speko.inboundPhoneNumber;
    const priorInboundRoutes = config.inbound.routes;
    const calls = [];
    adapter.listPhoneNumbers = async () => {
      calls.push("list");
      return [{ e164: "+12015550123", agentId: "agent_staging" }];
    };
    config.speko.agentId = "agent_staging";
    config.speko.inboundEnabled = true;
    config.speko.inboundPhoneNumber = "+12015550123";
    config.inbound.routes = { "+12015550123": { label: "staging" } };
    process.env.NODE_ENV = "test";
    process.env.SPEKO_WORKSPACE_ENV = "staging";
    try {
      const response = await request(app)
        .get("/admin/speko/inbound-readiness")
        .set("x-admin-token", adminToken);
      assert.equal(response.status, 200);
      assert.equal(response.body.success, true);
      assert.equal(response.body.provider_assignment.status, "verified");
      assert.equal(response.body.local_route_configured, true);
      assert.equal(response.headers["cache-control"], "no-store");
      assert.deepEqual(calls, ["list"]);
      assert.doesNotMatch(JSON.stringify(response.body), /12015550123|agent_staging/);
    } finally {
      config.speko.agentId = priorAgentId;
      config.speko.inboundEnabled = priorInboundEnabled;
      config.speko.inboundPhoneNumber = priorInboundPhoneNumber;
      config.inbound.routes = priorInboundRoutes;
      if (priorWorkspaceEnv === undefined) delete process.env.SPEKO_WORKSPACE_ENV;
      else process.env.SPEKO_WORKSPACE_ENV = priorWorkspaceEnv;
      if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = priorNodeEnv;
    }
  });

  it("fails inbound readiness closed for provider-agent mismatch or missing local route", async () => {
    const priorWorkspaceEnv = process.env.SPEKO_WORKSPACE_ENV;
    const priorNodeEnv = process.env.NODE_ENV;
    const priorAgentId = config.speko.agentId;
    const priorInboundEnabled = config.speko.inboundEnabled;
    const priorInboundPhoneNumber = config.speko.inboundPhoneNumber;
    const priorInboundRoutes = config.inbound.routes;
    const reads = [];
    adapter.listPhoneNumbers = async () => {
      reads.push("list");
      return [{ e164: "+12015550123", agentId: "agent_other" }];
    };
    config.speko.agentId = "agent_staging";
    config.speko.inboundEnabled = true;
    config.speko.inboundPhoneNumber = "+12015550123";
    config.inbound.routes = { "+12015550123": { label: "staging" } };
    process.env.NODE_ENV = "test";
    process.env.SPEKO_WORKSPACE_ENV = "staging";
    try {
      const mismatch = await request(app)
        .get("/admin/speko/inbound-readiness")
        .set("x-admin-token", adminToken);
      assert.equal(mismatch.status, 409);
      assert.equal(mismatch.body.provider_assignment.status, "failed");
      assert.equal(mismatch.body.provider_assignment.reason, "number_agent_assignment_mismatch");
      assert.equal(mismatch.body.local_route_configured, true);

      adapter.listPhoneNumbers = async () => {
        reads.push("list");
        return [{ e164: "+12015550123", agentId: "agent_staging" }];
      };
      config.inbound.routes = {};
      const missingRoute = await request(app)
        .get("/admin/speko/inbound-readiness")
        .set("x-admin-token", adminToken);
      assert.equal(missingRoute.status, 409);
      assert.equal(missingRoute.body.provider_assignment.status, "verified");
      assert.equal(missingRoute.body.local_route_configured, false);
      assert.equal(missingRoute.body.success, false);
      assert.deepEqual(reads, ["list", "list"]);
      assert.doesNotMatch(JSON.stringify([mismatch.body, missingRoute.body]), /12015550123|agent_staging|agent_other/);
    } finally {
      config.speko.agentId = priorAgentId;
      config.speko.inboundEnabled = priorInboundEnabled;
      config.speko.inboundPhoneNumber = priorInboundPhoneNumber;
      config.inbound.routes = priorInboundRoutes;
      if (priorWorkspaceEnv === undefined) delete process.env.SPEKO_WORKSPACE_ENV;
      else process.env.SPEKO_WORKSPACE_ENV = priorWorkspaceEnv;
      if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = priorNodeEnv;
    }
  });

  it("does not read inbound numbers outside the explicit staging gate", async () => {
    const priorWorkspaceEnv = process.env.SPEKO_WORKSPACE_ENV;
    const priorNodeEnv = process.env.NODE_ENV;
    let providerReads = 0;
    adapter.listPhoneNumbers = async () => {
      providerReads += 1;
      return [];
    };
    process.env.NODE_ENV = "test";
    delete process.env.SPEKO_WORKSPACE_ENV;
    try {
      const response = await request(app)
        .get("/admin/speko/inbound-readiness")
        .set("x-admin-token", adminToken);
      assert.equal(response.status, 409);
      assert.equal(response.body.provider_assignment.status, "unknown");
      assert.equal(providerReads, 0);
    } finally {
      if (priorWorkspaceEnv === undefined) delete process.env.SPEKO_WORKSPACE_ENV;
      else process.env.SPEKO_WORKSPACE_ENV = priorWorkspaceEnv;
      if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = priorNodeEnv;
    }
  });

  it("serves read-only model catalog validation for an agent to admins", async () => {
    const calls = [];
    adapter.validateAgentModelCatalog = async (agentId, options) => {
      calls.push([agentId, options]);
      return {
        agent_id: agentId,
        status: "partially_verified",
        source: "speko_router_model_catalog",
        checks: [{ layer: "s2s", status: "not_verified" }],
      };
    };
    const denied = await request(app).get("/admin/speko/agents/agent_1/catalog-validation");
    assert.equal(denied.status, 403);
    const response = await request(app)
      .get("/admin/speko/agents/agent_1/catalog-validation?phone_call=1")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.equal(response.body.validation.status, "partially_verified");
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(calls, [["agent_1", { phoneCall: true }]]);
  });

  it("preflights a pinned agent version, voice, and destination before a call", async () => {
    const resolved = [];
    adapter.validateConfig = (options) => assert.deepEqual(options, { requireAgent: false });
    adapter.resolveAgent = async (agentId, options) => {
      resolved.push(["agent", agentId, options]);
      return { id: agentId };
    };
    adapter.resolveAgentVersion = async (agentId, versionNumber) => {
      resolved.push(["versions", agentId, versionNumber]);
      return { version_number: 3, status: "draft" };
    };
    adapter.resolveVoice = async (voiceId) => { resolved.push(["voice", voiceId]); return voiceId; };
    const response = await request(app)
      .get("/admin/speko/call-preflight")
      .query({ agent_id: "agent_1", agent_version: "3", voice_id: "voice_1", number: "+12015550123" })
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.deepEqual(response.body.checks.map((check) => [check.key, check.ready]), [
      ["provider", true], ["agent", true], ["agent_version", true], ["voice", true], ["destination", true],
    ]);
    assert.deepEqual(resolved, [
      ["agent", "agent_1", { refresh: true }],
      ["versions", "agent_1", 3],
      ["voice", "voice_1"],
    ]);
    assert.equal(response.headers["cache-control"], "no-store");
  });

  it("reports a deleted agent after forcing a fresh dispatch-boundary lookup", async () => {
    let versionLookups = 0;
    adapter.validateConfig = () => true;
    adapter.resolveAgent = async (agentId, options) => {
      assert.equal(agentId, "agent_deleted");
      assert.deepEqual(options, { refresh: true });
      throw Object.assign(new Error("provider detail"), {
        code: "speko_agent_not_found",
        status: 404,
      });
    };
    adapter.resolveAgentVersion = async () => { versionLookups += 1; };

    const response = await request(app)
      .get("/admin/speko/call-preflight")
      .query({ agent_id: "agent_deleted", agent_version: "3", number: "+12015550123" })
      .set("x-admin-token", adminToken);

    assert.equal(response.status, 409);
    assert.deepEqual(response.body.checks.find((check) => check.key === "agent"), {
      key: "agent",
      ready: false,
      code: "speko_agent_not_found",
    });
    assert.equal(versionLookups, 0);
    assert.doesNotMatch(JSON.stringify(response.body), /provider detail|agent_deleted/);
  });

  it("blocks a call preflight when its pinned agent version is no longer available", async () => {
    adapter.validateConfig = () => true;
    adapter.resolveAgent = async (agentId) => ({ id: agentId });
    adapter.resolveAgentVersion = async () => {
      throw Object.assign(new Error("not found"), { code: "speko_agent_version_not_found", status: 404 });
    };

    const response = await request(app)
      .get("/admin/speko/call-preflight")
      .query({ agent_id: "agent_1", agent_version: "3", number: "+12015550123" })
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 409);
    assert.deepEqual(response.body.checks.find((check) => check.key === "agent_version"), {
      key: "agent_version", ready: false, code: "speko_agent_version_not_found",
    });
  });

  it("reports catalog compatibility as advisory during call preflight", async () => {
    adapter.validateConfig = () => true;
    adapter.resolveAgent = async (agentId) => ({ id: agentId });
    adapter.resolveVoice = async (voiceId) => voiceId;
    const catalogCalls = [];
    adapter.validateAgentModelCatalog = async (agentId, options) => {
      catalogCalls.push([agentId, options]);
      return { agent_id: agentId, status: "partially_verified", checks: [] };
    };

    const response = await request(app)
      .get("/admin/speko/call-preflight")
      .query({ agent_id: "agent_1", voice_id: "voice_1", number: "+12015550123", catalog: "1" })
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.deepEqual(response.body.checks.at(-1), {
      key: "model_catalog", ready: true, status: "partially_verified",
    });
    assert.deepEqual(catalogCalls, [["agent_1", { phoneCall: true }]]);
  });

  it("keeps a call preflight ready when optional catalog validation is unavailable", async () => {
    adapter.validateConfig = () => true;
    adapter.resolveAgent = async (agentId) => ({ id: agentId });
    adapter.resolveVoice = async (voiceId) => voiceId;
    adapter.validateAgentModelCatalog = async () => {
      throw Object.assign(new Error("private provider detail"), { code: "speko_catalog_unavailable" });
    };

    const response = await request(app)
      .get("/admin/speko/call-preflight")
      .query({ agent_id: "agent_1", voice_id: "voice_1", number: "+12015550123", catalog: "1" })
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.deepEqual(response.body.checks.at(-1), {
      key: "model_catalog", ready: true, status: "unavailable", code: "speko_catalog_unavailable",
    });
    assert.doesNotMatch(JSON.stringify(response.body), /private provider detail/);
  });

  it("reports unavailable agent and voice resources without exposing provider details", async () => {
    adapter.validateConfig = () => true;
    adapter.resolveAgent = async () => { throw Object.assign(new Error("private detail"), { code: "speko_agent_not_found" }); };
    adapter.resolveVoice = async () => { throw Object.assign(new Error("private detail"), { code: "speko_voice_not_found" }); };
    const response = await request(app)
      .get("/admin/speko/call-preflight")
      .query({ agent_id: "missing", voice_id: "missing", number: "not-a-number" })
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 409);
    assert.deepEqual(response.body.checks.map((check) => check.code), [
      undefined, "speko_agent_not_found", "speko_voice_not_found", "invalid_phone_number",
    ]);
    assert.doesNotMatch(JSON.stringify(response.body), /private detail/);
  });

  it("returns each provider's shared call-tool manifest without exposing implementations", async () => {
    const speko = await request(app)
      .get("/admin/call-tools?provider=speko")
      .set("x-admin-token", adminToken);
    assert.equal(speko.status, 200);
    assert.equal(speko.body.mode, "signed_webhook");
    assert.deepEqual(speko.body.tools.map((tool) => tool.name), [
      "kb_search", "runbook_lookup", "policy_lookup", "product_doc_lookup",
    ]);
    assert(speko.body.tools.every((tool) => tool.class === "read"));
    assert.equal(speko.body.tools[0].implementation, undefined);
    assert.equal(speko.headers["cache-control"], "no-store");

    const twilio = await request(app)
      .get("/admin/call-tools?provider=twilio")
      .set("x-admin-token", adminToken);
    assert.equal(twilio.status, 200);
    assert.equal(twilio.body.mode, "native_runtime");
    assert(twilio.body.tools.length > speko.body.tools.length);
  });

  it("reports bounded Speko callback readiness without exposing secrets or URLs", async () => {
    const previousUrl = process.env.SPEKO_AGENT_TOOL_WEBHOOK_URL;
    process.env.SPEKO_AGENT_TOOL_WEBHOOK_URL = "https://user:password@tools.example.test/private?token=hidden";
    config.speko.enabled = true;
    config.speko.agentToolsEnabled = true;
    config.speko.agentToolWebhookSecret = "test-agent-tool-secret";
    try {
      const response = await request(app)
        .get("/admin/call-tools?provider=speko")
        .set("x-admin-token", adminToken);
      assert.equal(response.status, 200);
      assert.equal(response.body.tool_runtime.status, "not_ready");
      assert.deepEqual(response.body.tool_runtime.checks.map(({ key, ready, status }) => [key, ready, status]), [
        ["enabled", true, "ready"],
        ["signature_secret", true, "ready"],
        ["callback_url", false, "invalid_or_unconfigured"],
        ["runtime", false, "unavailable"],
      ]);
      assert.doesNotMatch(JSON.stringify(response.body), /password|hidden|tools\.example\.test|test-agent-tool-secret/);
    } finally {
      if (previousUrl === undefined) delete process.env.SPEKO_AGENT_TOOL_WEBHOOK_URL;
      else process.env.SPEKO_AGENT_TOOL_WEBHOOK_URL = previousUrl;
    }
  });

  it("shows transport origins and marks readiness evidence as configuration-only", async () => {
    config.server.publicHttpBaseUrl = "https://user:secret@api.example.test:8443/private/path?token=hidden";
    config.server.publicWsBaseUrl = "wss://socket.example.test:9443/private/path?token=hidden";
    const response = await request(app)
      .get("/admin/provider")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.body.speko_readiness.evidence, "configuration_only");
    assert.equal(response.body.speko_readiness.live_verified, false);
    assert.equal(response.body.speko_readiness.checked_at, undefined);
    assert.equal(response.body.speko_readiness.evidence_age_seconds, undefined);
    assert.equal(response.body.speko_release_readiness.provider_evidence, "unknown");
    assert.equal(response.body.speko_release_readiness.live_verified, false);
    assert.equal(response.body.speko_release_readiness.status, "blocked");
    assert.equal(response.body.speko_release_readiness.agent_tool_runtime.evidence, "configuration_only");
    assert.equal(response.body.speko_release_readiness.agent_tool_runtime.selected_agent_tool_availability, "unknown");
    assert.equal(response.body.speko_release_readiness.agent_tool_runtime.simulation_mode, "unknown");
    assert.equal(response.body.speko_inbound_readiness.evidence, "configuration_only");
    assert.equal(response.body.speko_inbound_readiness.live_verified, false);
    assert.equal(response.body.speko_inbound_readiness.provider_route_assignment, "unknown");
    assert.doesNotMatch(JSON.stringify(response.body.speko_inbound_readiness), /\+\d{7,}/);
    assert.equal(response.body.speko_readiness.transports.http_origin, "https://api.example.test:8443");
    assert.equal(response.body.speko_readiness.transports.websocket_origin, "wss://socket.example.test:9443");
    assert.doesNotMatch(JSON.stringify(response.body.speko_readiness), /secret|private|token=|user/);
  });

  it("installs only explicitly confirmed shared knowledge tools and is safe to repeat", async () => {
    const previousUrl = process.env.SPEKO_AGENT_TOOL_WEBHOOK_URL;
    process.env.SPEKO_AGENT_TOOL_WEBHOOK_URL = "https://api.example.test/webhook/speko/tools";
    config.speko.agentToolsEnabled = true;
    config.speko.agentToolWebhookSecret = "test-agent-tool-secret";
    const installed = [];
    adapter.listAgentTools = async () => installed;
    adapter.createAgentTool = async (agentId, params) => {
      assert.equal(agentId, "agent_1");
      installed.push({ name: params.name, description: params.description, parameters: params.parameters, source: { kind: "webhook", url: params.source.url } });
      return { name: params.name };
    };
    try {
      const denied = await request(app)
        .post("/admin/speko/agents/agent_1/tools/sync-knowledge")
        .set("x-admin-token", adminToken)
        .send({});
      assert.equal(denied.status, 400);

      const first = await request(app)
        .post("/admin/speko/agents/agent_1/tools/sync-knowledge")
        .set("x-admin-token", adminToken)
        .send({ confirm_agent_tool_sync: "agent_1" });
      assert.equal(first.status, 200);
      assert.equal(first.body.created.length, 4);
      assert(installed.every((tool) => tool.source.url === "https://api.example.test/webhook/speko/tools"));

      const second = await request(app)
        .post("/admin/speko/agents/agent_1/tools/sync-knowledge")
        .set("x-admin-token", adminToken)
        .send({ confirm_agent_tool_sync: "agent_1" });
      assert.equal(second.status, 200);
      assert.equal(second.body.created.length, 0);
      assert.equal(second.body.already_present.length, 4);
      assert.equal(installed.length, 4);
      installed[0].source.url = "https://untrusted.example/tools";
      const conflict = await request(app)
        .post("/admin/speko/agents/agent_1/tools/sync-knowledge")
        .set("x-admin-token", adminToken)
        .send({ confirm_agent_tool_sync: "agent_1" });
      assert.equal(conflict.status, 409);
      assert.deepEqual(conflict.body.conflicts, ["kb_search"]);
      assert.equal(installed.length, 4);
      const availability = await request(app)
        .get("/admin/call-tools?provider=speko&agent_id=agent_1")
        .set("x-admin-token", adminToken);
      assert.equal(availability.status, 200);
      assert(availability.body.agent_tools.every((tool) => tool.configured));
    } finally {
      if (previousUrl === undefined) delete process.env.SPEKO_AGENT_TOOL_WEBHOOK_URL;
      else process.env.SPEKO_AGENT_TOOL_WEBHOOK_URL = previousUrl;
    }
  });

  it("creates an agent from a script template only after explicit admin confirmation", async () => {
    let createParams = null;
    adapter.resolveVoice = async (voice) => voice;
    adapter.createAgent = async (params) => {
      createParams = params;
      return { id: "agent_from_script", name: params.name, voice: params.voice, intent: params.intent };
    };

    const denied = await request(app).post("/admin/speko/agents").send({
      name: "Script Agent",
      systemPrompt: "Be helpful.",
      intent: { language: "en" },
      confirm_create_agent: "Script Agent",
    });
    assert.equal(denied.status, 403);
    assert.equal(createParams, null);

    const unconfirmed = await request(app)
      .post("/admin/speko/agents")
      .set("x-admin-token", adminToken)
      .send({ name: "Script Agent", systemPrompt: "Be helpful.", intent: { language: "en" } });
    assert.equal(unconfirmed.status, 400);
    assert.equal(createParams, null);

    const created = await request(app)
      .post("/admin/speko/agents")
      .set("x-admin-token", adminToken)
      .send({
        name: "Script Agent",
        systemPrompt: "Be helpful.",
        voice: "voice_1",
        intent: { language: "en-US", optimizeFor: "quality" },
        confirm_create_agent: "Script Agent",
        unexpected_field: "not forwarded",
      });
    assert.equal(created.status, 201);
    assert.deepEqual(createParams, {
      name: "Script Agent",
      systemPrompt: "Be helpful.",
      voice: "voice_1",
      intent: { language: "en-US", optimizeFor: "quality" },
    });
    assert.deepEqual(created.body.agent, {
      id: "agent_from_script",
      name: "Script Agent",
      voice: "voice_1",
      intent: { language: "en-US", optimizeFor: "quality" },
    });
    assert.equal("systemPrompt" in created.body.agent, false);
  });

  it("marks lost create responses as uncertain so the bot tells admins to refresh before retrying", async () => {
    adapter.createAgent = async () => {
      const error = new TypeError("fetch failed");
      throw error;
    };
    const response = await request(app)
      .post("/admin/speko/agents")
      .set("x-admin-token", adminToken)
      .send({
        name: "Uncertain Agent",
        systemPrompt: "Be helpful.",
        intent: { language: "en" },
        confirm_create_agent: "Uncertain Agent",
      });
    assert.equal(response.status, 503);
    assert.equal(response.body.error, "speko_agent_create_outcome_unknown");
    assert.equal(response.body.uncertain, true);
  });

  it("keeps the Speko TTS voice catalog response shape explicit", async () => {
    adapter.listTtsVoices = async () => ({ voices: [{ id: "voice_1" }], providers: [] });
    const response = await request(app)
      .get("/admin/speko/tts/voices")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.voices, { voices: [{ id: "voice_1" }], providers: [] });
  });

  it("prevents caching authenticated Speko administration responses", async () => {
    const response = await request(app)
      .get("/admin/speko/agents/agent_1/draft")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.headers["cache-control"], "no-store");
  });

  it("authenticates and delegates Speko draft and version operations", async () => {
    const calls = [];
    __testables.setDbForTests({ logServiceHealth: async () => {} });
    try {
      adapter.updateAgentDraft = async (agentId, body) => {
        calls.push(["update", agentId, body]);
        return { has_draft: true, draft_version_number: 5, changed_fields: Object.keys(body) };
      };
      adapter.discardAgentDraft = async (agentId) => {
        calls.push(["discard", agentId]);
        return { has_draft: false };
      };
      adapter.listAgentVersions = async (agentId) => {
        calls.push(["versions", agentId]);
        return [{ version_number: 3 }];
      };

      const deniedUpdate = await request(app)
        .put("/admin/speko/agents/agent_1/draft")
        .send({ systemPrompt: "Draft only" });
      const deniedDiscard = await request(app)
        .delete("/admin/speko/agents/agent_1/draft");
      const deniedVersions = await request(app)
        .get("/admin/speko/agents/agent_1/versions");
      assert.equal(deniedUpdate.status, 403);
      assert.equal(deniedDiscard.status, 403);
      assert.equal(deniedVersions.status, 403);
      assert.deepEqual(calls, []);

      const updated = await request(app)
        .put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", adminToken)
        .send({ systemPrompt: "Draft only" });
      const discarded = await request(app)
        .delete("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", adminToken);
      const versions = await request(app)
        .get("/admin/speko/agents/agent_1/versions")
        .set("x-admin-token", adminToken);

      assert.equal(updated.status, 200);
      assert.equal(updated.headers["cache-control"], "no-store");
      assert.equal(discarded.status, 200);
      assert.equal(discarded.headers["cache-control"], "no-store");
      assert.equal(versions.status, 200);
      assert.equal(versions.headers["cache-control"], "no-store");
      assert.deepEqual(calls, [
        ["update", "agent_1", { systemPrompt: "Draft only" }],
        ["discard", "agent_1"],
        ["versions", "agent_1"],
      ]);
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("rejects a stale expected draft version before any provider update or audit write", async () => {
    let providerWrites = 0;
    let auditWrites = 0;
    adapter.getAgentDraft = async () => ({
      has_draft: true,
      stale: false,
      draft_version_number: 6,
    });
    adapter.updateAgentDraft = async () => {
      providerWrites += 1;
      return { has_draft: true, draft_version_number: 7 };
    };
    __testables.setDbForTests({
      logServiceHealth: async (serviceName) => {
        if (serviceName === "speko_agent_lifecycle") auditWrites += 1;
      },
    });
    try {
      const response = await request(app)
        .put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", adminToken)
        .send({
          name: "Updated",
          expected_draft_version: 5,
          audit_reason: "manual_draft_edit",
        });

      assert.equal(response.status, 409);
      assert.equal(response.body.error, "speko_agent_draft_version_conflict");
      assert.equal(response.body.expected_draft_version, 5);
      assert.equal(response.body.current_draft_version, 6);
      assert.equal(providerWrites, 0);
      assert.equal(auditWrites, 0);
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("serializes concurrent draft updates for an agent within this API process", async () => {
    let providerWrites = 0;
    let enterUpdate;
    let releaseUpdate;
    const updateEntered = new Promise((resolve) => {
      enterUpdate = resolve;
    });
    const updateGate = new Promise((resolve) => {
      releaseUpdate = resolve;
    });
    adapter.getAgentDraft = async () => ({
      has_draft: true,
      stale: false,
      draft_version_number: 4,
    });
    adapter.updateAgentDraft = async () => {
      providerWrites += 1;
      enterUpdate();
      await updateGate;
      return { has_draft: true, draft_version_number: 5 };
    };
    __testables.setDbForTests({ logServiceHealth: async () => {} });
    try {
      const firstPromise = request(app)
        .put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", adminToken)
        .send({ name: "First", expected_draft_version: 4 })
        .then((response) => response);
      await updateEntered;
      const second = await request(app)
        .put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", adminToken)
        .send({ name: "Second", expected_draft_version: 4 });
      releaseUpdate();
      const first = await firstPromise;

      assert.equal(first.status, 200);
      assert.equal(second.status, 409);
      assert.equal(second.body.error, "speko_agent_draft_update_in_progress");
      assert.equal(providerWrites, 1);
    } finally {
      releaseUpdate();
      __testables.setDbForTests(null);
    }
  });

  it("uses a database-wide draft update claim and retains uncertain updates until explicit reconciliation", async () => {
    const database = new sqlite3.Database(":memory:");
    await new Promise((resolve, reject) => database.exec(`
      CREATE TABLE speko_agent_draft_update_operations (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, actor_id TEXT, expected_draft_version INTEGER,
        resulting_draft_version INTEGER, status TEXT NOT NULL, error_code TEXT,
        requested_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        completed_at DATETIME);
      CREATE UNIQUE INDEX one_active_draft_update ON speko_agent_draft_update_operations(agent_id)
        WHERE status IN ('requested', 'validating', 'in_progress', 'outcome_unknown', 'reconciliation_required');
      CREATE TABLE speko_agent_release_operations (
        id TEXT PRIMARY KEY, agent_id TEXT, operation_type TEXT, status TEXT,
        observed_live_version INTEGER, completed_at DATETIME);
    `, (error) => error ? reject(error) : resolve()));
    __testables.setDbForTests({ db: database, logServiceHealth: async () => {} });
    let providerWrites = 0;
    adapter.getAgentDraft = async () => ({ has_draft: true, stale: false, draft_version_number: 4 });
    adapter.updateAgentDraft = async () => {
      providerWrites += 1;
      throw new TypeError("transport disconnected after request");
    };
    try {
      await new Promise((resolve, reject) => database.run(`INSERT INTO speko_agent_release_operations
        (id, agent_id, operation_type, status) VALUES ('release-active-for-draft-claim', 'agent_2', 'deploy', 'outcome_unknown')`,
      (error) => error ? reject(error) : resolve()));
      const blockedByRelease = await createDraftUpdateOperation(database, {
        id: "draft-blocked-by-release", agentId: "agent_2", expectedDraftVersion: 4,
      });
      assert.deepEqual(blockedByRelease, { created: false, conflict: true });

      const uncertain = await request(app).put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", adminToken).set("x-request-id", "draft-update-unknown-1")
        .send({ name: "First", expected_draft_version: 4 });
      assert.equal(uncertain.status, 502);
      assert.equal(uncertain.body.uncertain, true);
      assert.equal(uncertain.body.request_id, "draft-update-unknown-1");
      const stored = await new Promise((resolve, reject) => database.get(
        "SELECT status FROM speko_agent_draft_update_operations WHERE id = ?",
        ["draft-update-unknown-1"], (error, row) => error ? reject(error) : resolve(row)));
      assert.equal(stored.status, "outcome_unknown");

      const crossInstanceClaim = await createDraftUpdateOperation(database, {
        id: "draft-update-other-instance", agentId: "agent_1", expectedDraftVersion: 4,
      });
      assert.deepEqual(crossInstanceClaim, { created: false, conflict: true });
      const retry = await request(app).put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", adminToken).set("x-request-id", "draft-update-retry")
        .send({ name: "Retry", expected_draft_version: 4 });
      assert.equal(retry.status, 409);
      assert.equal(providerWrites, 1);

      const missingObservation = await request(app).post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
        .set("x-admin-token", adminToken)
        .send({ related_request_id: "draft-update-unknown-1", outcome: "confirmed_not_applied" });
      assert.equal(missingObservation.status, 400);
      const mismatchedObservation = await request(app).post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
        .set("x-admin-token", adminToken)
        .send({ related_request_id: "draft-update-unknown-1", outcome: "confirmed_not_applied",
          observed_draft_version: 5 });
      assert.equal(mismatchedObservation.status, 409);

      const reconciled = await request(app).post("/admin/speko/agents/agent_1/lifecycle-reconciliation")
        .set("x-admin-token", adminToken)
        .send({ related_request_id: "draft-update-unknown-1", outcome: "confirmed_not_applied",
          observed_draft_version: 4 });
      assert.equal(reconciled.status, 201);
      assert.equal(reconciled.body.draft_operation.status, "failed");
      adapter.updateAgentDraft = async () => {
        providerWrites += 1;
        return { has_draft: true, draft_version_number: 5 };
      };
      const accepted = await request(app).put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", adminToken).set("x-request-id", "draft-update-after-reconcile")
        .send({ name: "Retry", expected_draft_version: 4 });
      assert.equal(accepted.status, 200);
      assert.equal(providerWrites, 2);
      const history = await request(app).get("/admin/speko/agents/agent_1/draft-operations?limit=10")
        .set("x-admin-token", adminToken);
      assert.equal(history.status, 200);
      assert.deepEqual(history.body.operations.map((operation) => operation.status).sort(), ["failed", "succeeded"]);
    } finally {
      __testables.setDbForTests(null);
      await new Promise((resolve) => database.close(resolve));
    }
  });

  it("audits draft edits by authenticated actor without storing configuration values", async () => {
    const previousUserTokens = config.admin.userTokens;
    config.admin.userTokens = {
      "agent-editor": "named-agent-editor-token-with-at-least-32-chars",
    };
    const rows = [];
    let updatePayload;
    __testables.setDbForTests({
      logServiceHealth: async (serviceName, status, details) => {
        rows.unshift({
          service_name: serviceName,
          status,
          details: JSON.stringify(details),
          timestamp: "2026-12-16T00:00:00.000Z",
        });
      },
      db: {
        all: (_sql, params, callback) => callback(null, rows
          .filter((row) => row.service_name === params[0])
          .filter((row) => JSON.parse(row.details).agent_id === params[1])
          .slice(0, params[2])),
      },
    });
    adapter.updateAgentDraft = async (_agentId, payload) => {
      updatePayload = payload;
      return { has_draft: true, draft_version_number: 6, changed_fields: ["systemPrompt"] };
    };

    try {
      const response = await request(app)
        .put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", "named-agent-editor-token-with-at-least-32-chars")
        .send({
          systemPrompt: "private prompt content must not enter audit logs",
          audit_reason: "manual_draft_edit",
          expected_draft_version: 4,
        });

        it("filters lifecycle audit records in SQL and returns only redacted metadata", async () => {
          let query;
          let params;
          __testables.setDbForTests({
            db: {
              all: (sql, queryParams, callback) => {
                query = sql;
                params = queryParams;
                callback(null, [{
                  status: "failed",
                  timestamp: "2026-12-15 12:00:00",
                  details: JSON.stringify({
                    operation: "draft_update",
                    agent_id: "agent_1",
                    actor_id: "named-admin",
                    actor_source: "named_admin_token",
                    reason_code: "template_import",
                    changed_fields: ["voice"],
                    request_id: "request-1",
                    configuration_value: "private prompt content",
                  }),
                }]);
              },
            },
          });
          try {
            const response = await request(app)
              .get("/admin/speko/agent-lifecycle-audit?limit=10&agent_id=agent_1&status=failed&operation=draft_update&reason_code=template_import&actor_id=named-admin&from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-31T23%3A59%3A59.000Z")
              .set("x-admin-token", adminToken);

            assert.equal(response.status, 200);
            assert.equal(response.headers["cache-control"], "no-store");
            assert.match(query, /json_extract\(details, '\$\.operation'\)/);
            assert.match(query, /json_extract\(details, '\$\.reason_code'\)/);
            assert.match(query, /json_extract\(details, '\$\.actor_id'\)/);
            assert.match(query, /datetime\(timestamp\) >= datetime\(\?\)/);
            assert.deepEqual(params, [
              "speko_agent_lifecycle",
              "agent_1",
              "failed",
              "draft_update",
              "template_import",
              "named-admin",
              "2026-12-01T00:00:00.000Z",
              "2026-12-31T23:59:59.000Z",
              10,
            ]);
            assert.deepEqual(response.body.events[0].details, {
              operation: "draft_update",
              agent_id: "agent_1",
              actor_id: "named-admin",
              actor_source: "named_admin_token",
              request_id: "request-1",
              changed_fields: ["voice"],
              reason_code: "template_import",
            });
            assert.doesNotMatch(JSON.stringify(response.body), /private prompt content|configuration_value/);
          } finally {
            __testables.setDbForTests(null);
          }
        });

      assert.equal(response.status, 200);
      assert.equal(response.headers["cache-control"], "no-store");
      assert.deepEqual(updatePayload, {
        systemPrompt: "private prompt content must not enter audit logs",
      });
      const lifecycleRows = rows.filter((row) => row.service_name === "speko_agent_lifecycle");
      assert.deepEqual(lifecycleRows.map((row) => row.status), ["succeeded", "started"]);
      const succeeded = JSON.parse(lifecycleRows[0].details);
      assert.equal(succeeded.actor_id, "agent-editor");
      assert.equal(succeeded.actor_source, "named_admin_token");
      assert.equal(succeeded.operation, "draft_update");
      assert.equal(succeeded.reason_code, "manual_draft_edit");
      assert.equal(succeeded.draft_version, 6);
      assert.deepEqual(succeeded.changed_fields, ["systemPrompt"]);
      assert.equal(JSON.stringify(lifecycleRows).includes("private prompt content"), false);

      const history = await request(app)
        .get("/admin/speko/agent-lifecycle-audit?agent_id=agent_1&limit=10")
        .set("x-admin-token", adminToken);
      assert.equal(history.status, 200);
      assert.equal(history.body.events.length, 2);
      assert.equal(history.body.events[0].details.actor_id, "agent-editor");
    } finally {
      config.admin.userTokens = previousUserTokens;
      __testables.setDbForTests(null);
    }
  });

  it("fails closed when draft edit audit persistence is unavailable", async () => {
    let providerWrites = 0;
    __testables.setDbForTests({
      logServiceHealth: async () => {
        throw new Error("audit store unavailable");
      },
    });
    adapter.updateAgentDraft = async () => {
      providerWrites += 1;
      return { has_draft: true, draft_version_number: 5 };
    };

    try {
      const response = await request(app)
        .put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", adminToken)
        .send({ name: "Updated" });

      assert.equal(response.status, 503);
      assert.equal(response.body.error, "speko_agent_draft_audit_unavailable");
      assert.equal(providerWrites, 0);
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("rejects free-form draft audit reasons before provider writes", async () => {
    let providerWrites = 0;
    adapter.updateAgentDraft = async () => {
      providerWrites += 1;
      return { has_draft: true, draft_version_number: 5 };
    };

    const response = await request(app)
      .put("/admin/speko/agents/agent_1/draft")
      .set("x-admin-token", adminToken)
      .send({ name: "Updated", audit_reason: "do whatever I want" });

    assert.equal(response.status, 400);
    assert.equal(response.body.error, "speko_invalid_draft_audit_reason");
    assert.equal(providerWrites, 0);
  });

  it("reports an uncertain outcome when a successful draft write cannot be audited", async () => {
    let auditWrites = 0;
    let providerWrites = 0;
    __testables.setDbForTests({
      logServiceHealth: async (serviceName) => {
        if (serviceName !== "speko_agent_lifecycle") return;
        auditWrites += 1;
        if (auditWrites === 2) throw new Error("audit completion unavailable");
      },
    });
    adapter.updateAgentDraft = async () => {
      providerWrites += 1;
      return { has_draft: true, draft_version_number: 5 };
    };

    try {
      const response = await request(app)
        .put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", adminToken)
        .send({ name: "Updated" });

      assert.equal(response.status, 503);
      assert.equal(response.body.error, "speko_agent_draft_audit_write_failed");
      assert.equal(response.body.uncertain, true);
      assert.equal(providerWrites, 1);
      assert.equal(auditWrites, 2);
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("blocks Speko admin mutations without authentication and explicit confirmation", async () => {
    const calls = [];
    adapter.cancelCallback = async (id) => (calls.push(["cancel", id]), { id });
    adapter.dispatchCallback = async (id) => (calls.push(["dispatch", id]), { id });
    adapter.redeliverWebhook = async (id) => (calls.push(["redeliver", id]), { id });
    adapter.createKnowledgeBase = async (body) => (calls.push(["create-kb", body.name]), { id: "kb_test" });
    adapter.deleteKnowledgeBase = async (id) => (calls.push(["delete-kb", id]), { id });

    const denied = await request(app)
      .post("/admin/speko/callbacks/callback_test/dispatch")
      .send({ confirm: "callback_test" });
    const cancelUnconfirmed = await request(app)
      .post("/admin/speko/callbacks/callback_test/cancel")
      .set("x-admin-token", adminToken);
    const dispatchUnconfirmed = await request(app)
      .post("/admin/speko/callbacks/callback_test/dispatch")
      .set("x-admin-token", adminToken);
    const redeliveryUnconfirmed = await request(app)
      .post("/admin/speko/webhook-deliveries/delivery_test/redeliver")
      .set("x-admin-token", adminToken);
    const createUnconfirmed = await request(app)
      .post("/admin/speko/knowledge-bases")
      .set("x-admin-token", adminToken)
      .send({ name: "kb-test", agentId: "agent_test" });
    const deleteUnconfirmed = await request(app)
      .delete("/admin/speko/knowledge-bases/kb_test")
      .set("x-admin-token", adminToken);

    assert.equal(denied.status, 403);
    assert.equal(cancelUnconfirmed.status, 400);
    assert.equal(dispatchUnconfirmed.status, 400);
    assert.equal(redeliveryUnconfirmed.status, 400);
    assert.equal(createUnconfirmed.status, 400);
    assert.equal(deleteUnconfirmed.status, 400);
    assert.deepEqual(calls, []);

    const dispatched = await request(app)
      .post("/admin/speko/callbacks/callback_test/dispatch")
      .set("x-admin-token", adminToken)
      .send({ confirm: "callback_test" });
    assert.equal(dispatched.status, 200);
    assert.deepEqual(calls, [["dispatch", "callback_test"]]);
  });

  it("requires admin authentication for call transfers and human call control", async () => {
    const transfer = await request(app)
      .post("/admin/speko/calls/call_1/transfers/blind")
      .send({ to: "+12015550123" });
    const humanDial = await request(app)
      .post("/admin/speko/call-control/dial")
      .send({ to: "+12015550123" });
    const command = await request(app)
      .post("/admin/speko/call-control/controls/control_1/hangup");
    const presenceToken = await request(app)
      .post("/admin/speko/call-control/presence/token");
    const join = await request(app)
      .post("/admin/speko/call-control/legs/control_1/join");
    const reconcile = await request(app)
      .post("/admin/speko/call-control/calls/call_1/reconcile");
    const audit = await request(app).get("/admin/speko/call-control/audit");
    const ownerAssignment = await request(app)
      .put("/admin/speko/call-control/brokers/broker-test/owner")
      .set("x-admin-token", adminToken)
      .send({ telegramUserId: "12345" });
    const metrics = await request(app).get("/admin/speko/metrics");

    assert.equal(transfer.status, 403);
    assert.equal(humanDial.status, 403);
    assert.equal(command.status, 403);
    assert.equal(presenceToken.status, 403);
    assert.equal(join.status, 403);
    assert.equal(reconcile.status, 403);
    assert.equal(audit.status, 403);
    assert.equal(ownerAssignment.status, 403);
    assert.equal(metrics.status, 403);
  });

  it("requires explicit destination confirmation before global human dialing", async () => {
    const calls = [];
    __testables.setSpekoCallControlServiceForTests({
      dial: async (params, context) => {
        calls.push({ params, context });
        return { call: { id: "human-call-1" } };
      },
    });

    try {
      const unconfirmed = await request(app)
        .post("/admin/speko/call-control/dial")
        .set("x-admin-token", adminToken)
        .send({ to: "+12015550123" });
      const mismatched = await request(app)
        .post("/admin/speko/call-control/dial")
        .set("x-admin-token", adminToken)
        .send({ to: "+12015550123", confirm_to: "+12015550124" });

      assert.equal(unconfirmed.status, 400);
      assert.equal(mismatched.status, 400);
      assert.equal(unconfirmed.body.error, "explicit_speko_human_dial_confirmation_required");
      assert.deepEqual(calls, []);

      const confirmed = await request(app)
        .post("/admin/speko/call-control/dial")
        .set("x-admin-token", adminToken)
        .send({ to: " +12015550123 ", confirm_to: "+12015550123" });
      assert.equal(confirmed.status, 200);
      assert.equal(confirmed.body.call.call.id, "human-call-1");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].params.to, "+12015550123");
      assert.equal(Object.hasOwn(calls[0].params, "confirm_to"), false);
    } finally {
      __testables.setSpekoCallControlServiceForTests(null);
    }
  });

  it("requires command and target confirmation for global human-call controls", async () => {
    const calls = [];
    __testables.setSpekoCallControlServiceForTests({
      command: async (...args) => (calls.push(args), { accepted: true }),
    });

    try {
      const unconfirmed = await request(app)
        .post("/admin/speko/call-control/controls/control_1/hangup")
        .set("x-admin-token", adminToken);
      const wrongCommand = await request(app)
        .post("/admin/speko/call-control/controls/control_1/hangup")
        .set("x-admin-token", adminToken)
        .send({ confirm_command: "answer:control_1" });
      const wrongTarget = await request(app)
        .post("/admin/speko/call-control/controls/control_1/transfer")
        .set("x-admin-token", adminToken)
        .send({ to: "+12015550123", mode: "blind", confirm_command: "transfer:control_1:+12015550124" });

      assert.equal(unconfirmed.status, 400);
      assert.equal(wrongCommand.status, 400);
      assert.equal(wrongTarget.status, 400);
      assert.deepEqual(calls, []);

      const confirmed = await request(app)
        .post("/admin/speko/call-control/controls/control_1/transfer")
        .set("x-admin-token", adminToken)
        .send({ to: "+12015550123", mode: "blind", confirm_command: "transfer:control_1:+12015550123" });
      assert.equal(confirmed.status, 200);
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].slice(0, 3), [
        "transfer",
        "control_1",
        { to: "+12015550123", mode: "blind" },
      ]);
    } finally {
      __testables.setSpekoCallControlServiceForTests(null);
    }
  });

  it("returns no-store broker presence and join credentials only to admins", async () => {
    __testables.setSpekoCallControlServiceForTests({
      getPresenceToken: async () => ({ token: "presence-token", url: "wss://example.test" }),
      join: async (controlId) => ({ token: "join-token", controlId }),
    });
    try {
      const presence = await request(app)
        .post("/admin/speko/call-control/presence/token")
        .set("x-admin-token", adminToken);
      const joined = await request(app)
        .post("/admin/speko/call-control/legs/browser_control_1/join")
        .set("x-admin-token", adminToken);
      assert.equal(presence.status, 200);
      assert.equal(presence.headers["cache-control"], "no-store");
      assert.equal(presence.body.token, "presence-token");
      assert.equal(joined.status, 200);
      assert.equal(joined.headers["cache-control"], "no-store");
      assert.equal(joined.body.controlId, "browser_control_1");
    } finally {
      __testables.setSpekoCallControlServiceForTests(null);
    }
  });

  it("uses a configured named admin token for verified human-control audit attribution", async () => {
    config.admin.userTokens = { "ops-alice": "a-strong-test-admin-token-with-at-least-32-chars" };
    let auditContext;
    __testables.setSpekoCallControlServiceForTests({
      command: async (_command, _controlId, _body, context) => (auditContext = context, { ok: true }),
    });
    try {
      const response = await request(app)
        .post("/admin/speko/call-control/controls/control_1/hangup")
        .set("x-admin-token", config.admin.userTokens["ops-alice"])
        .set("x-admin-user", "spoofed-name")
        .send({ confirm_command: "hangup:control_1" });
      assert.equal(response.status, 200);
      assert.equal(auditContext.actorId, "ops-alice");
      assert.equal(auditContext.actorSource, "named_admin_token");
    } finally {
      __testables.setSpekoCallControlServiceForTests(null);
    }
  });

  it("assigns the configured broker only with a named admin token and audits the verified actor", async () => {
    config.admin.userTokens = { "ops-alice": "a-strong-test-admin-token-with-at-least-32-chars" };
    config.speko.callControlEnabled = true;
    config.speko.brokerId = "broker-test";
    config.telegram.operatorUserIds = ["12345"];
    const dbCalls = [];
    __testables.setDbForTests({
      startSpekoHumanCallControlAudit: async (entry) => (dbCalls.push(["start", entry]), 14),
      finishSpekoHumanCallControlAudit: async (entry) => dbCalls.push(["finish", entry]),
      setSpekoHumanBrokerOwner: async (entry) => (dbCalls.push(["owner", entry]), entry),
    });
    try {
      const legacy = await request(app)
        .put("/admin/speko/call-control/brokers/broker-test/owner")
        .set("x-admin-token", adminToken)
        .send({ telegramUserId: "12345" });
      assert.equal(legacy.status, 403);

      const assigned = await request(app)
        .put("/admin/speko/call-control/brokers/broker-test/owner")
        .set("x-admin-token", config.admin.userTokens["ops-alice"])
        .set("x-admin-user", "spoofed-name")
        .send({ telegramUserId: "12345" });
      assert.equal(assigned.status, 200);
      assert.deepEqual(assigned.body.owner, { broker_id: "broker-test", telegram_user_id: "12345", assigned_by: "ops-alice" });
      assert.equal(dbCalls[0][1].actor_hint, "ops-alice");
      assert.equal(dbCalls[0][1].actor_source, "named_admin_token");
      assert.deepEqual(dbCalls[1][1], {
        broker_id: "broker-test", telegram_user_id: "12345", assigned_by: "ops-alice",
      });
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("enforces configured named-admin scopes for broker ownership changes when rollout is enabled", async () => {
    const actorToken = "scope-test-admin-token-with-at-least-32-characters";
    config.admin.userTokens = { "ops-scoped": actorToken };
    config.admin.userScopes = {};
    config.admin.namedScopesEnforced = true;
    config.speko.callControlEnabled = true;
    config.speko.brokerId = "broker-test";
    config.telegram.operatorUserIds = ["12345"];
    const dbCalls = [];
    __testables.setDbForTests({
      startSpekoHumanCallControlAudit: async () => (dbCalls.push("audit"), 15),
      finishSpekoHumanCallControlAudit: async () => {},
      setSpekoHumanBrokerOwner: async (entry) => (dbCalls.push("owner"), entry),
    });
    try {
      const denied = await request(app)
        .put("/admin/speko/call-control/brokers/broker-test/owner")
        .set("x-admin-token", actorToken)
        .send({ telegramUserId: "12345" });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error, "admin_scope_required");
      assert.deepEqual(dbCalls, []);

      config.admin.userScopes = { "ops-scoped": ["speko:call-control:broker-admin"] };
      const allowed = await request(app)
        .put("/admin/speko/call-control/brokers/broker-test/owner")
        .set("x-admin-token", actorToken)
        .send({ telegramUserId: "12345" });
      assert.equal(allowed.status, 200);
      assert.ok(dbCalls.includes("owner"));
    } finally {
      __testables.setDbForTests(null);
      config.admin.userTokens = priorAdminUserTokens;
      config.admin.userScopes = priorAdminUserScopes;
      config.admin.namedScopesEnforced = priorNamedScopesEnforced;
    }
  });

  it("requires dedicated named-admin scopes for draft writes and deployment when enabled", async () => {
    const actorToken = "speko-agent-management-scope-token-with-32-plus-chars";
    const calls = [];
    config.admin.userTokens = { "agent-operator": actorToken };
    config.admin.userScopes = {};
    config.admin.namedScopesEnforced = true;
    __testables.setSpekoVoiceAdapterForTests({
      getAgentDraft: async () => (calls.push("get_draft"), { has_draft: true, draft_version_number: 4 }),
      deployAgentDraft: async () => (calls.push("deploy"), { version_number: 5 }),
    });
    try {
      const draftWrite = await request(app).put("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", actorToken).send({ systemPrompt: "changed" });
      assert.equal(draftWrite.status, 403);
      assert.equal(draftWrite.body.required_scope, "speko:agent:draft-write");

      const draftDelete = await request(app).delete("/admin/speko/agents/agent_1/draft")
        .set("x-admin-token", actorToken);
      assert.equal(draftDelete.status, 403);
      assert.equal(draftDelete.body.required_scope, "speko:agent:draft-write");

      const sharedDeploy = await request(app).post("/admin/speko/agents/agent_1/deploy")
        .set("x-admin-token", adminToken);
      assert.equal(sharedDeploy.status, 403);
      assert.equal(sharedDeploy.body.error, "named_admin_token_required");

      const deploy = await request(app).post("/admin/speko/agents/agent_1/deploy")
        .set("x-admin-token", actorToken);
      assert.equal(deploy.status, 403);
      assert.equal(deploy.body.required_scope, "speko:agent:deploy");

      const rollback = await request(app).post("/admin/speko/agents/agent_1/rollback")
        .set("x-admin-token", actorToken);
      assert.equal(rollback.status, 403);
      assert.equal(rollback.body.required_scope, "speko:agent:deploy");
      assert.deepEqual(calls, []);
    } finally {
      config.admin.userTokens = priorAdminUserTokens;
      config.admin.userScopes = priorAdminUserScopes;
      config.admin.namedScopesEnforced = priorNamedScopesEnforced;
    }
  });

  it("enforces named scopes before global SPEKO call-control operations", async () => {
    const actorToken = "call-control-scope-test-token-with-at-least-32-characters";
    config.admin.userTokens = { "ops-call-control": actorToken };
    config.admin.userScopes = {};
    config.admin.namedScopesEnforced = true;
    const calls = [];
    __testables.setSpekoCallControlServiceForTests({
      dial: async (params) => (calls.push(params), { call: { id: "scoped-call-1" } }),
      reconcileCallEvents: async (callId) => (calls.push(callId), { call: { id: callId }, events: [] }),
    });
    try {
      const sharedDenied = await request(app)
        .post("/admin/speko/call-control/dial")
        .set("x-admin-token", adminToken)
        .send({ to: "+12015550123", confirm_to: "+12015550123" });
      assert.equal(sharedDenied.status, 403);
      assert.equal(sharedDenied.body.error, "named_admin_token_required");

      const reconcileMissingScope = await request(app)
        .post("/admin/speko/call-control/calls/call-1/reconcile")
        .set("x-admin-token", actorToken);
      assert.equal(reconcileMissingScope.status, 403);
      assert.equal(reconcileMissingScope.body.error, "admin_scope_required");
      assert.equal(reconcileMissingScope.body.required_scope, "speko:call-control:reconcile");

      const missingScope = await request(app)
        .post("/admin/speko/call-control/dial")
        .set("x-admin-token", actorToken)
        .send({ to: "+12015550123", confirm_to: "+12015550123" });
      assert.equal(missingScope.status, 403);
      assert.equal(missingScope.body.error, "admin_scope_required");
      assert.equal(missingScope.body.required_scope, "speko:call-control:operate");
      assert.deepEqual(calls, []);

      config.admin.userScopes = { "ops-call-control": ["speko:call-control:operate"] };
      const allowed = await request(app)
        .post("/admin/speko/call-control/dial")
        .set("x-admin-token", actorToken)
        .send({ to: "+12015550123", confirm_to: "+12015550123" });
      assert.equal(allowed.status, 200);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].to, "+12015550123");
    } finally {
      __testables.setSpekoCallControlServiceForTests(null);
      config.admin.userTokens = priorAdminUserTokens;
      config.admin.userScopes = priorAdminUserScopes;
      config.admin.namedScopesEnforced = priorNamedScopesEnforced;
    }
  });

  it("returns bounded provider and call metrics to administrators", async () => {
    const requestedHours = [];
    __testables.setDbForTests({
      getSpekoOperationalMetrics: async (hours) => {
        requestedHours.push(hours);
        return { period_hours: hours, events: [] };
      },
      getServiceHealthSummary: async (hours) => ({
        period_hours: hours,
        services: { speko: { outbound_call_created: { count: 2 } } },
      }),
    });
    try {
      const response = await request(app)
        .get("/admin/speko/metrics?hours=900")
        .set("x-admin-token", adminToken);
      assert.equal(response.status, 200);
      assert.equal(response.body.period_hours, 720);
      assert.deepEqual(requestedHours, [720]);
      assert.deepEqual(response.body.health, {
        outbound_call_created: { count: 2 },
      });
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("deploys only the explicitly reviewed, unchanged draft version", async () => {
    let deployments = 0;
    adapter.deployAgentDraft = async () => {
      deployments += 1;
      return { published_draft: true, version_number: 5 };
    };
    const noConfirmation = await request(app)
      .post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", adminToken)
      .send({ confirmed_draft_version_number: 4 });
    assert.equal(noConfirmation.status, 400);
    assert.equal(deployments, 0);

    __testables.setDbForTests({ logServiceHealth: async () => {} });
    adapter.getAgentDraft = async () => ({
      has_draft: true,
      stale: false,
      draft_version_number: 5,
    });
    const changedAfterReview = await request(app)
      .post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", adminToken)
      .send({ confirm_live_deploy: "agent_1", confirmed_draft_version_number: 4 });
    assert.equal(changedAfterReview.status, 409);
    assert.equal(deployments, 0);

    adapter.getAgentDraft = async () => ({
      has_draft: true,
      stale: false,
      draft_version_number: 4,
    });
    try {
      const deployed = await request(app)
        .post("/admin/speko/agents/agent_1/deploy")
        .set("x-admin-token", adminToken)
        .send({ confirm_live_deploy: "agent_1", confirmed_draft_version_number: 4 });
      assert.equal(deployed.status, 200);
      assert.equal(deployments, 1);
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("reads a bounded, authenticated workflow graph without publishing changes", async () => {
    let graphReads = 0;
    adapter.getAgentWorkflowGraph = async () => {
      graphReads += 1;
      return {
        version: 4,
        revision: 3,
        graph: {
          entryNodeId: "intro",
          nodes: [{ id: "intro", kind: "message" }, { id: "finish", kind: "end" }],
          edges: [{ id: "next", from: "intro", to: "finish", condition: { type: "unconditional" } }],
        },
      };
    };

    const denied = await request(app).get("/admin/speko/agents/agent_1/workflow");
    assert.equal(denied.status, 403);
    assert.equal(graphReads, 0);

    const invalidAgent = await request(app)
      .get("/admin/speko/agents/invalid%2Fagent/workflow")
      .set("x-admin-token", adminToken);
    assert.equal(invalidAgent.status, 400);
    assert.equal(graphReads, 0);

    const response = await request(app)
      .get("/admin/speko/agents/agent_1/workflow")
      .set("x-admin-token", adminToken);
    assert.equal(response.status, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.body.workflow.revision, 3);
    assert.equal(response.body.workflow.graph.nodes.length, 2);
    assert.equal(graphReads, 1);

    adapter.getAgentWorkflowGraph = async () => ({ version: 4, revision: 3, graph: { nodes: [], edges: [] } });
    const invalidShape = await request(app)
      .get("/admin/speko/agents/agent_1/workflow")
      .set("x-admin-token", adminToken);
    assert.equal(invalidShape.status, 502);
    assert.equal(invalidShape.body.error, "speko_agent_workflow_invalid_response");
  });

  it("authenticates, validates, and stores sanitized version-specific evaluation reports", async () => {
    const rows = [];
    let nextId = 1;
    __testables.setDbForTests({
      db: {
        all: (sql, params, callback) => {
          const filtered = rows
            .filter((row) => row.service_name === params[0])
            .slice(0, params[1]);
          callback(null, filtered);
        },
      },
      logServiceHealth: async (serviceName, status, details) => {
        rows.unshift({
          id: nextId++,
          service_name: serviceName,
          status,
          details: JSON.stringify(details),
          timestamp: "2025-01-01T00:00:00.000Z",
        });
      },
    });
    adapter.listAgentVersions = async () => [
      { version_number: 4, status: "draft" },
      { version_number: 3, status: "live" },
    ];

    try {
      const denied = await request(app)
        .post("/admin/speko/agents/agent_1/evaluation-reports")
        .send({ target: "draft", version_number: 4, outcome: "passed" });
      assert.equal(denied.status, 403);

      const staleVersion = await request(app)
        .post("/admin/speko/agents/agent_1/evaluation-reports")
        .set("x-admin-token", adminToken)
        .send({ target: "draft", version_number: 3, outcome: "passed" });
      assert.equal(staleVersion.status, 409);

      const invalidFields = await request(app)
        .post("/admin/speko/agents/agent_1/evaluation-reports")
        .set("x-admin-token", adminToken)
        .send({ target: "draft", version_number: 4, outcome: "passed", cli_output: "private" });
      assert.equal(invalidFields.status, 400);

      const created = await request(app)
        .post("/admin/speko/agents/agent_1/evaluation-reports")
        .set("x-admin-token", adminToken)
        .send({ target: "draft", version_number: 4, outcome: "passed" });
      assert.equal(created.status, 201);
      assert.equal(created.body.report.verified_by_speko, false);
      const evaluationRow = rows.find((row) => row.service_name === "speko_agent_evaluation");
      assert.ok(evaluationRow);
      assert.equal(evaluationRow.status, "passed");
      const persistedDetails = JSON.parse(evaluationRow.details);
      assert.deepEqual(
        Object.keys(persistedDetails).sort(),
        ["actor_id", "actor_source", "agent_id", "provenance", "report_id", "run_id", "source", "suite_id", "target", "test_case_ids", "verification_status", "version_number"].sort(),
      );
      assert.equal(persistedDetails.version_number, 4);

      const listed = await request(app)
        .get("/admin/speko/agents/agent_1/evaluation-reports?version_number=4")
        .set("x-admin-token", adminToken);
      assert.equal(listed.status, 200);
      assert.equal(listed.headers["cache-control"], "no-store");
      assert.equal(listed.body.reports.length, 1);
      assert.equal(listed.body.reports[0].report_id, created.body.report.report_id);
      assert.equal(listed.body.reports[0].verified_by_speko, false);
      assert.equal(listed.body.reports[0].actor_id, undefined);

      for (const suffix of ["two", "three"]) {
        rows.unshift({
          service_name: "speko_agent_evaluation",
          status: suffix === "two" ? "failed" : "passed",
          details: JSON.stringify({
            agent_id: "agent_1",
            report_id: `eval-${suffix}`,
            target: "draft",
            version_number: 4,
            source: "operator_reported",
          }),
          timestamp: `2026-12-20T12:00:0${suffix === "two" ? "2" : "3"}.000Z`,
        });
      }
      const firstPage = await request(app)
        .get("/admin/speko/agents/agent_1/evaluation-reports?version_number=4&limit=1")
        .set("x-admin-token", adminToken);
      assert.equal(firstPage.status, 200);
      assert.equal(firstPage.body.reports.length, 1);
      assert.equal(firstPage.body.next_cursor, "1");
      const secondPage = await request(app)
        .get("/admin/speko/agents/agent_1/evaluation-reports?version_number=4&limit=1&cursor=1")
        .set("x-admin-token", adminToken);
      assert.equal(secondPage.status, 200);
      assert.equal(secondPage.body.reports.length, 1);
      assert.equal(secondPage.body.next_cursor, "2");
      const invalidCursor = await request(app)
        .get("/admin/speko/agents/agent_1/evaluation-reports?cursor=-1")
        .set("x-admin-token", adminToken);
      assert.equal(invalidCursor.status, 400);
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("allows deployment only with a passing report for the exact draft version", async () => {
    const rows = [];
    config.speko.agentReleaseGateRequired = true;
    __testables.setDbForTests({
      db: {
        all: (_sql, params, callback) => callback(null, rows
          .filter((row) => row.service_name === params[0])
          .slice(0, params[1])),
      },
      logServiceHealth: async (serviceName, status, details) => {
        rows.unshift({
          service_name: serviceName,
          status,
          details: JSON.stringify(details),
          timestamp: new Date().toISOString(),
        });
      },
    });

    const releaseGate = {
      draft_diff_reviewed: true,
      simulated_test_reviewed: true,
      failure_paths_reviewed: true,
      rollback_ready: true,
      reviewed_draft_version_number: 4,
      evaluation_report_id: "report-exact-v4",
    };
    const deploy = () => request(app)
      .post("/admin/speko/agents/agent_1/deploy")
      .set("x-admin-token", adminToken)
      .send({
        confirm_live_deploy: "agent_1",
        confirmed_draft_version_number: 4,
        release_gate: releaseGate,
      });

    try {
      let deployments = 0;
      adapter.deployAgentDraft = async () => {
        deployments += 1;
        return { published_draft: true, version_number: 5 };
      };
      const missing = await deploy();
      assert.equal(missing.status, 409);

      rows.unshift({
        service_name: "speko_agent_evaluation",
        status: "passed",
        details: JSON.stringify({
          report_id: "report-exact-v4",
          agent_id: "agent_1",
          target: "draft",
          version_number: 3,
        }),
        timestamp: new Date().toISOString(),
      });
      const wrongVersion = await deploy();
      assert.equal(wrongVersion.status, 409);

      const evaluationRow = rows.find((row) => row.service_name === "speko_agent_evaluation");
      evaluationRow.details = JSON.stringify({
        report_id: "report-exact-v4",
        agent_id: "agent_1",
        target: "draft",
        version_number: 4,
      });
      evaluationRow.status = "regression";
      const nonPassing = await deploy();
      assert.equal(nonPassing.status, 409);

      evaluationRow.status = "passed";
      const accepted = await deploy();
      assert.equal(accepted.status, 200);
      assert.equal(deployments, 1);
    } finally {
      __testables.setDbForTests(null);
      config.speko.agentReleaseGateRequired = priorSpekoConfig.agentReleaseGateRequired;
    }
  });

  it("requires a version-specific confirmation before rollback", async () => {
    let rollbacks = 0;
    let liveVersion = 5;
    adapter.getAgent = async () => ({ version_number: liveVersion });
    adapter.listAgentVersions = async () => [{ version_number: 2 }, { version_number: 6 }];
    adapter.rollbackAgent = async (_agentId, version) => {
      rollbacks += 1;
      liveVersion = 6;
      return { version_number: 6, restored: version };
    };
    const rejected = await request(app)
      .post("/admin/speko/agents/agent_1/rollback")
      .set("x-admin-token", adminToken)
      .send({ target_version_number: 2, confirm_live_rollback: "agent_1:1" });
    assert.equal(rejected.status, 400);
    assert.equal(rollbacks, 0);

    const database = new sqlite3.Database(":memory:");
    await new Promise((resolve, reject) => database.exec(`CREATE TABLE speko_agent_release_operations (
      id TEXT PRIMARY KEY, release_id TEXT, agent_id TEXT NOT NULL, manifest_digest TEXT,
      draft_version INTEGER NOT NULL, actor_id TEXT, operation_type TEXT NOT NULL, status TEXT NOT NULL,
      provider_version INTEGER, observed_live_version INTEGER, error_code TEXT,
      requested_at DATETIME DEFAULT CURRENT_TIMESTAMP, completed_at DATETIME);
      CREATE TABLE speko_agent_draft_update_operations (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, status TEXT NOT NULL,
        requested_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    (error) => error ? reject(error) : resolve()));
    __testables.setDbForTests({ db: database, logServiceHealth: async () => {} });

    try {
      const accepted = await request(app)
        .post("/admin/speko/agents/agent_1/rollback")
        .set("x-admin-token", adminToken)
        .send({ target_version_number: 2, confirm_live_rollback: "agent_1:2" });
      assert.equal(accepted.status, 200);
      assert.equal(rollbacks, 1);
    } finally {
      __testables.setDbForTests(null);
      await new Promise((resolve) => database.close(resolve));
    }
  });

  it("requires version-bound release evidence before script review", async () => {
    const script = {
      id: 27,
      name: "Release-gated script",
      prompt: "Follow the approved flow.",
      first_message: "Hello.",
      version: 1,
      lifecycle_state: "draft",
    };
    let evidenceRow = null;
    let savedEvidence;
    let allowTransition = false;
    const testRun = {
      run_id: "17f4b65b-60dd-4f69-a713-96efc4a1342a",
      template_id: script.id,
      template_version: 1,
      speko_agent_id: null,
      speko_agent_version: null,
      validation_type: "template_render",
      status: "passed",
      required_variable_count: 0,
      missing_variable_count: 0,
    };
    __testables.setDbForTests({
      getCallTemplateById: async () => ({ ...script }),
      getCallTemplateReleaseEvidence: async () => evidenceRow,
      getCallTemplateTestRun: async (runId) => runId === testRun.run_id ? testRun : null,
      saveCallTemplateReleaseEvidence: async (_id, _version, evidence, actor) => {
        savedEvidence = { evidence, actor };
        evidenceRow = {
          evidence: JSON.stringify(evidence),
          actor_id: actor.actor_id,
          actor_source: actor.actor_source,
          updated_at: new Date().toISOString(),
        };
      },
      listCallTemplateTestRuns: async () => [testRun],
      listCallTemplateVersions: async () => [],
      transitionCallTemplateLifecycle: async (_id, options) => {
        if (!allowTransition) return 0;
        Object.assign(script, options.updates);
        return 1;
      },
      getCallTemplateVersion: async () => null,
      listCallTemplateVersions: async () => [],
    });

    try {
      const missing = await request(app)
        .post(`/api/call-scripts/${script.id}/submit-review`)
        .set("x-admin-token", adminToken)
        .send({ expected_version: 1 });
      assert.equal(missing.status, 409);
      assert.equal(missing.body.error, "call_script_release_evidence_required");

      const fabricatedRun = await request(app)
        .put(`/api/call-scripts/${script.id}/release-evidence`)
        .set("x-admin-token", adminToken)
        .send({
          expected_script_version: 1,
          test_run_id: "00000000-0000-4000-8000-000000000000",
          rollback_script_version: null,
          rollback_agent_version: null,
          initial_release_no_rollback: true,
          checks: {
            draft_diff_reviewed: true,
            simulation_reviewed: true,
            failure_paths_reviewed: true,
            rollback_ready: true,
          },
        });
      assert.equal(fabricatedRun.status, 409);
      assert.equal(fabricatedRun.body.error, "call_script_verified_test_run_required");

      const evidence = await request(app)
        .put(`/api/call-scripts/${script.id}/release-evidence`)
        .set("x-admin-token", adminToken)
        .send({
          expected_script_version: 1,
          test_run_id: testRun.run_id,
          rollback_script_version: null,
          rollback_agent_version: null,
          initial_release_no_rollback: true,
          checks: {
            draft_diff_reviewed: true,
            simulation_reviewed: true,
            failure_paths_reviewed: true,
            rollback_ready: true,
          },
        });
      assert.equal(evidence.status, 200);
      assert.equal(evidence.body.evidence.tested_script_version, 1);
      assert.equal(savedEvidence.actor.actor_source, "shared_admin_token");

      const readiness = await request(app)
        .get(`/api/call-scripts/${script.id}/release-readiness`)
        .set("x-admin-token", adminToken);
      assert.equal(readiness.status, 200);
      assert.equal(readiness.body.readiness_status, "ready_for_review");
      assert.equal(readiness.body.next_action, "submit_for_review");
      assert.equal(readiness.body.verified_simulation.run_id, testRun.run_id);

      const conflicted = await request(app)
        .post(`/api/call-scripts/${script.id}/submit-review`)
        .set("x-admin-token", adminToken)
        .send({ expected_version: 1 });
      assert.equal(conflicted.status, 409);
      assert.equal(conflicted.body.error, "call_script_lifecycle_conflict");

      allowTransition = true;
      const submitted = await request(app)
        .post(`/api/call-scripts/${script.id}/submit-review`)
        .set("x-admin-token", adminToken)
        .send({ expected_version: 1 });
      assert.equal(submitted.status, 200);
      assert.equal(submitted.body.script.lifecycle_state, "review");
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("rejects stale call-script edits before persisting the update", async () => {
    let updateCalls = 0;
    __testables.setDbForTests({
      getCallTemplateById: async () => ({
        id: 29,
        name: "Current",
        prompt: "Prompt",
        first_message: "Greeting",
        version: 4,
        lifecycle_state: "draft",
      }),
      updateCallTemplate: async () => {
        updateCalls += 1;
        return 1;
      },
    });

    try {
      const response = await request(app)
        .put("/api/call-scripts/29")
        .set("x-admin-token", adminToken)
        .send({ name: "Stale edit", expected_version: 3 });
      assert.equal(response.status, 409);
      assert.equal(response.body.error, "call_script_version_conflict");
      assert.equal(response.body.current_version, 4);
      assert.equal(updateCalls, 0);
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("suppresses small call-script analytics cohorts and omits agent identifiers", async () => {
    __testables.setDbForTests({
      getCallTemplateById: async () => ({ id: 28 }),
      getCallTemplateOutcomeAnalytics: async () => [
        {
          script_version: 4,
          calls_total: 4,
          completed: 3,
          unsuccessful: 1,
          other_status: 0,
          calls_with_disposition: 2,
          average_duration_seconds: 30,
          duration_count: 4,
          calls_missing_agent_version: 1,
          day: "2026-12-15",
          disposition: "collections_payment_link_sent",
        },
        {
          script_version: 3,
          calls_total: 6,
          completed: 4,
          unsuccessful: 1,
          other_status: 1,
          calls_with_disposition: 6,
          average_duration_seconds: 25,
          duration_count: 4,
          calls_missing_agent_version: 6,
          day: "2026-12-14",
          disposition: "tax_refund_status_answered",
        },
      ],
    });

    try {
      const response = await request(app)
        .get("/api/call-scripts/28/analytics?hours=720")
        .set("x-admin-token", adminToken);
      assert.equal(response.status, 200);
      assert.equal(response.body.minimum_sample_size, 5);
      assert.equal(response.body.suppressed_version_cohorts, 1);
      assert.deepEqual(response.body.versions, [{
        script_version: 3,
        calls_total: 6,
        completed: null,
        unsuccessful: null,
        other_status: null,
        completion_rate_pct: null,
        outcome_summary_suppressed: true,
        calls_with_disposition: 6,
        disposition_coverage_rate_pct: 100,
        dispositions: [{ disposition: "tax_refund_status_answered", calls: 6 }],
        disposition_summary_suppressed: false,
        trends: [],
        trend_suppressed: true,
        average_duration_seconds: null,
        calls_missing_agent_version: null,
        agent_version_metadata_coverage_pct: null,
        agent_version_metadata_status: "insufficient_cohort",
      }]);
      assert.doesNotMatch(JSON.stringify(response.body), /agent[_ -]?id/i);
    } finally {
      __testables.setDbForTests(null);
    }
  });

  it("returns bounded governance history without exposing arbitrary stored event details", async () => {
    __testables.setDbForTests({
      getCallTemplateById: async () => ({ id: 31 }),
      listCallTemplateGovernanceEvents: async (_id, limit) => {
        assert.equal(limit, 5);
        return [{
          id: 7,
          template_version: 3,
          event_type: "script_updated",
          actor_id: "admin-3",
          actor_source: "named_admin_token",
          details: JSON.stringify({
            changed_fields: ["prompt", "first_message"],
            prompt: "private prompt content",
            secret: "private value",
          }),
          created_at: "2026-12-21T00:00:00.000Z",
        }];
      },
    });

    try {
      const response = await request(app)
        .get("/api/call-scripts/31/governance-events?limit=5")
        .set("x-admin-token", adminToken);
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.events[0].details, {
        changed_fields: ["prompt", "first_message"],
      });
      assert.doesNotMatch(JSON.stringify(response.body), /private prompt content|private value/);
    } finally {
      __testables.setDbForTests(null);
    }
  });
});
