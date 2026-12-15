function registerAdminRuntimeStatusRoutes(app, dependencies = {}) {
  const {
    requireAdminToken,
    getVoiceRuntimeAdminStatus,
    getActiveVoiceRuntimeSessionCounts,
    getProfileRuntimeStatus,
  } = dependencies;

  app.get("/admin/voice-runtime", requireAdminToken, async (_req, res) => {
    try {
      return res.json({
        success: true,
        runtime: getVoiceRuntimeAdminStatus(),
        active_calls: getActiveVoiceRuntimeSessionCounts(),
      });
    } catch (error) {
      console.error("Failed to fetch voice runtime status:", error);
      return res.status(500).json({
        success: false,
        error: "Failed to fetch voice runtime status",
      });
    }
  });

  app.get("/admin/profile-runtime", requireAdminToken, async (req, res) => {
    try {
      const callSid = String(req.query?.call_sid || req.query?.callSid || "").trim();
      return res.json({
        success: true,
        profile_runtime: getProfileRuntimeStatus({ callSid }),
        voice_runtime: getActiveVoiceRuntimeSessionCounts(),
      });
    } catch (error) {
      console.error("Failed to fetch profile runtime status:", error);
      return res.status(500).json({
        success: false,
        error: "Failed to fetch profile runtime status",
      });
    }
  });
}

module.exports = { registerAdminRuntimeStatusRoutes };
