"use strict";

const assert = require("node:assert/strict");
const { registerCallOptionsRoutes } = require("../../routes/callOptionsRoutes");

function makeResponse() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    headers,
    set(name, value) { headers[name.toLowerCase()] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    end() { return this; },
  };
}

function makeRoutes(overrides = {}) {
  const routes = new Map();
  const auth = (_req, _res, next) => next();
  const dependencies = {
    requireOutboundAuthorization: auth,
    getActiveProvider: async () => "twilio",
    listAgents: async () => ({ agents: [{ id: "general" }] }),
    listScripts: async () => ({ scripts: [{ id: 1, name: "Welcome" }] }),
    getAgent: async () => ({ id: "general", version: 1 }),
    getCallOptions: async (provider) => ({ readiness: "ready", provider }),
    preflightCall: async () => ({ success: true, checks: [{ key: "provider", ready: true }] }),
    getCallerId: async () => "+12015550001",
    dispatchOutboundCall: async (req, res) => res.json({ success: true, body: req.body }),
    ...overrides,
  };
  const app = {
    get: (path, ...handlers) => routes.set(`GET ${path}`, handlers),
    post: (path, ...handlers) => routes.set(`POST ${path}`, handlers),
    patch: (path, ...handlers) => routes.set(`PATCH ${path}`, handlers),
  };
  registerCallOptionsRoutes(app, dependencies);
  return { routes, dependencies, auth };
}

async function run() {
  assert.throws(() => registerCallOptionsRoutes({ get() {}, post() {} }, {}), /requires requireOutboundAuthorization/);

  const fixture = makeRoutes();
  for (const [route, handlers] of fixture.routes) {
    assert.equal(handlers[0], fixture.auth, `${route} must be authenticated`);
  }

  const preferencesGet = fixture.routes.get("GET /api/v1/operator-preferences")[1];
  const preferencesResponse = makeResponse();
  await preferencesGet({ adminIdentity: { actorId: "operator-1" }, headers: {} }, preferencesResponse);
  assert.equal(preferencesResponse.body.preferences.layout, "compact");
  const preferencesPatch = fixture.routes.get("PATCH /api/v1/operator-preferences")[1];
  const patchResponse = makeResponse();
  await preferencesPatch({
    adminIdentity: { actorId: "operator-1" },
    headers: {},
    body: { layout: "expanded", transcript_turns: 5, notification_level: "urgent", language: "fr" },
  }, patchResponse);
  assert.equal(patchResponse.body.preferences.layout, "expanded");
  const invalidPatch = makeResponse();
  await preferencesPatch({
    adminIdentity: { actorId: "operator-1" },
    headers: {},
    body: { transcript_turns: 99 },
  }, invalidPatch);
  assert.equal(invalidPatch.statusCode, 400);

  const callOptions = fixture.routes.get("GET /api/v1/call-options")[1];
  const optionsResponse = makeResponse();
  await callOptions({ query: {}, headers: {} }, optionsResponse);
  assert.equal(optionsResponse.body.provider, "twilio");
  assert.equal(optionsResponse.body.readiness, "ready");
  assert.deepEqual(optionsResponse.body.agents.items, [{ id: "general" }]);
  assert.deepEqual(optionsResponse.body.scripts.items, [{ id: 1, name: "Welcome" }]);
  assert.deepEqual(optionsResponse.body.caller_ids, [{
    id: "+12015550001", number: "+12015550001", provider: "twilio", default: true,
  }]);
  assert.equal(optionsResponse.body.operator_preferences.layout, "compact");

  const agentsRoute = fixture.routes.get("GET /api/v1/agents")[1];
  const firstPage = makeResponse();
  await agentsRoute({ query: { limit: "1" }, headers: {} }, firstPage);
  assert.deepEqual(firstPage.body.agents, [{ id: "general" }]);
  assert.deepEqual(firstPage.body.items, [{ id: "general" }]);
  assert.equal(firstPage.body.next_cursor, null);
  assert.ok(firstPage.headers.etag);
  const cachedPage = makeResponse();
  await agentsRoute({ query: { limit: "1" }, headers: { "if-none-match": firstPage.headers.etag } }, cachedPage);
  assert.equal(cachedPage.statusCode, 304);

  let catalogsAvailable = true;
  const staleCatalog = makeRoutes({
    listAgents: async () => {
      if (!catalogsAvailable) throw new Error("agent_catalog_down");
      return { agents: [{ id: "cached-agent", version: 2 }] };
    },
    listScripts: async () => {
      if (!catalogsAvailable) throw new Error("script_catalog_down");
      return { scripts: [{ id: 8, name: "Cached script", version: 3 }] };
    },
    getCallOptions: async () => {
      if (!catalogsAvailable) throw new Error("options_down");
      return { readiness: "ready" };
    },
    getAgent: async () => {
      if (!catalogsAvailable) throw new Error("agent_detail_down");
      return { id: "cached-agent", version: 2 };
    },
  });
  const freshOptions = makeResponse();
  await staleCatalog.routes.get("GET /api/v1/call-options")[1]({ query: {}, headers: {} }, freshOptions);
  catalogsAvailable = false;
  const staleAgents = makeResponse();
  await staleCatalog.routes.get("GET /api/v1/agents")[1]({ query: { provider: "twilio" }, headers: {} }, staleAgents);
  assert.equal(staleAgents.body.stale, true);
  assert.equal(staleAgents.body.agents[0].id, "cached-agent");
  assert.ok(staleAgents.headers.warning);
  const staleOptions = makeResponse();
  await staleCatalog.routes.get("GET /api/v1/call-options")[1]({ query: {}, headers: {} }, staleOptions);
  assert.equal(staleOptions.body.catalog_stale, true);
  assert.equal(staleOptions.body.scripts.items[0].id, 8);
  const staleAgentDetail = makeResponse();
  await staleCatalog.routes.get("GET /api/v1/agents/:id")[1]({
    query: { provider: "twilio" }, params: { id: "cached-agent" },
  }, staleAgentDetail);
  assert.equal(staleAgentDetail.body.stale, true);
  assert.equal(staleAgentDetail.body.agent.id, "cached-agent");

  const scriptsRoute = fixture.routes.get("GET /api/v1/call-scripts")[1];
  const scriptsPage = makeResponse();
  await scriptsRoute({ query: { limit: "1" }, headers: {} }, scriptsPage);
  assert.equal(scriptsPage.body.total, 1);
  const invalidCursor = makeResponse();
  await scriptsRoute({ query: { cursor: "not-a-cursor" }, headers: {} }, invalidCursor);
  assert.equal(invalidCursor.statusCode, 400);

  const catalog = makeRoutes({
    listAgents: async () => ({ agents: [{ id: "a" }, { id: "b" }, { id: "c" }] }),
    listScripts: async () => ({ scripts: [{ id: 1 }, { id: 2 }, { id: 3 }] }),
  });
  const firstScriptsPage = makeResponse();
  await catalog.routes.get("GET /api/v1/call-scripts")[1](
    { query: { limit: "1" }, headers: {} },
    firstScriptsPage,
  );
  assert.ok(firstScriptsPage.body.next_cursor);
  const secondScriptsPage = makeResponse();
  await catalog.routes.get("GET /api/v1/call-scripts")[1](
    { query: { limit: "1", cursor: firstScriptsPage.body.next_cursor }, headers: {} },
    secondScriptsPage,
  );
  assert.deepEqual(secondScriptsPage.body.items, [{ id: 2 }]);
  const preflight = fixture.routes.get("POST /api/v1/calls/preflight")[1];
  const consentBlocked = makeResponse();
  await preflight({ body: { provider: "twilio", number: "+12015550123" } }, consentBlocked);
  assert.equal(consentBlocked.statusCode, 422);
  assert.equal(consentBlocked.body.error, "consent_confirmation_required");

  const timezoneBlocked = makeResponse();
  await preflight({
    body: {
      provider: "twilio",
      number: "+12015550123",
      customer: { phone: "+12015550123", consentConfirmed: true, timezone: "Not/A-Timezone" },
    },
  }, timezoneBlocked);
  assert.equal(timezoneBlocked.statusCode, 422);
  assert.equal(timezoneBlocked.body.success, false);
  assert.ok(timezoneBlocked.body.checks.some((check) => check.key === "calling_hours"));

  const stalePreflight = makeRoutes({
    getAgent: async (_provider, id) => ({ id, version: 5 }),
    listScripts: async () => ({ scripts: [{ id: 12, version: 4 }] }),
  });
  const staleSelectionResponse = makeResponse();
  await stalePreflight.routes.get("POST /api/v1/calls/preflight")[1]({ body: {
    provider: "twilio",
    customer: { phone: "+12015550123", consentConfirmed: true },
    agentId: "general",
    agentVersion: 4,
  } }, staleSelectionResponse);
  assert.equal(staleSelectionResponse.statusCode, 409);
  assert.equal(staleSelectionResponse.body.error, "agent_version_changed");
  const staleScriptSelectionResponse = makeResponse();
  await stalePreflight.routes.get("POST /api/v1/calls/preflight")[1]({ body: {
    provider: "twilio",
    customer: { phone: "+12015550123", consentConfirmed: true },
    scriptId: 12,
    scriptVersion: 3,
  } }, staleScriptSelectionResponse);
  assert.equal(staleScriptSelectionResponse.statusCode, 409);
  assert.equal(staleScriptSelectionResponse.body.error, "script_version_changed");
  const unavailableCallerIdResponse = makeResponse();
  await fixture.routes.get("POST /api/v1/calls/preflight")[1]({ body: {
    provider: "twilio",
    customer: { phone: "+12015550123", consentConfirmed: true },
    callerId: "+12015550999",
  } }, unavailableCallerIdResponse);
  assert.equal(unavailableCallerIdResponse.statusCode, 422);
  assert.equal(unavailableCallerIdResponse.body.error, "caller_id_not_available");

  const ordered = [];
  const dispatchRoutes = makeRoutes({
    listScripts: async () => ({ scripts: [{ id: 12, version: 3 }] }),
    preflightCall: async () => {
      ordered.push("preflight");
      return { success: true, checks: [] };
    },
    dispatchOutboundCall: async (req, res) => {
      ordered.push("dispatch");
      return res.json({ success: true, body: req.body });
    },
  });
  const dispatch = dispatchRoutes.routes.get("POST /api/v1/calls")[1];
  const dispatched = makeResponse();
  await dispatch({ body: {
    customer: { phone: "+12015550123", name: "Ari", consentConfirmed: true },
    provider: "twilio",
    agentId: "general",
    agentVersion: 1,
    scriptId: 12,
    scriptVersion: 3,
    variables: { customer: "Ari" },
    idempotencyKey: "attempt-key-123",
  } }, dispatched);
  assert.deepEqual(ordered, ["preflight", "dispatch"]);
  assert.equal(dispatched.body.body.number, "+12015550123");
  assert.equal(dispatched.body.body.business_id, "general");
  assert.equal(dispatched.body.body.script_id, 12);
  assert.equal(dispatched.body.body.script_version, 3);
  assert.equal(dispatched.body.body.idempotency_key, "attempt-key-123");
  assert.deepEqual(dispatched.body.body.variables, {
    customer: "Ari", customer_name: "Ari", name: "Ari", recipient: "Ari",
  });

  let staleScriptDispatched = false;
  const staleScript = makeRoutes({
    listScripts: async () => ({ scripts: [{ id: 12, version: 4 }] }),
    dispatchOutboundCall: async (_req, res) => {
      staleScriptDispatched = true;
      return res.json({ success: true });
    },
  });
  const staleScriptResponse = makeResponse();
  await staleScript.routes.get("POST /api/v1/calls")[1]({ body: {
    customer: { phone: "+12015550123", consentConfirmed: true },
    provider: "twilio", scriptId: 12, scriptVersion: 3,
  } }, staleScriptResponse);
  assert.equal(staleScriptResponse.statusCode, 409);
  assert.equal(staleScriptResponse.body.error, "script_version_changed");
  assert.equal(staleScriptDispatched, false);

  let staleAgentDispatched = false;
  const staleAgent = makeRoutes({
    getAgent: async (_provider, id) => ({ id, version_number: 5 }),
    dispatchOutboundCall: async (_req, res) => {
      staleAgentDispatched = true;
      return res.json({ success: true });
    },
  });
  const staleAgentResponse = makeResponse();
  await staleAgent.routes.get("POST /api/v1/calls")[1]({ body: {
    customer: { phone: "+12015550123", consentConfirmed: true },
    provider: "twilio", agentId: "general", agentVersion: 4,
  } }, staleAgentResponse);
  assert.equal(staleAgentResponse.statusCode, 409);
  assert.equal(staleAgentResponse.body.error, "agent_version_changed");
  assert.equal(staleAgentDispatched, false);

  const changed = makeRoutes({ getActiveProvider: async () => "plivo" });
  const changedResponse = makeResponse();
  await changed.routes.get("POST /api/v1/calls")[1]({ body: {
    customer: { phone: "+12015550123", consentConfirmed: true }, provider: "twilio",
  } }, changedResponse);
  assert.equal(changedResponse.statusCode, 409);
  assert.equal(changedResponse.body.error, "provider_changed");

  const badTimezone = makeRoutes();
  const badTimezoneResponse = makeResponse();
  await badTimezone.routes.get("POST /api/v1/calls")[1]({
    body: {
      customer: { phone: "+12015550123", consentConfirmed: true, timezone: "Mars/Olympus" },
      provider: "twilio",
    },
  }, badTimezoneResponse);
  assert.equal(badTimezoneResponse.statusCode, 422);
  assert.equal(badTimezoneResponse.body.error, "call_preflight_failed");

  for (const provider of ["speko", "twilio", "plivo", "vonage"]) {
    let submittedBody = null;
    const providerFixture = makeRoutes({
      getActiveProvider: async () => provider,
      listScripts: async () => ({ scripts: [{ id: 7, version: 2 }] }),
      getAgent: async (_provider, id) => ({ id, version: 4 }),
      dispatchOutboundCall: async (req, res) => {
        submittedBody = req.body;
        return res.json({ success: true });
      },
    });
    const result = makeResponse();
    await providerFixture.routes.get("POST /api/v1/calls")[1]({ body: {
      customer: { phone: "+12015550123", consentConfirmed: true },
      provider,
      agentId: "agent_fixture",
      agentVersion: 4,
      scriptId: 7,
      scriptVersion: 2,
      idempotencyKey: `matrix-${provider}-1`,
    } }, result);
    assert.equal(result.statusCode, 200, `${provider} accepts the provider-neutral DTO`);
    assert.equal(submittedBody.preferred_provider, provider);
    assert.equal(submittedBody.speko_agent_id, provider === "speko" ? "agent_fixture" : undefined);
    assert.equal(submittedBody.business_id, provider === "speko" ? undefined : "agent_fixture");
  }
}

describe("provider-neutral call routes", () => {
  it("fail closed and revalidate consent, provider, and preflight before dispatch", async () => {
    await run();
  });
});
