'use strict';

/** @typedef {import('../contracts/generated/botCallScripts').components['schemas']['CallScriptListResponse']} CallScriptListResponse */
/** @typedef {import('../contracts/generated/botCallScripts').components['schemas']['CallScriptDetailResponse']} CallScriptDetailResponse */
/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number }) => Promise<{ data: unknown }> }} CallScriptReadTransport */

/** @param {CallScriptReadTransport} transport @param {string} apiUrl @returns {Promise<CallScriptListResponse>} */
async function listCallScriptsForBot(transport, apiUrl) {
  const response = await transport.get(null, `${apiUrl}/api/call-scripts`, { timeout: 12000 });
  return /** @type {CallScriptListResponse} */ (response.data);
}

/** @param {CallScriptReadTransport} transport @param {string} apiUrl @param {number} id @returns {Promise<CallScriptDetailResponse>} */
async function getCallScriptForBot(transport, apiUrl, id) {
  const response = await transport.get(null, `${apiUrl}/api/call-scripts/${encodeURIComponent(String(id))}`, { timeout: 12000 });
  return /** @type {CallScriptDetailResponse} */ (response.data);
}

module.exports = { getCallScriptForBot, listCallScriptsForBot };
