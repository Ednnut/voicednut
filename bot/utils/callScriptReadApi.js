'use strict';

/** @typedef {import('../contracts/generated/botCallScripts').components['schemas']['CallScriptListResponse']} CallScriptListResponse */
/** @typedef {import('../contracts/generated/botCallScripts').components['schemas']['CallScriptDetailResponse']} CallScriptDetailResponse */
/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number, headers?: Record<string, string> }) => Promise<{ data: unknown }> }} CallScriptReadTransport */

/** @param {CallScriptReadTransport} transport @param {string} apiUrl @param {Record<string, string>} [headers] @returns {Promise<CallScriptListResponse>} */
async function listCallScriptsForBot(transport, apiUrl, headers) {
  const response = await transport.get(null, `${apiUrl}/api/call-scripts`, { timeout: 12000, ...(headers ? { headers } : {}) });
  return /** @type {CallScriptListResponse} */ (response.data);
}

/** @param {CallScriptReadTransport} transport @param {string} apiUrl @param {number} id @param {Record<string, string>} [headers] @returns {Promise<CallScriptDetailResponse>} */
async function getCallScriptForBot(transport, apiUrl, id, headers) {
  const response = await transport.get(null, `${apiUrl}/api/call-scripts/${encodeURIComponent(String(id))}`, { timeout: 12000, ...(headers ? { headers } : {}) });
  return /** @type {CallScriptDetailResponse} */ (response.data);
}

module.exports = { getCallScriptForBot, listCallScriptsForBot };
