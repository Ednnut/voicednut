'use strict';

/** @typedef {import('../contracts/generated/spekoToolReadiness').components['schemas']['ToolReadinessResponse']} SpekoToolReadinessResponse */
/** @typedef {import('../contracts/generated/spekoInboundReadiness').components['schemas']['InboundReadinessResponse']} SpekoInboundReadinessResponse */
/** @typedef {{ get: (ctx: unknown, url: string, options: { timeout: number, headers: Record<string, string> }) => Promise<{ data: unknown }> }} SpekoToolReadinessTransport */

/**
 * @param {SpekoToolReadinessTransport} transport
 * @param {string} apiUrl
 * @param {Record<string, string>} headers
 * @returns {Promise<SpekoToolReadinessResponse>}
 */
async function getSpekoToolReadiness(transport, apiUrl, headers) {
  const response = await transport.get(null, `${apiUrl}/admin/speko/tool-readiness`, {
    timeout: 15000,
    headers,
  });
  return /** @type {SpekoToolReadinessResponse} */ (response.data);
}

/**
 * @param {SpekoToolReadinessTransport} transport
 * @param {string} apiUrl
 * @param {Record<string, string>} headers
 * @returns {Promise<SpekoInboundReadinessResponse>}
 */
async function getSpekoInboundReadiness(transport, apiUrl, headers) {
  const response = await transport.get(null, `${apiUrl}/admin/speko/inbound-readiness`, {
    timeout: 15000,
    headers,
  });
  return /** @type {SpekoInboundReadinessResponse} */ (response.data);
}

module.exports = { getSpekoToolReadiness, getSpekoInboundReadiness };
