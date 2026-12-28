'use strict';

/** @typedef {import('../contracts/generated/botEmailMessages').components['schemas']['EmailMessageTimelineResponse']} EmailMessageTimelineResponse */
/** @typedef {{ get: (ctx: object, url: string, options: { timeout: number, signal?: AbortSignal }) => Promise<{ data: unknown }> }} EmailMessageReadTransport */

/** @param {EmailMessageReadTransport} transport @param {string} apiUrl @param {object} ctx @param {string} messageId @param {{ signal?: AbortSignal }} [options] @returns {Promise<EmailMessageTimelineResponse>} */
async function getEmailMessageTimeline(transport, apiUrl, ctx, messageId, options = {}) {
  const response = await transport.get(ctx, `${apiUrl}/email/messages/${encodeURIComponent(messageId)}`, {
    timeout: 20000,
    ...options,
  });
  return /** @type {EmailMessageTimelineResponse} */ (response.data);
}

module.exports = { getEmailMessageTimeline };
