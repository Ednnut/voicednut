"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { app } = require("../../app");

function findRoute(method, routePath) {
  return app._router.stack
    .map((layer) => layer.route)
    .find((route) => route?.path === routePath && route.methods?.[method]);
}

describe("provider-neutral call API contract", () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, "../../contracts/provider-neutral-calls.openapi.json"),
    "utf8",
  ));

  it("publishes an OpenAPI 3.1 contract", () => {
    assert.equal(contract.openapi, "3.1.0");
  });

  it("documents the authenticated provider-neutral call and catalog operations", () => {
    const required = [
      ["/api/v1/agents", "get"],
      ["/api/v1/agents/{id}", "get"],
      ["/api/v1/call-scripts", "get"],
      ["/api/v1/call-options", "get"],
      ["/api/v1/calls/preflight", "post"],
      ["/api/v1/calls", "post"],
    ];
    for (const [route, method] of required) {
      const operation = contract.paths[route]?.[method];
      assert.ok(operation, `${method.toUpperCase()} ${route} is documented`);
      assert.deepEqual(operation.security, [{ adminToken: [] }]);
    }
    assert.equal(contract.components.schemas.CallDispatchRequest.allOf[1].type, "object");
    assert.ok(contract.components.schemas.CallPreflightRequest.properties.variables);
  });

  it("mounts every contract route behind outbound authorization", () => {
    for (const [routePath, method] of [
      ["/api/v1/agents", "get"],
      ["/api/v1/agents/:id", "get"],
      ["/api/v1/call-scripts", "get"],
      ["/api/v1/call-options", "get"],
      ["/api/v1/calls/preflight", "post"],
      ["/api/v1/calls", "post"],
    ]) {
      const route = findRoute(method, routePath);
      assert.ok(route, `${method.toUpperCase()} ${routePath} is mounted`);
      assert.equal(route.stack[0]?.handle?.name, "requireOutboundAuthorization");
    }
  });
});
