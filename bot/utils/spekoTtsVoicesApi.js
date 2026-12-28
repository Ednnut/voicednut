'use strict';

/** @typedef {import('../contracts/generated/botSpekoTtsVoices').components['schemas']['SpekoTtsVoiceResponse']} SpekoTtsVoiceResponse */
/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number, headers: Record<string, string> }) => Promise<{ data: unknown }> }} SpekoTtsVoicesTransport */

/** @param {SpekoTtsVoicesTransport} transport @param {string} apiUrl @param {Record<string, string>} headers @returns {Promise<SpekoTtsVoiceResponse>} */
async function listSpekoTtsVoices(transport, apiUrl, headers) {
  const response = await transport.get(null, `${apiUrl}/admin/speko/tts/voices`, {
    timeout: 10000,
    headers,
  });
  return /** @type {SpekoTtsVoiceResponse} */ (response.data);
}

module.exports = { listSpekoTtsVoices };
