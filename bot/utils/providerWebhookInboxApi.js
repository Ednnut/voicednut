'use strict';

/** @typedef {import('../contracts/generated/providerWebhookInbox').components['schemas']['ProviderWebhookInboxRow']} ProviderWebhookInboxRow */
/** @typedef {import('../contracts/generated/providerWebhookInbox').components['schemas']['ProviderWebhookInboxResponse']} ProviderWebhookInboxResponse */
/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number, headers: object, params: object }) => Promise<{ data: unknown }> }} ProviderWebhookInboxTransport */

/** @param {ProviderWebhookInboxTransport} httpClient @param {string} apiUrl @param {object} [headers] @param {object} [params] */
async function listProviderWebhookInbox(httpClient, apiUrl, headers = {}, params = {}) {
  const response = await httpClient.get(null, `${String(apiUrl || '').replace(/\/+$/, '')}/admin/provider-webhook-inbox`, {
    timeout: 15000,
    headers,
    params,
  });
  const data = /** @type {ProviderWebhookInboxResponse} */ (response?.data || {});
  return {
    rows: Array.isArray(data.rows) ? data.rows : [],
  };
}

module.exports = { listProviderWebhookInbox };
