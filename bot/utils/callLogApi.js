'use strict';

/**
 * @typedef {import('../contracts/generated/botCalllog').components['schemas']['CallLogRecord']} CallLogRecord
 * @typedef {import('../contracts/generated/botCalllog').components['schemas']['CallListResponse']} CallListResponse
 * @typedef {import('../contracts/generated/botCalllog').components['schemas']['CallSearchResponse']} CallSearchResponse
 * @typedef {import('../contracts/generated/botCalllog').components['schemas']['CallDetailResponse']} CallDetailResponse
 * @typedef {{
 *   get: (ctx: null, url: string, options: {
 *     timeout: number,
 *     signal?: AbortSignal,
 *     params?: Record<string, string | number>
 *   }) => Promise<{ data: unknown }>
 * }} CallLogTransport
 */

/**
 * @param {CallLogTransport} transport
 * @param {string} apiUrl
 * @param {{ limit: number, params: Record<string, string | number>, signal?: AbortSignal }} options
 * @returns {Promise<{ calls: CallLogRecord[], filtered: boolean }>}
 */
async function listCallLogCalls(transport, apiUrl, options) {
  const candidates = [
    { path: '/api/calls/list', filtered: Object.keys(options.params).some((key) => key !== 'limit') },
    { path: '/api/calls', filtered: false },
  ];
  let lastError;
  for (const candidate of candidates) {
    try {
      const response = await transport.get(null, `${apiUrl}${candidate.path}`, {
        timeout: 12000,
        ...(options.signal ? { signal: options.signal } : {}),
        params: options.params,
      });
      const data = /** @type {CallListResponse | CallLogRecord[]} */ (response.data);
      const returnedCalls = Array.isArray(data) ? data : data?.calls || data || [];
      return {
        calls: /** @type {CallLogRecord[]} */ (returnedCalls),
        filtered: candidate.filtered,
      };
    } catch (error) {
      lastError = error;
      if (/** @type {{ response?: { status?: number } }} */ (error)?.response?.status !== 404) throw error;
    }
  }
  throw lastError || new Error('Failed to fetch calls');
}

/**
 * @param {CallLogTransport} transport
 * @param {string} apiUrl
 * @returns {Promise<CallListResponse>}
 */
async function getRecentCalls(transport, apiUrl) {
  const response = await transport.get(null, `${apiUrl}/api/calls?limit=20`, {
    timeout: 15000,
  });
  return /** @type {CallListResponse} */ (response.data);
}

/**
 * @param {CallLogTransport} transport
 * @param {string} apiUrl
 * @param {string} query
 * @param {{ limit: number, signal?: AbortSignal }} options
 * @returns {Promise<CallSearchResponse>}
 */
async function searchCallLog(transport, apiUrl, query, options) {
  const response = await transport.get(null, `${apiUrl}/api/calls/search`, {
    timeout: 12000,
    ...(options.signal ? { signal: options.signal } : {}),
    params: { q: query, limit: options.limit },
  });
  return /** @type {CallSearchResponse} */ (response.data);
}

/**
 * @param {CallLogTransport} transport
 * @param {string} apiUrl
 * @param {string} callSid
 * @param {{ signal?: AbortSignal }} options
 * @returns {Promise<CallDetailResponse>}
 */
async function getCallLogDetails(transport, apiUrl, callSid, options = {}) {
  const response = await transport.get(null, `${apiUrl}/api/calls/${encodeURIComponent(callSid)}`, {
    timeout: 12000,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return /** @type {CallDetailResponse} */ (response.data);
}

module.exports = { getCallLogDetails, getRecentCalls, listCallLogCalls, searchCallLog };
