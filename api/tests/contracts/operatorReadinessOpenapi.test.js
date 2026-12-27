const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { registerStatusRoutes } = require("../../routes/statusRoutes");

describe("operator readiness OpenAPI contract", () => {
  const contract = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../contracts/operator-readiness.openapi.json"), "utf8"),
  );

  it("documents the existing authenticated operator status read routes", () => {
    const registrations = [];
    registerStatusRoutes({
      get(route, ...handlers) {
        registrations.push({ route, handlers });
      },
    }, {});

    const readinessRoute = registrations.find((entry) => entry.route === "/ready");
    assert.ok(readinessRoute, "status route registration must keep /ready");
    assert.equal(readinessRoute.handlers.length, 1);
    assert.deepEqual(Object.keys(contract.paths), [
      "/ready",
      "/admin/speko/webhook-inbox",
      "/admin/call-jobs/dlq/summary",
    ]);
    assert.ok(contract.paths["/ready"].get);
    assert.equal(contract.components.securitySchemes.AdminToken.name, "x-admin-token");
    assert.deepEqual(Object.keys(contract.paths["/ready"].get.responses).sort(), ["200", "401", "503"]);
    assert.equal(contract.paths["/admin/speko/webhook-inbox"].get.operationId, "listOperatorSpekoWebhookInbox");
    assert.equal(contract.paths["/admin/call-jobs/dlq/summary"].get.operationId, "listOperatorCallJobDlqSummaries");
    for (const route of Object.values(contract.paths)) {
      assert.deepEqual(route.get.security, [{ AdminToken: [] }]);
    }
  });

  it("documents the readiness fields consumed by the Bot without restricting API extensions", () => {
    const response = contract.components.schemas.ReadinessResponse;
    const serviceSchemas = contract.components.schemas.ReadinessServices.properties;
    assert.equal(response.additionalProperties, true);
    assert.equal(serviceSchemas.database.properties.connected.type, "boolean");
    assert.equal(serviceSchemas.webhook_service.properties.status.type, "string");
    assert.equal(serviceSchemas.call_jobs.properties.pending.type, "integer");
    assert.equal(serviceSchemas.call_jobs.properties.open_dead_letters.type, "integer");
    assert.equal(serviceSchemas.notification_system.properties.success_rate.type, "string");
    assert.equal(serviceSchemas.provider_failover.additionalProperties.type, "object");
    assert.equal(response.properties.adaptation_engine.properties.available_scripts.type, "integer");
  });

  it("documents sanitized inbox and dead-letter row fields consumed by the Bot", () => {
    const schemas = contract.components.schemas;
    assert.equal(schemas.SpekoWebhookInboxResponse.properties.rows.items.$ref,
      "#/components/schemas/SpekoWebhookInboxRow");
    for (const field of ["event_id", "status", "attempts", "safe_error_code", "replay_eligible", "replay_action"]) {
      assert.ok(schemas.SpekoWebhookInboxRow.properties[field], `webhook row must document ${field}`);
    }
    assert.equal(schemas.CallJobDlqSummaryResponse.properties.rows.items.$ref,
      "#/components/schemas/CallJobDlqSummary");
    for (const field of ["job_id", "job_type", "attempts", "dead_letter_reason", "status"]) {
      assert.ok(schemas.CallJobDlqSummary.properties[field], `DLQ row must document ${field}`);
    }
    assert.equal(schemas.CallJobDlqSummary.properties.job_id.type, "integer");
    assert.deepEqual(schemas.CallJobDlqSummary.properties.dead_letter_reason.type, ["string", "null"]);
  });
});
