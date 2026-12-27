"use strict";

const assert = require("node:assert/strict");
const config = require("../../config");
const { __testables } = require("../../app");

describe("named administrator scope middleware", () => {
  const previousAdminToken = config.admin.apiToken;
  const previousUserTokens = config.admin.userTokens;
  const previousUserScopes = config.admin.userScopes;
  const previousEnforced = config.admin.namedScopesEnforced;

  after(() => {
    config.admin.apiToken = previousAdminToken;
    config.admin.userTokens = previousUserTokens;
    config.admin.userScopes = previousUserScopes;
    config.admin.namedScopesEnforced = previousEnforced;
  });

  function invoke(token, scope = "speko:agent:deploy") {
    const response = { statusCode: 200, body: null };
    const res = {
      set() { return this; },
      status(code) { response.statusCode = code; return this; },
      json(body) { response.body = body; return this; },
    };
    let passed = false;
    __testables.requireAdminScopeForTests(scope)(
      { headers: { "x-admin-token": token } }, res, () => { passed = true; },
    );
    return { ...response, passed };
  }

  it("rejects shared credentials and actors without the requested scope before next", () => {
    const sharedToken = "shared-admin-token-for-scope-tests";
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = sharedToken;
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = {};
    config.admin.namedScopesEnforced = true;

    assert.deepEqual(invoke(sharedToken), {
      statusCode: 403,
      body: { success: false, error: "named_admin_token_required" },
      passed: false,
    });
    assert.deepEqual(invoke(actorToken), {
      statusCode: 403,
      body: { success: false, error: "admin_scope_required", required_scope: "speko:agent:deploy" },
      passed: false,
    });
  });

  it("passes a named actor with the scope and preserves the opt-in default", () => {
    const sharedToken = "shared-admin-token-for-scope-tests";
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = sharedToken;
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:agent:deploy"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken).passed, true);

    config.admin.namedScopesEnforced = false;
    assert.equal(invoke(sharedToken).passed, true);
  });

  it("requires the webhook inbox replay scope when enforcement is enabled", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:agent:deploy"] };
    config.admin.namedScopesEnforced = true;

    const denied = invoke(actorToken, "speko:webhook-inbox:replay");
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.body.required_scope, "speko:webhook-inbox:replay");
    assert.equal(denied.passed, false);

    config.admin.userScopes = { operator: ["speko:webhook-inbox:replay"] };
    assert.equal(invoke(actorToken, "speko:webhook-inbox:replay").passed, true);

    config.admin.userScopes = { operator: ["speko:webhook-inbox:replay"] };
    const providerDenied = invoke(actorToken, "provider:webhook-inbox:replay");
    assert.equal(providerDenied.statusCode, 403);
    assert.equal(providerDenied.body.required_scope, "provider:webhook-inbox:replay");
    config.admin.userScopes = { operator: ["provider:webhook-inbox:replay"] };
    assert.equal(invoke(actorToken, "provider:webhook-inbox:replay").passed, true);
  });

  it("requires the call-control operate scope for SPEKO call operations", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:call-control:reconcile"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "speko:call-control:operate").body.required_scope,
      "speko:call-control:operate");
    config.admin.userScopes = { operator: ["speko:call-control:operate"] };
    assert.equal(invoke(actorToken, "speko:call-control:operate").passed, true);
  });

  it("requires the SPEKO call-job reconciliation scope", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:call-control:reconcile"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "speko:call-jobs:reconcile").body.required_scope,
      "speko:call-jobs:reconcile");
    config.admin.userScopes = { operator: ["speko:call-jobs:reconcile"] };
    assert.equal(invoke(actorToken, "speko:call-jobs:reconcile").passed, true);
  });

  it("requires the global provider management scope", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:call-control:operate"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "admin:provider:manage").body.required_scope, "admin:provider:manage");
    config.admin.userScopes = { operator: ["admin:provider:manage"] };
    assert.equal(invoke(actorToken, "admin:provider:manage").passed, true);
  });

  it("requires the caller-flags management scope", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["admin:provider:manage"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "admin:caller-flags:manage").body.required_scope,
      "admin:caller-flags:manage");
    config.admin.userScopes = { operator: ["admin:caller-flags:manage"] };
    assert.equal(invoke(actorToken, "admin:caller-flags:manage").passed, true);
  });

  it("requires the inbound default-script management scope", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["admin:caller-flags:manage"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "admin:inbound:script-manage").body.required_scope,
      "admin:inbound:script-manage");
    config.admin.userScopes = { operator: ["admin:inbound:script-manage"] };
    assert.equal(invoke(actorToken, "admin:inbound:script-manage").passed, true);
  });

  it("requires call-script management and rollback scopes independently", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["admin:call-scripts:manage"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "admin:call-scripts:manage").passed, true);
    assert.equal(invoke(actorToken, "admin:call-scripts:rollback").body.required_scope,
      "admin:call-scripts:rollback");
    config.admin.userScopes = { operator: ["admin:call-scripts:rollback"] };
    assert.equal(invoke(actorToken, "admin:call-scripts:manage").body.required_scope,
      "admin:call-scripts:manage");
    assert.equal(invoke(actorToken, "admin:call-scripts:rollback").passed, true);
  });

  it("keeps call-script evidence, review, promotion, and simulation privileges separate", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.namedScopesEnforced = true;
    const scopes = [
      "admin:call-scripts:evidence",
      "admin:call-scripts:review",
      "admin:call-scripts:promote",
      "admin:call-scripts:simulate",
    ];
    for (const scope of scopes) {
      config.admin.userScopes = { operator: [scope] };
      assert.equal(invoke(actorToken, scope).passed, true);
      for (const otherScope of scopes.filter((candidate) => candidate !== scope)) {
        assert.equal(invoke(actorToken, otherScope).body.required_scope, otherScope);
      }
    }
  });

  it("keeps callback and webhook redelivery scopes independent", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.namedScopesEnforced = true;

    config.admin.userScopes = { operator: ["speko:callbacks:manage"] };
    assert.equal(invoke(actorToken, "speko:callbacks:manage").passed, true);
    assert.equal(invoke(actorToken, "speko:webhooks:redeliver").body.required_scope, "speko:webhooks:redeliver");

    config.admin.userScopes = { operator: ["speko:webhooks:redeliver"] };
    assert.equal(invoke(actorToken, "speko:webhooks:redeliver").passed, true);
    assert.equal(invoke(actorToken, "speko:callbacks:manage").body.required_scope, "speko:callbacks:manage");
  });

  it("requires the SPEKO agent knowledge-sync scope", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:agent:draft-write"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "speko:agent:knowledge-sync").body.required_scope, "speko:agent:knowledge-sync");

    config.admin.userScopes = { operator: ["speko:agent:knowledge-sync"] };
    assert.equal(invoke(actorToken, "speko:agent:knowledge-sync").passed, true);
  });

  it("requires the SPEKO agent creation scope", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = {};
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "speko:agent:create").body.required_scope, "speko:agent:create");
    config.admin.userScopes = { operator: ["speko:agent:create"] };
    assert.equal(invoke(actorToken, "speko:agent:create").passed, true);
  });

  it("requires a distinct scope for SPEKO lifecycle reconciliation", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:agent:deploy"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "speko:agent:lifecycle-reconcile").body.required_scope, "speko:agent:lifecycle-reconcile");
    config.admin.userScopes = { operator: ["speko:agent:lifecycle-reconcile"] };
    assert.equal(invoke(actorToken, "speko:agent:lifecycle-reconcile").passed, true);
  });

  it("requires a separate SPEKO readiness acknowledgement scope", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:agent:deploy"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "speko:agent:readiness-ack").body.required_scope, "speko:agent:readiness-ack");
    config.admin.userScopes = { operator: ["speko:agent:readiness-ack"] };
    assert.equal(invoke(actorToken, "speko:agent:readiness-ack").passed, true);
  });

  it("requires a separate SPEKO operator evaluation-report scope", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:agent:readiness-ack"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "speko:agent:evaluation-report").body.required_scope, "speko:agent:evaluation-report");
    config.admin.userScopes = { operator: ["speko:agent:evaluation-report"] };
    assert.equal(invoke(actorToken, "speko:agent:evaluation-report").passed, true);
  });

  it("requires a separate SPEKO CLI evaluation-evidence import scope", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:agent:evaluation-report"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "speko:agent:evaluation-evidence").body.required_scope,
      "speko:agent:evaluation-evidence");
    config.admin.userScopes = { operator: ["speko:agent:evaluation-evidence"] };
    assert.equal(invoke(actorToken, "speko:agent:evaluation-evidence").passed, true);
  });

  it("requires a separate scope for release operation reconciliation", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = { operator: ["speko:agent:lifecycle-reconcile"] };
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "speko:agent:release-reconcile").body.required_scope, "speko:agent:release-reconcile");
    config.admin.userScopes = { operator: ["speko:agent:release-reconcile"] };
    assert.equal(invoke(actorToken, "speko:agent:release-reconcile").passed, true);
  });

  it("requires one scope for SPEKO knowledge-base creation and deletion", () => {
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = "shared-admin-token-for-scope-tests";
    config.admin.userTokens = { operator: actorToken };
    config.admin.userScopes = {};
    config.admin.namedScopesEnforced = true;
    assert.equal(invoke(actorToken, "speko:knowledge-base:manage").body.required_scope, "speko:knowledge-base:manage");
    config.admin.userScopes = { operator: ["speko:knowledge-base:manage"] };
    assert.equal(invoke(actorToken, "speko:knowledge-base:manage").passed, true);
  });

  it("selects the Mini App session actor's named token for internal bridge writes", () => {
    const sharedToken = "shared-admin-token-for-scope-tests";
    const actorToken = "named-admin-token-for-scope-tests-long";
    config.admin.apiToken = sharedToken;
    config.admin.userTokens = { operator: actorToken };
    assert.equal(__testables.getMiniAppBridgeAdminToken("operator"), actorToken);
    assert.equal(__testables.getMiniAppBridgeAdminToken("unmapped"), sharedToken);
    assert.equal(__testables.getMiniAppBridgeAdminToken(null), sharedToken);
  });

  it("uses named-token identity as the authoritative script audit actor", () => {
    assert.equal(__testables.getAdminActorIdForRequest({
      adminIdentity: { actorId: "api-operator", source: "named_admin_token" },
      headers: { "x-admin-user": "header-actor" },
    }, "body-actor"), "api-operator");
    assert.equal(__testables.getAdminActorIdForRequest({
      adminIdentity: { actorId: null, source: "shared_admin_token" },
      headers: { "x-admin-user": "header-actor" },
    }, "body-actor"), "body-actor");
    assert.equal(__testables.getAdminActorIdForRequest({
      headers: { "x-admin-user": "header-actor" },
    }), "header-actor");
  });
});
