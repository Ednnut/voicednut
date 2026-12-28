'use strict';

/** @typedef {import('../contracts/generated/botHealth').components['schemas']['PublicHealthResponse']} PublicHealthResponse */
/** @typedef {{ get: (ctx: object | null, url: string, options: { timeout: number, headers: Record<string, string> }) => Promise<{ data: unknown }> }} HealthReadTransport */

/** @param {HealthReadTransport} transport @param {string} apiUrl @returns {Promise<PublicHealthResponse>} */
async function getPublicHealth(transport, apiUrl) {
  const response = await transport.get(null, `${apiUrl}/health`, {
    timeout: 8000,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
  });
  return /** @type {PublicHealthResponse} */ (response.data);
}

module.exports = { getPublicHealth };
