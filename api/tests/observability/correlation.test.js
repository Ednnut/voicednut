"use strict";

const assert = require("node:assert/strict");
const {
  normalizeCorrelationId,
  attachCorrelationHeaders,
  addCorrelationToLog,
} = require("../../observability/correlation");

describe("correlation observability", () => {
  it("creates or preserves a bounded correlation ID and adds it to logs", () => {
    const req = { headers: { "x-correlation-id": "corr.ref-123" } };
    const headers = {};
    const res = { setHeader(name, value) { headers[name] = value; } };
    let continued = false;
    attachCorrelationHeaders(req, res, () => { continued = true; });
    assert.equal(continued, true);
    assert.equal(req.correlationId, "corr.ref-123");
    assert.equal(headers["x-correlation-id"], "corr.ref-123");
    assert.equal(normalizeCorrelationId("bad id <>"), "badid");
    assert.deepEqual(
      addCorrelationToLog({ event: "call" }, req),
      { event: "call", correlation_id: "corr.ref-123", request_id: "corr.ref-123" },
    );
  });
});
