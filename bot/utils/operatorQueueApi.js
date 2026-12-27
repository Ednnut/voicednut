'use strict';

/** @typedef {import('../contracts/generated/botOperatorQueues').components['schemas']['CallbackTasksResponse']} CallbackTasksResponse */
/** @typedef {import('../contracts/generated/botOperatorQueues').components['schemas']['ReviewCasesResponse']} ReviewCasesResponse */
/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number }) => Promise<{ data: unknown }> }} OperatorQueueTransport */

/** @param {OperatorQueueTransport} transport @param {string} apiUrl @returns {Promise<CallbackTasksResponse>} */
async function listCallbackTasks(transport, apiUrl) {
  const response = await transport.get(null, `${apiUrl}/api/callback-tasks?limit=10`, { timeout: 15000 });
  return /** @type {CallbackTasksResponse} */ (response.data);
}

/** @param {OperatorQueueTransport} transport @param {string} apiUrl @returns {Promise<ReviewCasesResponse>} */
async function listReviewCases(transport, apiUrl) {
  const response = await transport.get(null, `${apiUrl}/api/review-cases?limit=10`, { timeout: 15000 });
  return /** @type {ReviewCasesResponse} */ (response.data);
}

module.exports = { listCallbackTasks, listReviewCases };
