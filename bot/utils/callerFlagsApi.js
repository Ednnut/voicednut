'use strict';

/** @typedef {import('../contracts/generated/botCallerFlags').components['schemas']['CallerFlagsResponse']} CallerFlagsResponse */
/** @typedef {import('../contracts/generated/botCallerFlags').components['schemas']['CallerFlagResponse']} CallerFlagResponse */
/** @typedef {import('../contracts/generated/botCallerFlags').components['schemas']['UpsertCallerFlagRequest']} UpsertCallerFlagRequest */
/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number, params: Record<string, string | number>, headers: Record<string, string> }) => Promise<{ data: unknown }>, post: (ctx: null, url: string, body: UpsertCallerFlagRequest, options: { timeout: number, headers: Record<string, string> }) => Promise<{ data: unknown }> }} CallerFlagsTransport */

/** @param {CallerFlagsTransport} transport @param {string} apiUrl @param {Record<string, string | number>} params @param {Record<string, string>} headers @returns {Promise<CallerFlagsResponse>} */
async function listCallerFlags(transport, apiUrl, params, headers) {
  const response = await transport.get(null, `${apiUrl}/api/caller-flags`, {
    params,
    timeout: 15000,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
  return /** @type {CallerFlagsResponse} */ (response.data);
}

/** @param {CallerFlagsTransport} transport @param {string} apiUrl @param {UpsertCallerFlagRequest} body @param {Record<string, string>} headers @returns {Promise<CallerFlagResponse>} */
async function upsertCallerFlag(transport, apiUrl, body, headers) {
  const response = await transport.post(null, `${apiUrl}/api/caller-flags`, body, {
    timeout: 15000,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
  return /** @type {CallerFlagResponse} */ (response.data);
}

module.exports = { listCallerFlags, upsertCallerFlag };
