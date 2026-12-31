"use strict";

const assert = require("node:assert/strict");
const { createRequestIdempotency } = require("../../utils/requestIdempotency");

describe("API request idempotency", () => {
  it("deduplicates callback, dispatch, control, and webhook claims by kind and key", () => {
    const registry = createRequestIdempotency({ ttlMs: 60000 });
    assert.equal(registry.claim("callback", "callback-1").accepted, true);
    assert.equal(registry.claim("callback", "callback-1").reason, "duplicate");
    assert.equal(registry.claim("dispatch", "callback-1").accepted, true);
    assert.equal(registry.claim("control", "").accepted, false);
    assert.equal(registry.clear("dispatch", "callback-1"), true);
    assert.equal(registry.claim("dispatch", "callback-1").accepted, true);
  });
});
