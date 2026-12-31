const assert = require("node:assert/strict");

const compatibilityPairs = [
  ["../../adapters/TwilioVoiceAdapter", "../../providers/telephony/TwilioVoiceAdapter"],
  ["../../adapters/PlivoVoiceAdapter", "../../providers/telephony/PlivoVoiceAdapter"],
  ["../../adapters/VonageVoiceAdapter", "../../providers/telephony/VonageVoiceAdapter"],
  ["../../adapters/providerExclusivePolicy", "../../providers/providerExclusivePolicy"],
  ["../../adapters/providerFlowPolicy", "../../providers/providerFlowPolicy"],
  ["../../adapters/providerPreflight", "../../providers/providerPreflight"],
  ["../../adapters/providerState", "../../providers/providerState"],
  ["../../adapters/spekoCallControlService", "../../providers/telephony/spekoCallControlService"],
  ["../../adapters/spekoVoiceAdapter", "../../providers/telephony/spekoVoiceAdapter"],
  ["../../adapters/spekoWebhookSecurity", "../../providers/telephony/spekoWebhookSecurity"],
  ["../../routes/gpt", "../../gateway/EnhancedGptService"],
  ["../../routes/stream", "../../gateway/StreamService"],
  ["../../routes/transcription", "../../gateway/TranscriptionService"],
  ["../../routes/tts", "../../gateway/TextToSpeechService"],
  ["../../routes/voiceAgentBridge", "../../gateway/VoiceAgentBridge"],
  ["../../routes/recording", "../../gateway/recordingService"],
  ["../../routes/gather", "../../gateway/twilioGatherHandler"],
  ["../../routes/status", "../../gateway/statusWebhookService"],
  ["../../routes/email", "../../integrations/email/EmailService"],
  ["../../routes/sms", "../../integrations/sms/EnhancedSmsService"],
  ["../../services/callRoutes", "../../routes/calls"],
  ["../../services/customerAccountRoutes", "../../routes/customerAccountRoutes"],
  ["../../services/statusRoutes", "../../routes/statusRoutes"],
  ["../../services/webhookRoutes", "../../routes/webhookRoutes"],
  ["../../services/callCanary", "../../observability/callCanary"],
  ["../../services/callJobDiagnostics", "../../observability/callJobDiagnostics"],
  ["../../services/crmContactSyncService", "../../integrations/crm/crmContactSyncService"],
  ["../../services/databaseRateLimit", "../../middleware/databaseRateLimit"],
  ["../../services/deepgramVoiceAgentPreflight", "../../providers/stt/deepgramVoiceAgentPreflight"],
  ["../../services/deepgramVoiceModels", "../../providers/stt/deepgramVoiceModels"],
  ["../../services/miniappAuth", "../../middleware/miniappAuth"],
  ["../../services/paymentConnectorPolicy", "../../integrations/payments/paymentConnectorPolicy"],
  ["../../services/paymentEventNormalizer", "../../integrations/payments/paymentEventNormalizer"],
  ["../../services/paymentProviderSwitchboard", "../../integrations/payments/paymentProviderSwitchboard"],
  ["../../services/paypalPaymentService", "../../integrations/payments/paypalPaymentService"],
  ["../../services/postCallAutomationService", "../../integrations/postCallAutomation/postCallAutomationService"],
  ["../../services/postCallAutomationTriggers", "../../integrations/postCallAutomation/postCallAutomationTriggers"],
  ["../../services/postCallQaService", "../../evaluation/postCallQaService"],
  ["../../services/spekoAgentToolEvidence", "../../observability/spekoAgentToolEvidence"],
  ["../../services/spekoAgentToolReadiness", "../../observability/spekoAgentToolReadiness"],
  ["../../services/spekoAgentToolService", "../../functions/spekoAgentToolService"],
  ["../../services/spekoCapabilityEvidenceLedger", "../../observability/spekoCapabilityEvidenceLedger"],
  ["../../services/spekoInboundReadiness", "../../observability/spekoInboundReadiness"],
  ["../../services/spekoReleaseReadiness", "../../observability/spekoReleaseReadiness"],
  ["../../services/spekoRolloutGate", "../../observability/spekoRolloutGate"],
  ["../../services/spekoSupportReference", "../../observability/spekoSupportReference"],
  ["../../services/spekoWebhookTriage", "../../observability/spekoWebhookTriage"],
  ["../../services/squarePaymentService", "../../integrations/payments/squarePaymentService"],
  ["../../services/stripePaymentService", "../../integrations/payments/stripePaymentService"],
  ["../../services/voiceRuntimeControl", "../../core/voiceRuntimeControl"],
  ["../../services/webhookAuthConfig", "../../middleware/webhookAuthConfig"],
  ["../../functions/PersonalityEngine", "../../agents/PersonaManager"],
  ["../../functions/callToolAuthorization", "../../core/callToolAuthorization"],
  ["../../functions/connectorPacks", "../../functions/ConnectorPacks"],
  ["../../functions/connectorRegistry", "../../functions/ConnectorRegistry"],
];

describe("module path compatibility exports", () => {
  for (const [legacyPath, canonicalPath] of compatibilityPairs) {
    it(`${legacyPath} forwards to ${canonicalPath}`, () => {
      assert.strictEqual(require(legacyPath), require(canonicalPath));
    });
  }

  it("keeps the old adapter index pointed at the canonical voice adapters", () => {
    const legacyAdapters = require("../../adapters");
    assert.strictEqual(
      legacyAdapters.PlivoVoiceAdapter,
      require("../../providers/telephony/PlivoVoiceAdapter"),
    );
    assert.strictEqual(
      legacyAdapters.VonageVoiceAdapter,
      require("../../providers/telephony/VonageVoiceAdapter"),
    );
  });
});
