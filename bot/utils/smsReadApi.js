'use strict';

/** @typedef {import('../contracts/generated/botSms').components['schemas']['SmsStatusResponse']} SmsStatusResponse */
/** @typedef {import('../contracts/generated/botSms').components['schemas']['RecentSmsResponse']} RecentSmsResponse */
/** @typedef {import('../contracts/generated/botSms').components['schemas']['SmsConversationResponse']} SmsConversationResponse */
/** @typedef {import('../contracts/generated/botSms').components['schemas']['ActiveSmsConversationResponse']} ActiveSmsConversationResponse */
/** @typedef {import('../contracts/generated/botSms').components['schemas']['BulkSmsStatusResponse']} BulkSmsStatusResponse */
/** @typedef {import('../contracts/generated/botSms').components['schemas']['SmsStatsResponse']} SmsStatsResponse */
/** @typedef {import('../contracts/generated/botSms').components['schemas']['SmsDatabaseStatsResponse']} SmsDatabaseStatsResponse */
/** @typedef {{ get: (ctx: null, url: string, options: { timeout: number, params?: Record<string, number> }) => Promise<{ data: unknown }> }} SmsReadTransport */

/** @param {SmsReadTransport} transport @param {string} apiUrl @param {string} messageSid @returns {Promise<SmsStatusResponse>} */
async function getSmsStatus(transport, apiUrl, messageSid) {
  const response = await transport.get(null, `${apiUrl}/api/sms/status/${encodeURIComponent(messageSid)}`, { timeout: 10000 });
  return /** @type {SmsStatusResponse} */ (response.data);
}

/** @param {SmsReadTransport} transport @param {string} apiUrl @param {number} limit @returns {Promise<RecentSmsResponse>} */
async function listRecentSmsMessages(transport, apiUrl, limit) {
  const response = await transport.get(null, `${apiUrl}/api/sms/messages/recent`, { params: { limit }, timeout: 10000 });
  return /** @type {RecentSmsResponse} */ (response.data);
}

/** @param {SmsReadTransport} transport @param {string} apiUrl @param {string} phone @returns {Promise<SmsConversationResponse>} */
async function getStoredSmsConversation(transport, apiUrl, phone) {
  const response = await transport.get(null, `${apiUrl}/api/sms/messages/conversation/${encodeURIComponent(phone)}`, { timeout: 15000 });
  return /** @type {SmsConversationResponse} */ (response.data);
}

/** @param {SmsReadTransport} transport @param {string} apiUrl @param {string} phone @returns {Promise<ActiveSmsConversationResponse>} */
async function getActiveSmsConversation(transport, apiUrl, phone) {
  const response = await transport.get(null, `${apiUrl}/api/sms/conversation/${encodeURIComponent(phone)}`, { timeout: 15000 });
  return /** @type {ActiveSmsConversationResponse} */ (response.data);
}

/** @param {SmsReadTransport} transport @param {string} apiUrl @param {{ limit: number, hours: number }} params @returns {Promise<BulkSmsStatusResponse>} */
async function getBulkSmsStatus(transport, apiUrl, params) {
  const response = await transport.get(null, `${apiUrl}/api/sms/bulk/status`, { params, timeout: 15000 });
  return /** @type {BulkSmsStatusResponse} */ (response.data);
}

/** @param {SmsReadTransport} transport @param {string} apiUrl @returns {Promise<SmsStatsResponse>} */
async function getSmsServiceStats(transport, apiUrl) {
  const response = await transport.get(null, `${apiUrl}/api/sms/stats`, { timeout: 10000 });
  return /** @type {SmsStatsResponse} */ (response.data);
}

/** @param {SmsReadTransport} transport @param {string} apiUrl @param {number} [timeout] @returns {Promise<SmsDatabaseStatsResponse>} */
async function getSmsDatabaseStats(transport, apiUrl, timeout = 10000) {
  const response = await transport.get(null, `${apiUrl}/api/sms/database-stats`, { timeout });
  return /** @type {SmsDatabaseStatsResponse} */ (response.data);
}

module.exports = { getSmsStatus, listRecentSmsMessages, getStoredSmsConversation, getActiveSmsConversation, getBulkSmsStatus, getSmsServiceStats, getSmsDatabaseStats };
