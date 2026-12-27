"use strict";

const assert = require("node:assert/strict");
const { app, __testables } = require("../../app");

function findRoute(method, path) {
  const stack = app._router?.stack || app.router?.stack || [];
  const layer = stack.find((entry) => entry.route?.path === path && entry.route?.methods?.[method]);
  return layer?.route || null;
}

function assertScope(route, property, scope) {
  assert.ok(route, "route is registered");
  assert.ok(route.stack.some((layer) => layer.handle[property] === scope));
}

describe("scoped SPEKO route registration", () => {
  const cases = [
    ["post", "/admin/speko/agents", "speko:agent:create"],
    ["post", "/admin/speko/agents/:agentId/releases", "speko:agent:release-manage"],
    ["post", "/admin/speko/agents/:agentId/releases/:releaseId/revalidate", "speko:agent:release-manage"],
    ["put", "/admin/speko/agents/:agentId/draft", "speko:agent:draft-write"],
    ["delete", "/admin/speko/agents/:agentId/draft", "speko:agent:draft-write"],
    ["post", "/admin/speko/agents/:agentId/deploy", "speko:agent:deploy"],
    ["post", "/admin/speko/agents/:agentId/rollback", "speko:agent:deploy"],
    ["post", "/admin/speko/agents/:agentId/tools/sync-knowledge", "speko:agent:knowledge-sync"],
    ["post", "/admin/speko/agents/:agentId/lifecycle-reconciliation", "speko:agent:lifecycle-reconcile"],
    ["post", "/admin/speko/agents/:agentId/readiness-acknowledgements", "speko:agent:readiness-ack"],
    ["post", "/admin/speko/agents/:agentId/evaluation-reports", "speko:agent:evaluation-report"],
    ["post", "/admin/speko/agents/:agentId/releases/:releaseId/evaluation-evidence", "speko:agent:evaluation-evidence"],
    ["post", "/admin/speko/agents/:agentId/releases/:releaseId/operations/:operationId/reconcile", "speko:agent:release-reconcile"],
    ["post", "/admin/speko/webhook-inbox/:eventId/replay", "speko:webhook-inbox:replay"],
    ["post", "/admin/speko/callbacks/:callbackId/cancel", "speko:callbacks:manage"],
    ["post", "/admin/speko/callbacks/:callbackId/dispatch", "speko:callbacks:manage"],
    ["post", "/admin/speko/calls/:callSid/transfers/blind", "speko:call-control:operate"],
    ["post", "/admin/speko/calls/:callSid/transfers/warm", "speko:call-control:operate"],
    ["post", "/admin/speko/calls/:callSid/transfers/:transferId/complete", "speko:call-control:operate"],
    ["post", "/admin/speko/calls/:callSid/transfers/:transferId/cancel", "speko:call-control:operate"],
    ["post", "/admin/speko/webhook-deliveries/:deliveryId/redeliver", "speko:webhooks:redeliver"],
    ["post", "/admin/speko/knowledge-bases", "speko:knowledge-base:manage"],
    ["delete", "/admin/speko/knowledge-bases/:kbId", "speko:knowledge-base:manage"],
    ["post", "/admin/speko/call-control/dial", "speko:call-control:operate"],
    ["post", "/admin/speko/call-control/calls/:callId/reconcile", "speko:call-control:reconcile"],
    ["post", "/admin/speko/call-control/presence/token", "speko:call-control:operate"],
    ["post", "/admin/speko/call-control/legs/:controlId/join", "speko:call-control:operate"],
    ["post", "/admin/speko/call-control/controls/:controlId/:command", "speko:call-control:operate"],
    ["post", "/admin/speko/call-control/presence/register", "speko:call-control:operate"],
    ["post", "/admin/speko/call-control/presence/heartbeat", "speko:call-control:operate"],
    ["post", "/admin/speko/call-control/presence/status", "speko:call-control:operate"],
  ];

  for (const [method, path, expectedScope] of cases) {
    it(`${method.toUpperCase()} ${path} requires ${expectedScope}`, () => {
      const route = findRoute(method, path);
      assertScope(route, "requiredAdminScope", expectedScope);
    });
  }

  const namedCases = [
    ["post", "/admin/speko/agents/:agentId/releases/:releaseId/approval", "speko:release:approve"],
    ["put", "/admin/speko/call-control/brokers/:brokerId/owner", "speko:call-control:broker-admin"],
    ["delete", "/admin/speko/call-control/brokers/:brokerId/owner", "speko:call-control:broker-admin"],
  ];

  for (const [method, path, expectedScope] of namedCases) {
    it(`${method.toUpperCase()} ${path} requires named scope ${expectedScope}`, () => {
      assertScope(findRoute(method, path), "requiredNamedAdminScope", expectedScope);
    });
  }

  it("keeps every registered admin SPEKO write route behind named-scope middleware", () => {
    const writeMethods = new Set(["post", "put", "patch", "delete"]);
    const stack = app._router?.stack || app.router?.stack || [];
    const writeRoutes = stack.flatMap((entry) => {
      if (!entry.route || typeof entry.route.path !== "string" || !entry.route.path.startsWith("/admin/speko/")) {
        return [];
      }
      const methods = Object.keys(entry.route.methods || {}).filter((method) => writeMethods.has(method));
      return methods.map((method) => ({ method, route: entry.route }));
    });

    assert.equal(writeRoutes.length, 34);
    for (const { method, route } of writeRoutes) {
      assert.ok(route.stack.some((layer) => layer.handle.requiredAdminScope || layer.handle.requiredNamedAdminScope),
        `${method.toUpperCase()} ${route.path} has scope middleware`);
    }
  });
});

describe("scoped non-SPEKO admin route registration", () => {
  it("requires a named scope for cross-owner Mini App call timeline reads", () => {
    assertScope(findRoute("get", "/admin/calls/:callSid/timeline"),
      "requiredAdminScope", "admin:calls:timeline:read");
  });

  it("requires a named scope for SPEKO call-job reconciliation", () => {
    const route = findRoute("post", "/admin/call-jobs/dlq/:id/reconcile/speko");
    assertScope(route, "requiredAdminScope", "speko:call-jobs:reconcile");
  });

  it("requires a named scope for global provider changes", () => {
    assertScope(findRoute("post", "/admin/provider"), "requiredAdminScope", "admin:provider:manage");
  });

  it("requires a named scope for caller-flag writes", () => {
    assertScope(findRoute("post", "/api/caller-flags"), "requiredAdminScope", "admin:caller-flags:manage");
  });

  it("requires a named scope for inbound default-script changes", () => {
    assertScope(findRoute("put", "/api/inbound/default-script"), "requiredAdminScope", "admin:inbound:script-manage");
    assertScope(findRoute("delete", "/api/inbound/default-script"), "requiredAdminScope", "admin:inbound:script-manage");
  });

  it("requires call-script management scope for CRUD and clone writes", () => {
    assertScope(findRoute("post", "/api/call-scripts"), "requiredAdminScope", "admin:call-scripts:manage");
    assertScope(findRoute("put", "/api/call-scripts/:id"), "requiredAdminScope", "admin:call-scripts:manage");
    assertScope(findRoute("delete", "/api/call-scripts/:id"), "requiredAdminScope", "admin:call-scripts:manage");
    assertScope(findRoute("post", "/api/call-scripts/:id/clone"), "requiredAdminScope", "admin:call-scripts:manage");
  });

  it("requires a separate call-script rollback scope", () => {
    assertScope(findRoute("post", "/api/call-scripts/:id/rollback"), "requiredAdminScope", "admin:call-scripts:rollback");
  });

  it("separates call-script evidence, review, promotion, and simulation scopes", () => {
    assertScope(findRoute("put", "/api/call-scripts/:id/release-evidence"),
      "requiredAdminScope", "admin:call-scripts:evidence");
    assertScope(findRoute("post", "/api/call-scripts/:id/submit-review"),
      "requiredAdminScope", "admin:call-scripts:review");
    assertScope(findRoute("post", "/api/call-scripts/:id/review"),
      "requiredAdminScope", "admin:call-scripts:review");
    assertScope(findRoute("post", "/api/call-scripts/:id/promote-live"),
      "requiredAdminScope", "admin:call-scripts:promote");
    assertScope(findRoute("post", "/api/call-scripts/:id/simulate"),
      "requiredAdminScope", "admin:call-scripts:simulate");
  });

  it("scopes SMS script writes by operation risk", () => {
    assertScope(findRoute("post", "/api/sms/scripts"), "requiredAdminScope", "admin:sms-scripts:manage");
    assertScope(findRoute("put", "/api/sms/scripts/:scriptName"), "requiredAdminScope", "admin:sms-scripts:manage");
    assertScope(findRoute("delete", "/api/sms/scripts/:scriptName"), "requiredAdminScope", "admin:sms-scripts:manage");
    assertScope(findRoute("post", "/api/sms/scripts/:scriptName/rollback"), "requiredAdminScope", "admin:sms-scripts:rollback");
    assertScope(findRoute("post", "/api/sms/scripts/:scriptName/submit-review"), "requiredAdminScope", "admin:sms-scripts:review");
    assertScope(findRoute("post", "/api/sms/scripts/:scriptName/review"), "requiredAdminScope", "admin:sms-scripts:review");
    assertScope(findRoute("post", "/api/sms/scripts/:scriptName/promote-live"), "requiredAdminScope", "admin:sms-scripts:promote");
    assertScope(findRoute("post", "/api/sms/scripts/:scriptName/simulate"), "requiredAdminScope", "admin:sms-scripts:simulate");
    assertScope(findRoute("post", "/api/sms/scripts/:scriptName/preview"), "requiredAdminScope", "admin:sms-scripts:preview-send");
  });

  it("scopes every remaining generic-authenticated non-SPEKO write route", () => {
    const cases = [
      ["post", "/admin/voice-runtime", "admin:runtime:manage"],
      ["post", "/admin/provider/keypad-overrides/clear", "admin:provider:keypad-manage"],
      ["post", "/admin/miniapp/users/role", "admin:miniapp:role-manage"],
      ["post", "/admin/payment/feature", "admin:payment:feature-manage"],
      ["post", "/admin/call-jobs/dlq/:id/replay", "admin:call-jobs:replay"],
      ["post", "/admin/email/dlq/:id/replay", "admin:email:dlq-replay"],
      ["post", "/admin/provider-webhook-inbox/:eventRowId/replay", "provider:webhook-inbox:replay"],
      ["post", "/api/sms/reconcile", "admin:sms:reconcile"],
      ["post", "/api/payment/reconcile", "admin:payment:reconcile"],
    ];
    for (const [method, path, scope] of cases) {
      assertScope(findRoute(method, path), "requiredAdminScope", scope);
    }
  });
});

describe("Mini App call timeline bridge contract", () => {
  it("maps bounded call timeline requests to the scoped admin route", () => {
    const spec = __testables.buildMiniAppActionSpec("calls.timeline", {
      call_sid: "timeline_call_1",
      limit: 200,
      offset: 1000001,
    });
    assert.deepEqual(spec, {
      capability: "dashboard_view",
      method: "GET",
      path: "/admin/calls/timeline_call_1/timeline",
      query: { limit: 99, offset: 1000000 },
    });
  });

  it("rejects invalid call identifiers before building a timeline request", () => {
    const spec = __testables.buildMiniAppActionSpec("calls.timeline", { call_sid: "../foreign" });
    assert.deepEqual(spec, { error: "Valid call_sid is required" });
  });
});
