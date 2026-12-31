"use strict";

function createCallCatalogCache(options = {}) {
  const ttlMs = Math.max(1000, Math.min(5 * 60 * 1000, Number(options.ttlMs) || 30000));
  const redis = options.redis || null;
  const keyPrefix = String(options.keyPrefix || "voicednut").trim().replace(/:+$/, "").slice(0, 64) || "voicednut";
  const memory = new Map();

  function keyFor(provider) {
    return `${keyPrefix}:call-catalog:${String(provider || "active").trim().toLowerCase()}`;
  }

  async function get(provider) {
    const key = keyFor(provider);
    if (redis?.get) {
      const value = await redis.get(key);
      if (value) {
        try { return JSON.parse(value); } catch (_) {}
      }
    }
    const entry = memory.get(key);
    if (!entry || entry.expiresAt <= Date.now()) {
      memory.delete(key);
      return null;
    }
    return entry.value;
  }

  async function set(provider, value) {
    const key = keyFor(provider);
    memory.set(key, { value, expiresAt: Date.now() + ttlMs });
    if (redis?.set) {
      await redis.set(key, JSON.stringify(value), "PX", ttlMs);
    }
    return value;
  }

  async function invalidate(provider) {
    const key = keyFor(provider);
    memory.delete(key);
    if (redis?.del) await redis.del(key);
  }

  async function invalidateAll() {
    for (const key of memory.keys()) memory.delete(key);
    if (redis?.keys && redis?.del) {
      const keys = await redis.keys(`${keyPrefix}:call-catalog:*`);
      if (Array.isArray(keys) && keys.length) await redis.del(...keys);
    }
  }
  function getStatus() {
    return {
      backend: redis ? "redis" : "memory",
      redisStatus: redis?.status || null,
      ttlMs,
    };
  }
  return { get, set, invalidate, invalidateAll, getStatus, ttlMs };
}

module.exports = { createCallCatalogCache };
