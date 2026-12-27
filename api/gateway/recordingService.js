require('colors');
const config = require('../config');
const { TwilioVoiceAdapter } = require('../providers/telephony/TwilioVoiceAdapter');

async function recordingService(ttsService, callSid, options = {}) {
  const serviceConfig = options.config || config;
  const logger = options.logger || console;
  const wait = options.wait || ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
  try {
    logger.log?.(`🎤 Recording service called for call: ${callSid}`.cyan);
    
    if (serviceConfig.recording.enabled) {
      logger.log?.('📹 Recording is enabled, creating recording...'.green);
      
      if (!serviceConfig.twilio.accountSid || !serviceConfig.twilio.authToken) {
        throw new Error('Twilio credentials not configured for recording');
      }
      const adapter = options.twilioVoiceAdapter || new TwilioVoiceAdapter(serviceConfig.twilio, { logger });
      
      // Generate the recording message first
      logger.log?.('🎵 Generating recording announcement...'.cyan);
      await ttsService.generate({
        partialResponseIndex: null, 
        partialResponse: 'This call will be recorded.'
      }, 0, { throwOnError: true });
      
      // Wait a moment for the message to be sent
      await wait(1000);
      
      logger.log?.('📞 Creating Twilio recording...'.yellow);
      const recording = await adapter.startRecording(callSid, { recordingChannels: 'dual' });
          
      logger.log?.(`✅ Recording Created: ${recording.sid}`.green);
      return recording;
    } else {
      logger.log?.('📹 Recording is disabled (config.recording.enabled != true)'.yellow);
      return null;
    }
  } catch (err) {
    const rawCode = String(err?.normalizedCode || err?.code || 'recording_failed');
    const code = /^[a-z0-9_.-]{1,80}$/i.test(rawCode) ? rawCode : 'recording_failed';
    logger.error('recording_service_failed', { provider: 'twilio', code });
    // Don't throw the error - let the call continue without recording
    return null;
  }
}

module.exports = { recordingService };
