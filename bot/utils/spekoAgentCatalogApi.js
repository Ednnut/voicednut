'use strict';

/** @typedef {import('../contracts/generated/botSpekoAgentCatalog').components['schemas']['SpekoAgentCatalogResponse']} SpekoAgentCatalogResponse */
/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number, headers: Record<string, string> }) => Promise<{ data: unknown }> }} SpekoAgentCatalogTransport */

/** @param {SpekoAgentCatalogTransport} transport @param {string} apiUrl @param {Record<string, string>} headers @returns {Promise<SpekoAgentCatalogResponse>} */
async function getSpekoAgentCatalog(transport, apiUrl, headers) {
  const response = await transport.get(null, `${apiUrl}/admin/speko/agents`, {
    timeout: 10000,
    headers,
  });
  return /** @type {SpekoAgentCatalogResponse} */ (response.data);
}

module.exports = { getSpekoAgentCatalog };
