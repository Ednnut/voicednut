'use strict';

/**
 * @typedef {import('../contracts/generated/operatorProvider').components['schemas']['OperatorProviderStatusResponse']} OperatorProviderStatusResponse
 * @typedef {{
 *   get: (ctx: null, url: string, options: {
 *     timeout: number,
 *     headers: Record<string, string>
 *   }) => Promise<{ data: unknown }>
 * }} OperatorProviderTransport
 */

/**
 * @param {OperatorProviderTransport} transport
 * @param {string} apiUrl
 * @param {Record<string, string>} headers
 * @returns {Promise<OperatorProviderStatusResponse>}
 */
async function getOperatorProviderStatus(transport, apiUrl, headers) {
  const response = await transport.get(null, `${apiUrl}/admin/provider`, {
    timeout: 10000,
    headers,
  });
  return /** @type {OperatorProviderStatusResponse} */ (response.data);
}

module.exports = { getOperatorProviderStatus };
