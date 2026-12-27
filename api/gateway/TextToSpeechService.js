const { Buffer } = require('node:buffer');
const EventEmitter = require('events');
const fetch = require('node-fetch');
const config = require('../config');
const { sanitizeVoiceOutputText } = require('../utils/voiceOutputGuard');
const { TWILIO_AUDIO_FORMAT } = require('./twilioAudioFormat');

const TTS_CACHE_TTL_MS = 15 * 60 * 1000;
const TTS_CACHE_MAX_ITEMS = 200;
const ttsCache = new Map(); // key -> { audio, at }
const ttsInflight = new Map(); // key -> Promise

function buildTtsCacheKey(text, voiceModel, audioSpec = {}) {
  const cleanText = String(text || '').trim();
  const encoding = String(audioSpec.encoding || TWILIO_AUDIO_FORMAT.encoding).toLowerCase();
  const sampleRate = Number(audioSpec.sampleRate) || TWILIO_AUDIO_FORMAT.sampleRate;
  const container = String(audioSpec.container || TWILIO_AUDIO_FORMAT.container).toLowerCase();
  return `${voiceModel || 'default'}::${encoding}:${sampleRate}:${container}::${cleanText}`;
}

function pruneTtsCache() {
  if (ttsCache.size <= TTS_CACHE_MAX_ITEMS) return;
  const entries = [...ttsCache.entries()].sort((a, b) => a[1].at - b[1].at);
  const overflow = entries.length - TTS_CACHE_MAX_ITEMS;
  for (let i = 0; i < overflow; i += 1) {
    ttsCache.delete(entries[i][0]);
  }
}

function createSafeTtsError(error) {
  const safeError = new Error('Text-to-speech generation failed');
  const code = typeof error?.code === 'string' ? error.code.trim() : '';
  safeError.code = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(code) ? code : 'tts_generation_failed';
  const status = Number(error?.status);
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    safeError.status = status;
  }
  return safeError;
}

class TextToSpeechService extends EventEmitter {
  constructor(options = {}) {
    super();
    this.voiceModel = options.voiceModel || null;
    this.encoding = String(options.encoding || TWILIO_AUDIO_FORMAT.encoding)
      .toLowerCase()
      .trim();
    this.sampleRate = Number.isFinite(Number(options.sampleRate))
      ? Number(options.sampleRate)
      : TWILIO_AUDIO_FORMAT.sampleRate;
    this.container = String(options.container || TWILIO_AUDIO_FORMAT.container)
      .toLowerCase()
      .trim();
    
    // Validate required environment variables
    if (!config.deepgram.apiKey) {
      console.error('❌ DEEPGRAM_API_KEY is not set');
    }
    if (!config.deepgram.voiceModel) {
      console.warn('⚠️ VOICE_MODEL not set, using default');
    }
    
    const activeVoice = this.voiceModel || config.deepgram.voiceModel || 'default';
    console.log(`🎵 TTS Service initialized with voice model: ${activeVoice}`);
  }

  async fetchSpeechAudio(text, voiceModel, audioSpec = {}) {
    const encoding = String(audioSpec.encoding || this.encoding || 'mulaw')
      .toLowerCase()
      .trim();
    const sampleRate = Number.isFinite(Number(audioSpec.sampleRate))
      ? Number(audioSpec.sampleRate)
      : this.sampleRate;
    const container = String(audioSpec.container || this.container || 'none')
      .toLowerCase()
      .trim();
    const query = new URLSearchParams({
      model: voiceModel,
      encoding,
      sample_rate: String(sampleRate),
      container,
    });
    const url = `https://api.deepgram.com/v1/speak?${query.toString()}`;
    console.log('TTS provider request started');
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Token ${config.deepgram.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text }),
      timeout: 10000
    });

    console.log('TTS provider response received', { status: response.status });
    if (response.status !== 200) {
      const error = new Error('TTS provider request failed');
      error.code = 'tts_provider_http_error';
      error.status = response.status;
      throw error;
    }

    const audioBuffer = await response.buffer();
    return Buffer.from(audioBuffer).toString('base64');
  }

  async generate(gptReply, interactionCount, options = {}) {
    const { partialResponseIndex, partialResponse } = gptReply || {};
    const silent = !!options.silent;

    if (!partialResponse) {
      console.warn('⚠️ TTS: No partialResponse provided');
      return { ok: false, reason: 'missing_partial_response' };
    }

    const sanitized = sanitizeVoiceOutputText(partialResponse, {
      maxChars: Number(options.maxChars || config.openRouter?.voiceOutputMaxChars || 260),
      fallbackText: 'Let me help you with that.'
    });
    const speechText = String(sanitized.text || '').trim();
    if (!speechText) {
      console.warn('⚠️ TTS: Sanitized response is empty');
      return { ok: false, reason: 'empty_speech_text' };
    }

    console.log('TTS generation started');

    try {
      const voiceModel = options.voiceModel || this.voiceModel || config.deepgram.voiceModel || 'aura-2-andromeda-en';
      const audioSpec = {
        encoding: options.encoding || this.encoding,
        sampleRate: options.sampleRate || this.sampleRate,
        container: options.container || this.container,
      };
      const key = buildTtsCacheKey(speechText, voiceModel, audioSpec);
      const cached = ttsCache.get(key);
      const now = Date.now();
      if (cached && now - cached.at < TTS_CACHE_TTL_MS) {
        if (!silent) {
          this.emit('speech', partialResponseIndex, cached.audio, speechText, interactionCount);
          this.emit('generation', { success: Boolean(cached.audio) });
        }
        return {
          ok: true,
          cached: true,
          voiceModel,
          text: speechText
        };
      }
      if (cached) {
        ttsCache.delete(key);
      }

      if (ttsInflight.has(key)) {
        const sharedAudio = await ttsInflight.get(key);
        if (sharedAudio && !silent) {
          this.emit('speech', partialResponseIndex, sharedAudio, speechText, interactionCount);
        }
        if (!silent) {
          this.emit('generation', { success: Boolean(sharedAudio) });
        }
        return {
          ok: Boolean(sharedAudio),
          shared: true,
          voiceModel,
          text: speechText
        };
      }

      const requestPromise = (async () => {
        try {
          const base64String = await this.fetchSpeechAudio(
            speechText,
            voiceModel,
            audioSpec,
          );
          ttsCache.set(key, { audio: base64String, at: Date.now() });
          pruneTtsCache();
          return base64String;
        } catch (primaryError) {
          const fallbackVoice = config.deepgram.voiceModel || 'aura-2-andromeda-en';
          if (fallbackVoice && fallbackVoice !== voiceModel) {
            try {
              const base64String = await this.fetchSpeechAudio(
                speechText,
                fallbackVoice,
                audioSpec,
              );
              const fallbackKey = buildTtsCacheKey(
                speechText,
                fallbackVoice,
                audioSpec,
              );
              ttsCache.set(fallbackKey, { audio: base64String, at: Date.now() });
              pruneTtsCache();
              return base64String;
            } catch (fallbackError) {
              throw fallbackError;
            }
          }
          throw primaryError;
        }
      })();

      ttsInflight.set(key, requestPromise);
      const base64String = await requestPromise.finally(() => {
        ttsInflight.delete(key);
      });
      if (base64String && !silent) {
        console.log(`✅ TTS audio generated, size: ${base64String.length} chars`.green);
        this.emit('speech', partialResponseIndex, base64String, speechText, interactionCount);
      }
      if (!silent) {
        this.emit('generation', { success: Boolean(base64String) });
      }
      return {
        ok: Boolean(base64String),
        voiceModel,
        text: speechText
      };
    } catch (err) {
      const safeError = createSafeTtsError(err);
      console.error('tts_generation_failed', {
        code: safeError.code,
        status: safeError.status || null,
      });

      // Keep runtime behavior deterministic:
      // - Throw only when caller explicitly asks for strict failure semantics.
      // - Emit error only when a listener exists to avoid unhandled EventEmitter errors.
      if (options.throwOnError === true) {
        if (!silent) this.emit('generation', { success: false });
        throw safeError;
      }
      if (!silent) this.emit('generation', { success: false });
      if (this.listenerCount('error') > 0) {
        this.emit('error', safeError);
      }
      return {
        ok: false,
        error: safeError
      };
    }
  }
}

module.exports = { TextToSpeechService };
