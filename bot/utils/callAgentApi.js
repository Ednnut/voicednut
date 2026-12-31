'use strict';

/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number, headers: Record<string, string> }) => Promise<{ data: unknown }> }} CallAgentTransport */

/** @param {CallAgentTransport} transport @param {string} apiUrl @param {string} provider @param {Record<string, string>} headers */
async function listCallAgents(transport, apiUrl, provider, headers, options = {}) {
  const params = new URLSearchParams({ provider: String(provider), limit: String(options.limit || 100) });
  if (options.cursor) params.set('cursor', String(options.cursor));
  const response = await transport.get(null, `${apiUrl}/api/v1/agents?${params.toString()}`, {
    timeout: 10000,
    headers,
  });
  return response.data;
}

/** @param {CallAgentTransport} transport @param {string} apiUrl @param {string} provider @param {string} agentId @param {Record<string, string>} headers */
async function getCallAgent(transport, apiUrl, provider, agentId, headers) {
  const response = await transport.get(
    null,
    `${apiUrl}/api/v1/agents/${encodeURIComponent(agentId)}?provider=${encodeURIComponent(provider)}`,
    { timeout: 10000, headers },
  );
  return response.data;
}

module.exports = { listCallAgents, getCallAgent };
