#!/usr/bin/env node

"use strict";

const { isE164 } = require("../providers/telephony/spekoVoiceAdapter");
const {
  isSpekoWebhookSecret,
  isSpekoAgentToolWebhookSecret,
} = require("../providers/telephony/spekoWebhookSecurity");

const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_SUMMARY_CHECKS = 50;

function safeOrigin(value, allowedProtocols) {
  try {
    const url = new URL(String(value || ""));
    if (!allowedProtocols.includes(url.protocol) || !url.hostname || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) return null;
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

function check(name, status, reason) {
  return { name, status, reason };
}

function buildSpekoStagingPreflight(options = {}) {
  const env = options.env || process.env;
  const speko = options.speko || {};
  const server = options.server || {};
  const adminApiToken = String(options.adminApiToken || env.ADMIN_API_TOKEN || env.API_SECRET || "").trim();
  const configuredProviderApiOrigin = safeOrigin(env.SPEKO_BASE_URL, ["https:"]);
  const resolvedProviderApiOrigin = safeOrigin(speko.baseUrl, ["https:"]);
  const apiOrigin = configuredProviderApiOrigin &&
    configuredProviderApiOrigin === resolvedProviderApiOrigin
    ? configuredProviderApiOrigin
    : null;
  const stagingApiOrigin = safeOrigin(env.SPEKO_STAGING_API_BASE_URL, ["https:"]);
  const httpOrigin = safeOrigin(server.publicHttpBaseUrl, ["https:"]);
  const wsOrigin = safeOrigin(server.publicWsBaseUrl, ["wss:"]);
  const callbackValue = String(env.SPEKO_AGENT_TOOL_WEBHOOK_URL || "").trim();
  let callbackReady = false;
  if (callbackValue) {
    try {
      const callback = new URL(callbackValue);
      callbackReady = callback.protocol === "https:" && !callback.username && !callback.password &&
        callback.pathname.replace(/\/$/, "") === "/webhook/speko/tools" && !callback.search && !callback.hash;
    } catch {
      callbackReady = false;
    }
  } else {
    callbackReady = Boolean(httpOrigin);
  }

  const production = String(env.NODE_ENV || "").trim().toLowerCase() === "production";
  const stagingAttested = String(env.SPEKO_WORKSPACE_ENV || "").trim().toLowerCase() === "staging";
  const number = String(env.SPEKO_STAGING_TEST_NUMBER || speko.stagingTestNumber || "").trim();
  const validStagingTestNumber = Boolean(number && isE164(number));
  const checks = [
    check("process_environment", production ? "fail" : "pass", production ? "NODE_ENV must not be production" : "non-production process"),
    check("workspace_environment", stagingAttested ? "pass" : "fail", stagingAttested ? "staging label is self-attested, not remotely verified" : "set SPEKO_WORKSPACE_ENV=staging only for a non-production workspace"),
    check("api_key", String(speko.apiKey || "").trim() ? "pass" : "fail", String(speko.apiKey || "").trim() ? "configured; value redacted" : "SPEKO_API_KEY is missing"),
    check("agent_id", String(speko.agentId || "").trim() ? "pass" : "fail", String(speko.agentId || "").trim() ? "configured; value redacted" : "SPEKO_AGENT_ID is missing"),
    check("admin_api_token", adminApiToken ? "pass" : "fail", adminApiToken ? "configured; value redacted" : "ADMIN_API_TOKEN/API_SECRET is missing for the existing admin preflight routes"),
    check("api_base_url", apiOrigin ? "pass" : "fail", apiOrigin ? "explicit provider HTTPS origin matches the resolved adapter origin" : "SPEKO_BASE_URL must be explicitly configured as the provider-approved HTTPS origin used by the adapter"),
    check("voicednut_staging_api_origin", stagingApiOrigin ? "pass" : "fail", stagingApiOrigin ? "HTTPS origin is syntactically valid" : "SPEKO_STAGING_API_BASE_URL must be the HTTPS origin of the non-production Voicednut API"),
    check("http_callback_origin", httpOrigin ? "pass" : "fail", httpOrigin ? "HTTPS origin is configured" : "PUBLIC_HTTP_BASE_URL is missing or invalid"),
    check("websocket_origin", wsOrigin ? "pass" : "fail", wsOrigin ? "WSS origin is configured" : "PUBLIC_WS_BASE_URL is missing or invalid"),
    check("webhook_secret", isSpekoWebhookSecret(speko.webhookSecret) ? "pass" : "fail", isSpekoWebhookSecret(speko.webhookSecret) ? "valid format; value redacted" : "SPEKO_WEBHOOK_SECRET is required for signed lifecycle webhooks"),
  ];

  checks.push(check(
    "inbound_number_config",
    speko.inboundEnabled ? (isE164(speko.inboundPhoneNumber) ? "pass" : "fail") : "skip",
    speko.inboundEnabled
      ? (isE164(speko.inboundPhoneNumber) ? "inbound number is configured; value redacted; route mapping not checked" : "SPEKO_INBOUND_PHONE_NUMBER must be a valid E.164 number")
      : "inbound is disabled",
  ));

  if (speko.agentToolsEnabled) {
    checks.push(check("agent_tool_secret", isSpekoAgentToolWebhookSecret(speko.agentToolWebhookSecret) ? "pass" : "fail", isSpekoAgentToolWebhookSecret(speko.agentToolWebhookSecret) ? "valid format; value redacted" : "SPEKO_AGENT_TOOL_WEBHOOK_SECRET is required"));
    checks.push(check("agent_tool_callback", callbackReady ? "pass" : "fail", callbackReady ? "HTTPS callback URL/path syntax is configured; reachability and Speko registration are unverified" : "configure an HTTPS /webhook/speko/tools callback"));
  } else {
    checks.push(check("agent_tools", "skip", "Speko agent tools are disabled"));
  }

  checks.push(check("api_process_reachability", "skip", "not checked by this zero-network command"));
  const readOnlyRequired = new Set(["process_environment", "workspace_environment", "api_key", "agent_id", "admin_api_token", "api_base_url", "voicednut_staging_api_origin"]);
  if (speko.inboundEnabled === true) readOnlyRequired.add("inbound_number_config");
  const readOnlyReady = checks.filter((item) => readOnlyRequired.has(item.name)).every((item) => item.status === "pass");
  checks.push(check(
    "staging_test_number",
    stagingAttested ? (validStagingTestNumber ? "pass" : "fail") : "skip",
    validStagingTestNumber
      ? "E.164 destination allowlist configured; value redacted"
      : stagingAttested
        ? "SPEKO_STAGING_TEST_NUMBER must be a valid E.164 destination allowlist before a staging call can be submitted"
        : "only required when the Speko workspace is explicitly attested as staging",
  ));

  return {
    generated_at: new Date(options.now !== undefined ? options.now : Date.now()).toISOString(),
    workspace_environment: stagingAttested ? "staging_attested_not_verified" : "unknown",
    evidence_source: "offline_configuration_only",
    network_requests: 0,
    read_only_checks: [],
    live_actions_started: false,
    provider_mutations_started: false,
    pstn_calls_started: false,
    read_only_config_prerequisites_met: readOnlyReady,
    staging_api_origin: stagingApiOrigin,
    transports: { http_origin: httpOrigin, websocket_origin: wsOrigin },
    checks,
    gates: {
      evaluations: "not_run_until_tool_simulation_and_draft_targeting_are_confirmed",
      pstn_calls: "separate_explicit_approval_required",
      pstn_destination_allowlist: validStagingTestNumber ? "configured_value_redacted" : "blocked_missing_or_invalid",
      agent_or_number_mutations: "separate_explicit_approval_required",
      production_migrations_and_deployment: "not_performed",
    },
  };
}

function sanitizeCode(value) {
  const code = String(value || "").trim();
  return /^[a-z0-9_.-]{1,80}$/i.test(code) ? code : null;
}

async function readBoundedJson(response) {
  const chunks = [];
  let size = 0;
  const append = (chunk) => {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : ArrayBuffer.isView(chunk)
        ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > MAX_RESPONSE_BYTES) {
      response.body?.destroy?.();
      const error = new Error("Read-only response exceeds the size limit");
      error.code = "read_only_response_too_large";
      throw error;
    }
    chunks.push(buffer);
  };

  if (response.body && typeof response.body[Symbol.asyncIterator] === "function") {
    for await (const chunk of response.body) append(chunk);
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      const error = new Error("Read-only response is not valid JSON");
      error.code = "read_only_response_invalid";
      throw error;
    }
  }

  // Small fake responses in unit tests may expose only json(). Production node-fetch
  // responses use the bounded stream path above.
  if (typeof response.json === "function") {
    let body;
    try {
      body = await response.json();
    } catch {
      const error = new Error("Read-only response is not valid JSON");
      error.code = "read_only_response_invalid";
      throw error;
    }
    let serialized;
    try {
      serialized = JSON.stringify(body);
    } catch {
      serialized = "";
    }
    if (Buffer.byteLength(serialized || "") > MAX_RESPONSE_BYTES) {
      const error = new Error("Read-only response exceeds the size limit");
      error.code = "read_only_response_too_large";
      throw error;
    }
    return body;
  }

  const error = new Error("Read-only response body is unavailable");
  error.code = "read_only_response_invalid";
  throw error;
}

function boundedChecks(items, project) {
  const values = Array.isArray(items) ? items : [];
  return {
    checks: values.slice(0, MAX_SUMMARY_CHECKS).map(project),
    ...(values.length > MAX_SUMMARY_CHECKS ? { checks_truncated: true } : {}),
  };
}

function summarizeReadOnlyResponse(name, response, body, agentId) {
  const summary = { name, status: "fail", http_status: Number(response.status) || 0 };
  if (name === "agent_tool_evidence") {
    const evidence = body?.evidence;
    if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
      return { ...summary, code: "read_only_response_unexpected" };
    }
    summary.catalog_status = ["verified", "partial", "unknown"].includes(evidence.status)
      ? evidence.status
      : "unknown";
    summary.simulation_mode = ["safe", "unsafe", "unknown"].includes(evidence.simulation_mode)
      ? evidence.simulation_mode
      : "unknown";
    summary.evidence_age_seconds = Number.isSafeInteger(evidence.age_seconds) && evidence.age_seconds >= 0
      ? evidence.age_seconds
      : null;
    summary.missing_tool_count = Array.isArray(evidence.missing_tools) ? Math.min(evidence.missing_tools.length, 24) : 0;
    summary.unavailable_tool_count = Array.isArray(evidence.unavailable_tools) ? Math.min(evidence.unavailable_tools.length, 24) : 0;
    summary.evaluation_allowed = evidence.evaluation_allowed === true;
    if (response.ok && body.success === true && summary.evaluation_allowed &&
        summary.catalog_status === "verified" && summary.simulation_mode === "safe") {
      summary.status = "pass";
      return summary;
    }
    summary.code = summary.simulation_mode === "unsafe"
      ? "evaluation_simulation_not_safe"
      : "agent_tool_evidence_not_ready";
    return summary;
  }
  if (name === "inbound_assignment") {
    const evidence = body?.provider_assignment;
    if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
      return { ...summary, code: "read_only_response_unexpected" };
    }
    summary.provider_assignment = ["verified", "failed", "unknown"].includes(evidence.status)
      ? evidence.status
      : "unknown";
    summary.local_route_configured = body.local_route_configured === true;
    summary.evidence_age_seconds = Number.isSafeInteger(evidence.age_seconds) && evidence.age_seconds >= 0
      ? evidence.age_seconds
      : null;
    if (response.ok && body.success === true && summary.provider_assignment === "verified" &&
        summary.local_route_configured) {
      summary.status = "pass";
      return summary;
    }
    summary.code = "inbound_assignment_not_verified";
    return summary;
  }
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body) || body.success !== true) {
    if (sanitizeCode(body?.error || body?.code)) summary.code = sanitizeCode(body.error || body.code);
    else summary.code = "read_only_response_unexpected";
    return summary;
  }

  if (name === "agents") {
    if (!Array.isArray(body.agents)) return { ...summary, code: "read_only_response_unexpected" };
    const agents = body.agents;
    summary.count = agents.length;
    summary.selected_agent_present = agents.some((agent) => String(agent?.id || "") === agentId);
    if (!summary.selected_agent_present) {
      summary.code = "selected_agent_not_found";
      return summary;
    }
  } else if (name === "agent_versions") {
    if (!Array.isArray(body.versions)) return { ...summary, code: "read_only_response_unexpected" };
    const versions = body.versions;
    summary.count = versions.length;
  } else if (name === "agent_detail") {
    if (!body.agent || typeof body.agent !== "object" || Array.isArray(body.agent)) {
      return { ...summary, code: "read_only_response_unexpected" };
    }
  } else if (["router_models", "tts_models", "tts_voice_catalog"].includes(name)) {
    const key = name === "tts_voice_catalog" ? "voice_catalog" : "models";
    if (!Array.isArray(body[key])) return { ...summary, code: "read_only_response_unexpected" };
    summary.count = body[key].length;
  } else if (name === "call_preflight") {
    if (!Array.isArray(body.checks)) return { ...summary, code: "read_only_response_unexpected" };
    Object.assign(summary, boundedChecks(body.checks, (item) => ({
          key: String(item?.key || "unknown").slice(0, 64),
          ready: item?.ready === true,
          ...(sanitizeCode(item?.code) ? { code: sanitizeCode(item.code) } : {}),
        })));
    summary.success = body.checks.every((item) => item?.ready === true);
    if (body.success !== true || !summary.success) {
      summary.code = "call_preflight_not_ready";
      return summary;
    }
  } else if (name === "agent_tool_runtime") {
    summary.runtime_status = ["ready", "not_ready"].includes(body?.tool_runtime?.status)
      ? body.tool_runtime.status
      : "unknown";
    if (!Array.isArray(body?.tool_runtime?.checks)) return { ...summary, code: "read_only_response_unexpected" };
    Object.assign(summary, boundedChecks(body.tool_runtime.checks, (item) => ({
          key: String(item?.key || "unknown").slice(0, 64),
          ready: item?.ready === true,
          status: String(item?.status || "unknown").slice(0, 40),
        })));
    if (summary.runtime_status !== "ready" || !body.tool_runtime.checks.length ||
        body.tool_runtime.checks.some((item) => item?.ready !== true)) {
      summary.code = "agent_tool_runtime_not_ready";
      return summary;
    }
  } else {
    return { ...summary, code: "read_only_response_unexpected" };
  }
  summary.status = "pass";
  return summary;
}

async function runReadOnlyStagingChecks(options = {}) {
  const env = options.env || process.env;
  const speko = options.speko || {};
  const server = options.server || {};
  const apiOrigin = safeOrigin(env.SPEKO_STAGING_API_BASE_URL, ["https:"]);
  const adminApiToken = String(options.adminApiToken || env.ADMIN_API_TOKEN || env.API_SECRET || "").trim();
  const agentId = String(speko.agentId || "").trim();
  const report = buildSpekoStagingPreflight({ env, speko, server, adminApiToken });
  if (String(env.NODE_ENV || "").trim().toLowerCase() === "production" ||
      String(env.SPEKO_WORKSPACE_ENV || "").trim().toLowerCase() !== "staging" ||
      !report.read_only_config_prerequisites_met || !apiOrigin || !adminApiToken || !agentId) {
    const error = new Error("Speko staging read-only checks are blocked by configuration");
    error.code = "speko_staging_preflight_blocked";
    throw error;
  }
  if (typeof options.fetchFn !== "function") {
    const error = new Error("A fetch implementation is required for explicit read-only checks");
    error.code = "speko_staging_fetch_unavailable";
    throw error;
  }

  const agentPath = `/admin/speko/agents/${encodeURIComponent(agentId)}`;
  const paths = [
    ["agents", "/admin/speko/agents"],
    ["agent_detail", agentPath],
    ["agent_versions", `${agentPath}/versions`],
    ["router_models", "/admin/speko/models"],
    ["tts_models", "/admin/speko/tts/models"],
    ["tts_voice_catalog", "/admin/speko/tts/voice-catalog"],
    ["call_preflight", `/admin/speko/call-preflight?agent_id=${encodeURIComponent(agentId)}${speko.agentVersion ? `&agent_version=${encodeURIComponent(String(speko.agentVersion))}` : ""}`],
    ["agent_tool_runtime", `/admin/call-tools?provider=speko&agent_id=${encodeURIComponent(agentId)}`],
    ["agent_tool_evidence", "/admin/speko/tool-readiness"],
    ...(speko.inboundEnabled === true
      ? [["inbound_assignment", "/admin/speko/inbound-readiness"]]
      : []),
  ];
  const results = [];
  for (const [name, path] of paths) {
    const controller = new AbortController();
    const timeoutMs = Math.max(1000, Math.min(Number(options.timeoutMs) || 7000, 20000));
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await options.fetchFn(`${apiOrigin}${path}`, {
        method: "GET",
        headers: { "x-admin-token": adminApiToken, accept: "application/json" },
        signal: controller.signal,
        redirect: "error",
      });
      const body = await readBoundedJson(response);
      results.push(summarizeReadOnlyResponse(name, response, body, agentId));
    } catch (error) {
      results.push({
        name,
        status: "fail",
        code: error?.name === "AbortError"
          ? "read_only_check_timeout"
          : sanitizeCode(error?.code) || "read_only_check_unavailable",
      });
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    evidence_source: "read_only_network_checks_workspace_self_attested",
    network_requests: paths.length,
    live_actions_started: false,
    provider_mutations_started: false,
    pstn_calls_started: false,
    workspace_environment: "staging_attested_not_verified",
    read_only_checks: results,
    all_passed: results.every((item) => item.status === "pass"),
  };
}

function main() {
  const config = require("../config");
  const report = buildSpekoStagingPreflight({
    env: process.env,
    speko: config.speko,
    server: config.server,
    adminApiToken: config.admin?.apiToken,
  });
  const runNetworkChecks = process.argv.includes("--read-only-network");
  if (runNetworkChecks) {
    const fetch = require("node-fetch");
    runReadOnlyStagingChecks({
      env: process.env,
      speko: config.speko,
      server: config.server,
      adminApiToken: config.admin?.apiToken,
      fetchFn: fetch,
    }).then((checks) => {
      report.evidence_source = checks.evidence_source;
      report.network_requests = checks.network_requests;
      report.live_actions_started = checks.live_actions_started;
      report.provider_mutations_started = checks.provider_mutations_started;
      report.pstn_calls_started = checks.pstn_calls_started;
      report.workspace_environment = checks.workspace_environment;
      report.read_only_checks = checks.read_only_checks;
      report.all_read_only_checks_passed = checks.all_passed;
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = checks.all_passed ? 0 : 1;
    }).catch((error) => {
      report.read_only_checks.push({ status: "blocked", code: error?.code || "speko_staging_preflight_blocked" });
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = 1;
    });
    return;
  }
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.read_only_config_prerequisites_met ? 0 : 1;
}

if (require.main === module) main();

module.exports = {
  buildSpekoStagingPreflight,
  safeOrigin,
  readBoundedJson,
  runReadOnlyStagingChecks,
  summarizeReadOnlyResponse,
};
