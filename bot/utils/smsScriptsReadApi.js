'use strict';

/** @typedef {import('../contracts/generated/botSmsScripts').components['schemas']['SmsScriptListResponse']} SmsScriptListResponse */
/** @typedef {import('../contracts/generated/botSmsScripts').components['schemas']['SmsScriptDetailResponse']} SmsScriptDetailResponse */
/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number, params: Record<string, boolean> }) => Promise<{ data: unknown }> }} SmsScriptsReadTransport */

/** @param {SmsScriptsReadTransport} transport @param {string} apiUrl @returns {Promise<SmsScriptListResponse>} */
async function listSmsScripts(transport, apiUrl) {
  const response = await transport.get(null, `${apiUrl}/api/sms/scripts`, {
    timeout: 20000,
    params: { include_builtins: true, detailed: true },
  });
  return /** @type {SmsScriptListResponse} */ (response.data);
}

/** @param {SmsScriptsReadTransport} transport @param {string} apiUrl @param {string} scriptName @returns {Promise<SmsScriptDetailResponse>} */
async function getSmsScript(transport, apiUrl, scriptName) {
  const response = await transport.get(null, `${apiUrl}/api/sms/scripts/${encodeURIComponent(scriptName)}`, {
    timeout: 20000,
    params: { detailed: true },
  });
  return /** @type {SmsScriptDetailResponse} */ (response.data);
}

module.exports = { getSmsScript, listSmsScripts };
