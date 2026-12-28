'use strict';

/**
 * @typedef {import('../contracts/generated/operatorProvider').components['schemas']['OperatorProviderStatusResponse']} OperatorProviderStatusResponse
 * @typedef {import('../contracts/generated/operatorProvider').operations['getOperatorProviderStatus']['parameters']['query']} OperatorProviderQuery
 * @typedef {{
 *   get: (ctx: null, url: string, options: {
 *     timeout: number,
 *     headers: Record<string, string>,
 *     params?: OperatorProviderQuery
 *   }) => Promise<{ data: unknown }>
 * }} OperatorProviderTransport
 */

/**
 * @param {OperatorProviderTransport} transport
 * @param {string} apiUrl
 * @param {Record<string, string>} headers
 * @param {OperatorProviderQuery} [options]
 * @returns {Promise<OperatorProviderStatusResponse>}
 */
async function getOperatorProviderStatus(transport, apiUrl, headers, options = {}) {
  const response = await transport.get(null, `${apiUrl}/admin/provider`, {
    timeout: 10000,
    headers,
    ...(options.channel ? { params: { channel: options.channel } } : {}),
  });
  return /** @type {OperatorProviderStatusResponse} */ (response.data);
}

module.exports = { getOperatorProviderStatus };
