const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const { registerAdminRuntimeStatusRoutes } = require("../../routes/adminRuntimeStatusRoutes");

function buildApp(overrides = {}) {
  const app = express();
  const dependencies = {
    requireAdminToken(req, res, next) {
      if (req.headers["x-admin-token"] !== "test-admin-token") {
        return res.status(401).json({ error: "Unauthorized" });
      }
      return next();
    },
    getVoiceRuntimeAdminStatus: () => ({ mode: "enhanced" }),
    getActiveVoiceRuntimeSessionCounts: () => ({ total: 2 }),
    getProfileRuntimeStatus: ({ callSid }) => ({ call_sid: callSid }),
    ...overrides,
  };

  registerAdminRuntimeStatusRoutes(app, dependencies);
  return app;
}

describe("admin runtime status routes", () => {
  it("requires admin authentication for both runtime status endpoints", async () => {
    const app = buildApp();

    await request(app).get("/admin/voice-runtime").expect(401);
    await request(app).get("/admin/profile-runtime").expect(401);
  });

  it("returns the existing runtime and active-call status shape", async () => {
    const response = await request(buildApp())
      .get("/admin/voice-runtime")
      .set("x-admin-token", "test-admin-token")
      .expect(200);

    assert.deepEqual(response.body, {
      success: true,
      runtime: { mode: "enhanced" },
      active_calls: { total: 2 },
    });
  });

  it("accepts both profile runtime call ID query aliases", async () => {
    const app = buildApp();
    const first = await request(app)
      .get("/admin/profile-runtime?call_sid=call-1")
      .set("x-admin-token", "test-admin-token")
      .expect(200);
    const second = await request(app)
      .get("/admin/profile-runtime?callSid=call-2")
      .set("x-admin-token", "test-admin-token")
      .expect(200);

    assert.deepEqual(first.body, {
      success: true,
      profile_runtime: { call_sid: "call-1" },
      voice_runtime: { total: 2 },
    });
    assert.deepEqual(second.body, {
      success: true,
      profile_runtime: { call_sid: "call-2" },
      voice_runtime: { total: 2 },
    });
  });

  it("preserves the generic failure response when a status getter throws", async () => {
    const response = await request(buildApp({
      getVoiceRuntimeAdminStatus() {
        throw new Error("private diagnostic");
      },
    }))
      .get("/admin/voice-runtime")
      .set("x-admin-token", "test-admin-token")
      .expect(500);

    assert.deepEqual(response.body, {
      success: false,
      error: "Failed to fetch voice runtime status",
    });
  });

  it("preserves the generic profile-runtime failure response", async () => {
    const response = await request(buildApp({
      getProfileRuntimeStatus() {
        throw new Error("private diagnostic");
      },
    }))
      .get("/admin/profile-runtime?call_sid=call-1")
      .set("x-admin-token", "test-admin-token")
      .expect(500);

    assert.deepEqual(response.body, {
      success: false,
      error: "Failed to fetch profile runtime status",
    });
  });
});
