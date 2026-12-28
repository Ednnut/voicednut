'use strict';

/** @typedef {import('../contracts/generated/botSpekoSupportReference').components['schemas']['SpekoSupportReferenceResponse']} SpekoSupportReferenceResponse */
/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number, headers: Record<string, string> }) => Promise<{ data: unknown }> }} SpekoSupportReferenceTransport */

/** @param {SpekoSupportReferenceTransport} transport @param {string} apiUrl @param {string} reference @param {Record<string, string>} headers @returns {Promise<SpekoSupportReferenceResponse>} */
async function getSpekoSupportReference(transport, apiUrl, reference, headers) {
  const response = await transport.get(
    null,
    `${apiUrl}/admin/speko/support-references/${encodeURIComponent(reference)}`,
    { timeout: 10000, headers },
  );
  return /** @type {SpekoSupportReferenceResponse} */ (response.data);
}

module.exports = { getSpekoSupportReference };
