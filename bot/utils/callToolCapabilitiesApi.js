'use strict';

/** @typedef {import('../contracts/generated/botCallTools').components['schemas']['CallToolCapabilitiesResponse']} CallToolCapabilitiesResponse */
/** @typedef {{ provider: string, agent_id?: string }} CallToolCapabilitiesQuery */
/** @typedef {{ get: (ctx: object, url: string, options: { timeout: number, params: CallToolCapabilitiesQuery, headers?: Record<string, string> }) => Promise<{ data: unknown }> }} CallToolCapabilitiesTransport */

/** @param {CallToolCapabilitiesTransport} transport @param {object} ctx @param {string} apiUrl @param {CallToolCapabilitiesQuery} query @param {Record<string, string>} [headers] @returns {Promise<CallToolCapabilitiesResponse>} */
async function getCallToolCapabilities(transport, ctx, apiUrl, query, headers) {
  const response = await transport.get(ctx, `${apiUrl}/admin/call-tools`, {
    timeout: 10000,
    params: query,
    ...(headers ? { headers } : {}),
  });
  return /** @type {CallToolCapabilitiesResponse} */ (response.data);
}

module.exports = { getCallToolCapabilities };
