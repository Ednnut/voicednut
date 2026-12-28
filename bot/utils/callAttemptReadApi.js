'use strict';

/** @typedef {import('../contracts/generated/botCallAttempts').components['schemas']['OutboundCallAttemptResponse']} OutboundCallAttemptResponse */
/** @typedef {{ get: (ctx: object, url: string, options: { timeout: number, retry: { retries: 0 } }) => Promise<{ data: unknown }> }} CallAttemptReadTransport */

/** @param {CallAttemptReadTransport} transport @param {string} apiUrl @param {object} ctx @param {string} idempotencyKey @param {string} telegramChatId @returns {Promise<OutboundCallAttemptResponse>} */
async function getOutboundCallAttempt(transport, apiUrl, ctx, idempotencyKey, telegramChatId) {
  const query = new URLSearchParams({ telegram_chat_id: String(telegramChatId || '') });
  const response = await transport.get(
    ctx,
    `${apiUrl}/api/call-attempts/${encodeURIComponent(idempotencyKey)}?${query.toString()}`,
    { timeout: 10000, retry: { retries: 0 } },
  );
  return /** @type {OutboundCallAttemptResponse} */ (response.data);
}

module.exports = { getOutboundCallAttempt };
