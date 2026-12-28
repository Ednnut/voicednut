'use strict';

/** @typedef {import('../contracts/generated/botProviderPreflight').components['schemas']['ProviderPreflightResponse']} ProviderPreflightResponse */
/** @typedef {{ channel?: string, provider?: string, network?: string | number, reachability?: string | number, timeout_ms?: string | number }} ProviderPreflightQuery */
/** @typedef {{ get: (ctx: object | null, url: string, options: { timeout: number, retry?: { retries: 0 }, headers?: Record<string, string>, params?: ProviderPreflightQuery }) => Promise<{ data: unknown }> }} ProviderPreflightTransport */

/** @param {ProviderPreflightTransport} transport @param {object | null} ctx @param {string} apiUrl @param {ProviderPreflightQuery} query @param {{ timeout: number, retry?: { retries: 0 }, headers?: Record<string, string> }} options @returns {Promise<{ data: ProviderPreflightResponse }>} */
async function getProviderPreflight(transport, ctx, apiUrl, query, options) {
  const response = await transport.get(ctx, `${apiUrl}/admin/provider/preflight`, {
    ...options,
    params: query,
  });
  return /** @type {{ data: ProviderPreflightResponse }} */ (response);
}

module.exports = { getProviderPreflight };
