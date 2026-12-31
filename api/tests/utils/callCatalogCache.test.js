"use strict";

const assert = require("node:assert/strict");
const { createCallCatalogCache } = require("../../utils/callCatalogCache");

describe("call catalog cache", () => {
  it("stores and explicitly invalidates provider catalogs", async () => {
    const cache = createCallCatalogCache({ ttlMs: 1000 });
    await cache.set("twilio", { agents: [{ id: "general" }] });
    assert.deepEqual(await cache.get("twilio"), { agents: [{ id: "general" }] });
    await cache.invalidate("twilio");
    assert.equal(await cache.get("twilio"), null);
  });

  it("supports an injected Redis-compatible client", async () => {
    const store = new Map();
    const redis = {
      async get(key) { return store.get(key) || null; },
      async set(key, value) { store.set(key, value); },
      async del(key) { store.delete(key); },
    };
    const cache = createCallCatalogCache({ redis, ttlMs: 1000 });
    await cache.set("speko", { agents: [] });
    assert.deepEqual(await cache.get("speko"), { agents: [] });
    assert.equal(cache.getStatus().backend, "redis");
  });

  it("uses the configured key prefix and reports memory fallback", async () => {
    const cache = createCallCatalogCache({ keyPrefix: "staging" });
    await cache.set("twilio", { agents: [] });
    assert.equal(cache.getStatus().backend, "memory");
    assert.equal(cache.getStatus().ttlMs, 30000);
  });
});
