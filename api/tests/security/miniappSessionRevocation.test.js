"use strict";

const assert = require("node:assert/strict");
const { __testables } = require("../../app");

describe("Mini App session revocation", () => {
  it("consumes a valid session id in durable storage before rotation", async () => {
    let captured = null;
    const result = await __testables.durablyRevokeMiniAppSession(
      { jti: "session-old", exp: 2000 },
      {
        nowSeconds: 1900,
        requestId: "session-refresh-test",
        revoke: async (jti, ttlSeconds, options) => {
          captured = { jti, ttlSeconds, requestId: options.requestId };
          return { reserved: true, store: "db" };
        },
      },
    );

    assert.deepEqual(result, { ok: true, store: "db" });
    assert.deepEqual(captured, {
      jti: "session-old",
      ttlSeconds: 130,
      requestId: "session-refresh-test",
    });
  });

  it("rejects duplicate rotation attempts", async () => {
    const result = await __testables.durablyRevokeMiniAppSession(
      { jti: "session-old", exp: 2000 },
      {
        nowSeconds: 1900,
        revoke: async () => ({ reserved: false, store: "db" }),
      },
    );

    assert.deepEqual(result, {
      ok: false,
      status: 401,
      code: "miniapp_token_revoked",
      message: "Mini App session token was already revoked",
    });
  });

  it("fails closed if durable revocation storage is unavailable", async () => {
    const result = await __testables.durablyRevokeMiniAppSession(
      { jti: "session-old", exp: 2000 },
      {
        nowSeconds: 1900,
        revoke: async () => ({ reserved: true, store: "memory" }),
      },
    );

    assert.deepEqual(result, {
      ok: false,
      status: 503,
      code: "miniapp_session_revocation_unavailable",
      message: "Session revocation storage is unavailable; retry the request",
    });
  });

  it("rejects legacy tokens without a revocation id", async () => {
    const result = await __testables.durablyRevokeMiniAppSession({ exp: 2000 });
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
    assert.equal(result.code, "miniapp_auth_invalid");
  });

  it("checks revocation only through the durable store", async () => {
    const active = await __testables.checkDurableMiniAppSessionRevocation("session-old", {
      check: async (payload) => {
        assert.equal(payload.source, "miniapp_session_revocation");
        return { active: true };
      },
    });
    const inactive = await __testables.checkDurableMiniAppSessionRevocation("session-new", {
      check: async () => ({ active: false }),
    });

    assert.deepEqual(active, { ok: true, revoked: true, store: "db" });
    assert.deepEqual(inactive, { ok: true, revoked: false, store: "db" });
  });

  it("fails closed when durable revocation checks are unavailable", async () => {
    const missing = await __testables.checkDurableMiniAppSessionRevocation("session-old", {
      check: null,
    });
    const memoryOnly = await __testables.checkDurableMiniAppSessionRevocation("session-old", {
      check: async () => ({ active: true, store: "memory" }),
    });
    const failed = await __testables.checkDurableMiniAppSessionRevocation("session-old", {
      check: async () => { throw new Error("database unavailable"); },
    });

    assert.equal(missing.status, 503);
    assert.equal(missing.code, "miniapp_session_revocation_unavailable");
    assert.equal(memoryOnly.status, 503);
    assert.equal(memoryOnly.code, "miniapp_session_revocation_unavailable");
    assert.equal(failed.status, 503);
    assert.equal(failed.code, "miniapp_session_revocation_unavailable");
  });
  it("caps issued session lifetime below the durable revocation ceiling", () => {
    assert.equal(__testables.resolveMiniAppSessionTtlSeconds(undefined), 900);
    assert.equal(__testables.resolveMiniAppSessionTtlSeconds(30), 60);
    assert.equal(__testables.resolveMiniAppSessionTtlSeconds(3600.9), 3600);
    assert.equal(__testables.resolveMiniAppSessionTtlSeconds(24 * 60 * 60), 24 * 60 * 60 - 30);
  });

  it("accepts only token lifetimes whose revocation marker fits the store ceiling", () => {
    const maxLifetime = 24 * 60 * 60 - 30;
    assert.equal(__testables.isMiniAppSessionLifetimeSupported({ iat: 1000, exp: 1000 + maxLifetime }), true);
    assert.equal(__testables.isMiniAppSessionLifetimeSupported({ iat: 1000, exp: 1000 + maxLifetime + 1 }), false);
    assert.equal(__testables.isMiniAppSessionLifetimeSupported({ exp: 2000 }), false);
  });

  it("keeps revocation TTL at or below the durable store ceiling for a maximum-length session", async () => {
    let capturedTtl = null;
    const result = await __testables.durablyRevokeMiniAppSession(
      { jti: "session-max", exp: 1000 + 24 * 60 * 60 - 30 },
      {
        nowSeconds: 1000,
        revoke: async (_jti, ttlSeconds) => {
          capturedTtl = ttlSeconds;
          return { reserved: true, store: "db" };
        },
      },
    );

    assert.equal(result.ok, true);
    assert.equal(capturedTtl, 24 * 60 * 60);
  });
});
