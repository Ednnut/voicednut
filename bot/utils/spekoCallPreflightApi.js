'use strict';

/** @typedef {import('../contracts/generated/botSpekoCallPreflight').components['schemas']['SpekoCallPreflightResponse']} SpekoCallPreflightResponse */
/** @typedef {{ agent_id: string, agent_version?: string, voice_id: string, number: string, catalog: '1' }} SpekoCallPreflightQuery */
/** @typedef {{ get: (ctx: object, url: string, options: { timeout: number }) => Promise<{ data: unknown }> }} SpekoCallPreflightTransport */

/** @param {SpekoCallPreflightTransport} transport @param {object} ctx @param {string} apiUrl @param {SpekoCallPreflightQuery} query @returns {Promise<{ data: SpekoCallPreflightResponse }>} */
async function getSpekoCallPreflight(transport, ctx, apiUrl, query) {
  const search = new URLSearchParams(query);
  const response = await transport.get(ctx, `${apiUrl}/admin/speko/call-preflight?${search.toString()}`, {
    timeout: 15000,
  });
  return /** @type {{ data: SpekoCallPreflightResponse }} */ (response);
}

module.exports = { getSpekoCallPreflight };
