'use strict';

/**
 * @typedef {import('../contracts/generated/callTimeline').components['schemas']['TimelineResponse']} CallTimelineResponse
 * @typedef {{
 *   get: (ctx: null, url: string, options: {
 *     timeout: number,
 *     signal?: AbortSignal,
 *     params: { limit: number, offset: number, telegram_chat_id: string }
 *   }) => Promise<{ data: unknown }>
 * }} CallTimelineTransport
 */

/**
 * @param {CallTimelineTransport} transport
 * @param {string} apiUrl
 * @param {string} callSid
 * @param {{ signal?: AbortSignal, limit: number, offset: number, telegramChatId: string }} options
 * @returns {Promise<CallTimelineResponse>}
 */
async function getCallTimeline(transport, apiUrl, callSid, options) {
  const response = await transport.get(
    null,
    `${apiUrl}/api/calls/${encodeURIComponent(callSid)}/timeline`,
    {
      timeout: 12000,
      ...(options.signal ? { signal: options.signal } : {}),
      params: {
        limit: options.limit,
        offset: options.offset,
        telegram_chat_id: options.telegramChatId,
      },
    },
  );
  return /** @type {CallTimelineResponse} */ (response.data);
}

module.exports = { getCallTimeline };
