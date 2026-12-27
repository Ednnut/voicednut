'use strict';

/**
 * @typedef {import('../contracts/generated/operatorReadiness').components['schemas']['ReadinessResponse']} OperatorReadinessResponse
 * @typedef {import('../contracts/generated/operatorReadiness').components['schemas']['SpekoWebhookInboxResponse']} SpekoWebhookInboxResponse
 * @typedef {import('../contracts/generated/operatorReadiness').components['schemas']['CallJobDlqSummaryResponse']} CallJobDlqSummaryResponse
 * @typedef {{
 *   get: (ctx: null, url: string, options: { timeout: number, headers: Record<string, string> }) => Promise<{ data: unknown }>
 * }} OperatorReadinessTransport
 */

/**
 * @param {OperatorReadinessTransport} transport
 * @param {string} apiUrl
 * @param {Record<string, string>} headers
 * @returns {Promise<OperatorReadinessResponse>}
 */
async function getOperatorReadiness(transport, apiUrl, headers) {
  const response = await transport.get(null, `${apiUrl}/ready`, {
    timeout: 15000,
    headers,
  });
  return /** @type {OperatorReadinessResponse} */ (response.data);
}

/**
 * @param {OperatorReadinessTransport} transport
 * @param {string} apiUrl
 * @param {Record<string, string>} headers
 * @returns {Promise<SpekoWebhookInboxResponse>}
 */
async function listOperatorSpekoWebhookInbox(transport, apiUrl, headers) {
  const response = await transport.get(
    null,
    `${apiUrl}/admin/speko/webhook-inbox?status=dead_letter&limit=3`,
    { timeout: 8000, headers },
  );
  return /** @type {SpekoWebhookInboxResponse} */ (response.data);
}

/**
 * @param {OperatorReadinessTransport} transport
 * @param {string} apiUrl
 * @param {Record<string, string>} headers
 * @returns {Promise<CallJobDlqSummaryResponse>}
 */
async function listOperatorCallJobDlqSummaries(transport, apiUrl, headers) {
  const response = await transport.get(
    null,
    `${apiUrl}/admin/call-jobs/dlq/summary?status=open&limit=3&provider_details=true`,
    { timeout: 8000, headers },
  );
  return /** @type {CallJobDlqSummaryResponse} */ (response.data);
}

module.exports = {
  getOperatorReadiness,
  listOperatorSpekoWebhookInbox,
  listOperatorCallJobDlqSummaries,
};
