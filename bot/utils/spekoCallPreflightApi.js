'use strict';

/** @typedef {import('../contracts/generated/botSpekoCallPreflight').components['schemas']['SpekoCallPreflightResponse']} SpekoCallPreflightResponse */
/** @typedef {{ agent_id: string, agent_version?: string, voice_id: string, number: string, catalog: '1' }} SpekoCallPreflightQuery */
/** @typedef {{ get: (ctx: object, url: string, options: { timeout: number, headers?: Record<string, string> }) => Promise<{ data: unknown }> }} SpekoCallPreflightTransport */

/** @param {SpekoCallPreflightTransport} transport @param {object} ctx @param {string} apiUrl @param {SpekoCallPreflightQuery} query @param {Record<string, string>} [headers] @returns {Promise<{ data: SpekoCallPreflightResponse }>} */
async function getSpekoCallPreflight(transport, ctx, apiUrl, query, headers) {
  const search = new URLSearchParams(query);
  const response = await transport.get(ctx, `${apiUrl}/admin/speko/call-preflight?${search.toString()}`, {
    timeout: 15000,
    ...(headers ? { headers } : {}),
  });
  return /** @type {{ data: SpekoCallPreflightResponse }} */ (response);
}

module.exports = { getSpekoCallPreflight };
