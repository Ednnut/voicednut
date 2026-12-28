'use strict';

/** @typedef {import('../contracts/generated/botEmailBulk').components['schemas']['BulkEmailHistoryResponse']} BulkEmailHistoryResponse */
/** @typedef {import('../contracts/generated/botEmailBulk').components['schemas']['BulkEmailStatsResponse']} BulkEmailStatsResponse */
/** @typedef {import('../contracts/generated/botEmailBulk').components['schemas']['BulkEmailJobResponse']} BulkEmailJobResponse */
/** @typedef {{ get: (ctx: object, url: string, options: { timeout: number, params?: Record<string, number>, signal?: AbortSignal }) => Promise<{ data: unknown }> }} EmailBulkReadTransport */

/** @param {EmailBulkReadTransport} transport @param {string} apiUrl @param {object} ctx @param {{ limit: number, offset: number }} params @returns {Promise<BulkEmailHistoryResponse>} */
async function getBulkEmailHistory(transport, apiUrl, ctx, params) {
  const response = await transport.get(ctx, `${apiUrl}/email/bulk/history`, {
    params,
    timeout: 15000,
  });
  return /** @type {BulkEmailHistoryResponse} */ (response.data);
}

/** @param {EmailBulkReadTransport} transport @param {string} apiUrl @param {object} ctx @param {{ hours: number }} params @returns {Promise<BulkEmailStatsResponse>} */
async function getBulkEmailStats(transport, apiUrl, ctx, params) {
  const response = await transport.get(ctx, `${apiUrl}/email/bulk/stats`, {
    params,
    timeout: 15000,
  });
  return /** @type {BulkEmailStatsResponse} */ (response.data);
}

/** @param {EmailBulkReadTransport} transport @param {string} apiUrl @param {object} ctx @param {string} jobId @param {{ signal?: AbortSignal }} [options] @returns {Promise<BulkEmailJobResponse>} */
async function getBulkEmailJob(transport, apiUrl, ctx, jobId, options = {}) {
  const response = await transport.get(ctx, `${apiUrl}/email/bulk/${encodeURIComponent(jobId)}`, {
    timeout: 20000,
    ...options,
  });
  return /** @type {BulkEmailJobResponse} */ (response.data);
}

module.exports = { getBulkEmailHistory, getBulkEmailStats, getBulkEmailJob };
