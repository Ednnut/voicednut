'use strict';

/**
 * @typedef {import('../contracts/generated/spekoReleaseApproval').components['schemas']['ReleaseApprovalRequest']} ReleaseApprovalRequest
 * @typedef {import('../contracts/generated/spekoReleaseApproval').components['schemas']['ReleaseApprovalResponse']} ReleaseApprovalResponse
 * @typedef {import('../contracts/generated/spekoReleaseApproval').components['schemas']['ReleaseApprovalReplayResponse']} ReleaseApprovalReplayResponse
 */

/** @param {Record<string, string> | null | undefined} tokensByTelegramUserId @param {number | string | null | undefined} telegramUserId */
function getNamedApprovalToken(tokensByTelegramUserId, telegramUserId) {
  const normalizedUserId = String(telegramUserId || '');
  const token = tokensByTelegramUserId?.[normalizedUserId];
  return /^\d{1,20}$/.test(normalizedUserId) && typeof token === 'string' && token.length >= 32
    ? token
    : null;
}

/** @param {Record<string, string> | null | undefined} tokensByTelegramUserId @param {number | string | null | undefined} telegramUserId @param {string | null | undefined} sharedToken */
function getAdminTokenForTelegramUser(tokensByTelegramUserId, telegramUserId, sharedToken) {
  return getNamedApprovalToken(tokensByTelegramUserId, telegramUserId) || sharedToken || null;
}

/**
 * @param {{ agentId: string, releaseId: string, payload: ReleaseApprovalRequest, telegramUserId: number | string, requestId?: string, tokensByTelegramUserId: Record<string, string> }} input
 * @returns {{ method: 'post', url: string, data: ReleaseApprovalRequest, headers: Record<string, string>, includeRequestId: true, retry: { retries: 0 } }}
 */
function buildReleaseApprovalRequest({
  agentId,
  releaseId,
  payload,
  telegramUserId,
  requestId,
  tokensByTelegramUserId,
}) {
  const token = getNamedApprovalToken(tokensByTelegramUserId, telegramUserId);
  if (!token) {
    const error = /** @type {Error & { code?: string }} */ (new Error('A named administrator token is not configured for this Telegram account.'));
    error.code = 'named_admin_approval_token_unavailable';
    throw error;
  }
  return {
    method: 'post',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/releases/${encodeURIComponent(releaseId)}/approval`,
    data: payload,
    headers: {
      'x-admin-token': token,
      ...(typeof requestId === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(requestId)
        ? { 'x-request-id': requestId }
        : {}),
    },
    includeRequestId: true,
    retry: { retries: 0 },
  };
}

/**
 * @param {{ agentId: string, releaseId: string, limit?: number, offset?: number }} input
 * @returns {{ method: 'get', url: string, params: { limit: number, offset: number }, retry: { retries: 0 } }}
 */
function buildReleaseOperationsRequest({ agentId, releaseId, limit = 100, offset = 0 }) {
  return {
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/releases/${encodeURIComponent(releaseId)}/operations`,
    params: { limit, offset },
    retry: { retries: 0 },
  };
}

module.exports = { getNamedApprovalToken, getAdminTokenForTelegramUser, buildReleaseApprovalRequest, buildReleaseOperationsRequest };
