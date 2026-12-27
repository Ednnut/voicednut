const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const {
  buildSpekoStagingPreflight,
  readBoundedJson,
  runReadOnlyStagingChecks,
  summarizeReadOnlyResponse,
} = require("../../scripts/speko-staging-preflight");

const stagingEnv = {
  NODE_ENV: "test",
  SPEKO_WORKSPACE_ENV: "staging",
  SPEKO_BASE_URL: "https://api.speko.dev",
  SPEKO_STAGING_API_BASE_URL: "https://voice-api-staging.example.test",
  SPEKO_STAGING_TEST_NUMBER: "+12015550123",
};

const stagingSpeko = {
  apiKey: "secret-api-key",
  agentId: "agent_staging_123",
  baseUrl: "https://api.speko.dev",
  inboundEnabled: true,
  inboundPhoneNumber: "+12015550123",
  webhookSecret: `whsec_${Buffer.from("webhook-signing-secret").toString("base64")}`,
  agentToolsEnabled: true,
  agentToolWebhookSecret: "agent-tool-signing-secret-long-enough",
};

const stagingServer = {
  publicHttpBaseUrl: "https://voice-staging.example.test",
  publicWsBaseUrl: "wss://voice-staging.example.test",
};

describe("offline Speko staging preflight", () => {
  it("requires the provider API origin to be explicit and match the resolved adapter origin", () => {
    const implicitDefault = buildSpekoStagingPreflight({
      env: {},
      speko: { baseUrl: "https://api.speko.dev" },
    });
    assert.equal(implicitDefault.checks.find((item) => item.name === "api_base_url")?.status, "fail");

    const explicitlyConfigured = buildSpekoStagingPreflight({
      env: { SPEKO_BASE_URL: "https://api.speko.dev" },
      speko: { baseUrl: "https://api.speko.dev" },
    });
    assert.equal(explicitlyConfigured.checks.find((item) => item.name === "api_base_url")?.status, "pass");

    const mismatch = buildSpekoStagingPreflight({
      env: { SPEKO_BASE_URL: "https://provider-stage.example.test" },
      speko: { baseUrl: "https://api.speko.dev" },
    });
    assert.equal(mismatch.checks.find((item) => item.name === "api_base_url")?.status, "fail");
  });

  it("reports missing setup without making network requests or echoing values", () => {
    const report = buildSpekoStagingPreflight({
      env: { NODE_ENV: "development" },
      speko: { apiKey: "do-not-print-this" },
      server: {},
      now: 0,
    });

    assert.equal(report.read_only_config_prerequisites_met, false);
    assert.equal(report.network_requests, 0);
    assert.equal(report.live_actions_started, false);
    assert.equal(report.workspace_environment, "unknown");
    assert.equal(report.generated_at, "1970-01-01T00:00:00.000Z");
    assert.doesNotMatch(JSON.stringify(report), /do-not-print-this/);
  });

  it("marks staging as attested but unverified and separates readiness gates", () => {
    const report = buildSpekoStagingPreflight({
      env: stagingEnv,
      speko: stagingSpeko,
      server: stagingServer,
      adminApiToken: "local-admin-token-secret",
      now: 1,
    });

    assert.equal(report.read_only_config_prerequisites_met, true);
    assert.equal(report.workspace_environment, "staging_attested_not_verified");
    assert.equal(report.evidence_source, "offline_configuration_only");
    assert.equal(report.network_requests, 0);
    assert.equal(report.live_actions_started, false);
    assert.deepEqual(report.transports, {
      http_origin: "https://voice-staging.example.test",
      websocket_origin: "wss://voice-staging.example.test",
    });
    assert.equal(report.gates.pstn_calls, "separate_explicit_approval_required");
    assert.equal(report.gates.pstn_destination_allowlist, "configured_value_redacted");
    assert.equal(report.checks.find((item) => item.name === "agent_tool_callback").status, "pass");
    assert.match(report.checks.find((item) => item.name === "inbound_number_config").reason, /route mapping not checked/);
    assert.match(report.checks.find((item) => item.name === "agent_tool_callback").reason, /reachability and Speko registration are unverified/);
    assert.doesNotMatch(JSON.stringify(report), /secret-api-key|agent_staging_123|webhook-signing-secret|agent-tool-signing-secret|local-admin-token-secret|\+12015550123/);
  });

  it("requires a valid staging destination allowlist without exposing the number", () => {
    for (const number of [undefined, "not-a-number"]) {
      const env = { ...stagingEnv };
      if (number === undefined) delete env.SPEKO_STAGING_TEST_NUMBER;
      else env.SPEKO_STAGING_TEST_NUMBER = number;
      const report = buildSpekoStagingPreflight({
        env,
        speko: stagingSpeko,
        server: stagingServer,
        adminApiToken: "local-admin-token-secret",
      });

      assert.equal(report.checks.find((item) => item.name === "staging_test_number").status, "fail");
      assert.equal(report.gates.pstn_destination_allowlist, "blocked_missing_or_invalid");
      assert.doesNotMatch(JSON.stringify(report), /\+12015550123|not-a-number/);
    }
  });

  it("refuses production and invalid callback/origin configuration without leaking URLs", () => {
    const report = buildSpekoStagingPreflight({
      env: {
        ...stagingEnv,
        NODE_ENV: "production",
        SPEKO_AGENT_TOOL_WEBHOOK_URL: "https://user:password@tools.example.test/private?token=hidden",
      },
      speko: stagingSpeko,
      server: {
        publicHttpBaseUrl: "https://user:password@voice.example.test/private?token=hidden",
        publicWsBaseUrl: "wss://voice.example.test/path",
      },
    });

    assert.equal(report.read_only_config_prerequisites_met, false, "production process environments are blocked");
    assert.equal(report.checks.find((item) => item.name === "process_environment").status, "fail");
    assert.equal(report.checks.find((item) => item.name === "http_callback_origin").status, "fail");
    assert.equal(report.checks.find((item) => item.name === "websocket_origin").status, "fail");
    assert.equal(report.checks.find((item) => item.name === "agent_tool_callback").status, "fail");
    assert.deepEqual(report.transports, { http_origin: null, websocket_origin: null });
    assert.doesNotMatch(JSON.stringify(report), /password|token=|hidden|tools\.example\.test|voice\.example\.test\/path/);
  });

  it("runs only the fixed read-only endpoint allowlist after all staging guards pass", async () => {
    const calls = [];
    const bodies = {
      "/admin/speko/agents": { success: true, agents: [{ id: "agent_staging_123" }] },
      "/admin/speko/agents/agent_staging_123": { success: true, agent: { id: "agent_staging_123" } },
      "/admin/speko/agents/agent_staging_123/versions": { success: true, versions: [{ version_number: 2 }] },
      "/admin/speko/models": { success: true, models: [{ id: "gpt-5" }] },
      "/admin/speko/tts/models": { success: true, models: [{ id: "voice-model" }] },
      "/admin/speko/tts/voice-catalog": { success: true, voices: [{ id: "voice-1" }] },
      "/admin/speko/call-preflight": { success: true, checks: [{ key: "agent", ready: true, agent_id: "agent_staging_123" }] },
      "/admin/call-tools": { success: true, tool_runtime: { status: "not_ready", checks: [{ key: "signature_secret", ready: false, status: "missing" }] } },
      "/admin/speko/tool-readiness": {
        success: false,
        evidence: {
          status: "partial",
          simulation_mode: "unsafe",
          evaluation_allowed: false,
          age_seconds: 12,
          missing_tools: ["private_tool_name"],
          unavailable_tools: [],
        },
      },
      "/admin/speko/inbound-readiness": {
        success: false,
        local_route_configured: true,
        provider_assignment: {
          status: "failed",
          reason: "number_agent_assignment_mismatch",
          age_seconds: 5,
        },
      },
    };
    const result = await runReadOnlyStagingChecks({
      env: stagingEnv,
      speko: stagingSpeko,
      server: stagingServer,
      apiBaseUrl: "https://attacker.example.test",
      adminApiToken: "local-admin-token-secret",
      fetchFn: async (url, request) => {
        const parsed = new URL(url);
        calls.push({
          url: parsed,
          method: request.method,
          token: request.headers["x-admin-token"],
          redirect: request.redirect,
        });
        const body = bodies[parsed.pathname] || {};
        return { ok: true, status: 200, json: async () => body };
      },
    });

    assert.equal(calls.length, 10);
    assert(calls.every((call) => call.method === "GET"));
    assert(calls.every((call) => call.redirect === "error"));
    assert(calls.every((call) => call.url.origin === "https://voice-api-staging.example.test"));
    assert(calls.every((call) => call.token === "local-admin-token-secret"));
    assert.equal(result.network_requests, 10);
    assert.equal(result.all_passed, false, "an available but not-ready tool runtime is not accepted as ready");
    assert.equal(result.live_actions_started, false);
    assert.equal(result.provider_mutations_started, false);
    assert.equal(result.read_only_checks.find((item) => item.name === "agents").selected_agent_present, true);
    assert.equal(result.read_only_checks.find((item) => item.name === "agent_tool_runtime").runtime_status, "not_ready");
    assert.equal(result.read_only_checks.find((item) => item.name === "agent_tool_runtime").status, "fail");
    const toolEvidence = result.read_only_checks.find((item) => item.name === "agent_tool_evidence");
    assert.equal(toolEvidence.simulation_mode, "unsafe");
    assert.equal(toolEvidence.evaluation_allowed, false);
    assert.equal(toolEvidence.status, "fail");
    const inboundEvidence = result.read_only_checks.find((item) => item.name === "inbound_assignment");
    assert.equal(inboundEvidence.provider_assignment, "failed");
    assert.equal(inboundEvidence.status, "fail");
    assert.doesNotMatch(JSON.stringify(result), /agent_staging_123|local-admin-token-secret|secret-api-key/);
    assert.doesNotMatch(JSON.stringify(result), /private_tool_name|12015550123/);
  });

  it("never sends read-only requests from production or a non-staging label", async () => {
    let requestCount = 0;
    await assert.rejects(
      runReadOnlyStagingChecks({
        env: { ...stagingEnv, NODE_ENV: "production" },
        speko: stagingSpeko,
        server: stagingServer,
        adminApiToken: "local-admin-token-secret",
        fetchFn: async () => { requestCount += 1; throw new Error("must_not_be_called"); },
      }),
      { code: "speko_staging_preflight_blocked" },
    );
    assert.equal(requestCount, 0);
  });

  it("rejects malformed response shapes and a missing selected agent", () => {
    assert.equal(summarizeReadOnlyResponse("agents", { ok: true, status: 200 }, {}, "agent_staging_123").status, "fail");
    assert.equal(summarizeReadOnlyResponse("agents", { ok: true, status: 200 }, {
      success: true,
      agents: [{ id: "another-agent" }],
    }, "agent_staging_123").code, "selected_agent_not_found");
    assert.equal(summarizeReadOnlyResponse("call_preflight", { ok: true, status: 200 }, {
      success: true,
      checks: [{ key: "agent", ready: false }],
    }, "agent_staging_123").status, "fail");
    assert.equal(summarizeReadOnlyResponse("agent_tool_evidence", { ok: true, status: 200 }, {
      success: true,
      evidence: {
        status: "verified", simulation_mode: "safe", evaluation_allowed: true,
        age_seconds: 1, missing_tools: [], unavailable_tools: [],
      },
    }, "agent_staging_123").status, "pass");
    assert.equal(summarizeReadOnlyResponse("inbound_assignment", { ok: true, status: 200 }, {
      success: true,
      local_route_configured: true,
      provider_assignment: { status: "verified", age_seconds: 1 },
    }, "agent_staging_123").status, "pass");
  });

  it("bounds streamed response bytes and summarized check arrays", async () => {
    await assert.rejects(
      readBoundedJson({ body: Readable.from([Buffer.alloc(256 * 1024 + 1, 0x20)]) }),
      { code: "read_only_response_too_large" },
    );
    const summary = summarizeReadOnlyResponse("call_preflight", { ok: true, status: 200 }, {
      success: true,
      checks: Array.from({ length: 75 }, (_, index) => ({ key: `check_${index}`, ready: true })),
    }, "agent_staging_123");
    assert.equal(summary.status, "pass");
    assert.equal(summary.checks.length, 50);
    assert.equal(summary.checks_truncated, true);
  });
});
