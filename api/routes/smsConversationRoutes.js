"use strict";

function createActiveSmsConversationHandler(ctx = {}) {
  const smsService = ctx.smsService;

  return function handleActiveSmsConversation(req, res) {
    const phone = String(req.params?.phone || "").trim();
    if (!/^\+?[1-9]\d{5,19}$/.test(phone)) {
      return res.status(400).json({
        success: false,
        error: "Valid phone number is required",
      });
    }

    try {
      const current = smsService?.getConversation?.(phone) || null;
      const conversation = current
        ? {
            phone: String(current.phone || phone),
            messages: (Array.isArray(current.messages) ? current.messages : []).map((message) => ({
              role: String(message?.role || "unknown"),
              content: String(message?.content || ""),
              timestamp: message?.timestamp || null,
            })),
            created_at: current.created_at || null,
            last_activity: current.last_activity || null,
          }
        : null;
      return res.json({ success: true, conversation });
    } catch (error) {
      console.error("Failed to read active SMS conversation:", {
        code: error?.code || "active_sms_conversation_unavailable",
      });
      return res.status(503).json({
        success: false,
        error: "Active SMS conversation unavailable",
      });
    }
  };
}

module.exports = { createActiveSmsConversationHandler };
