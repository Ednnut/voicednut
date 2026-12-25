'use strict';

function getNamedApprovalToken(tokensByTelegramUserId, telegramUserId) {
  const normalizedUserId = String(telegramUserId || '');
  const token = tokensByTelegramUserId?.[normalizedUserId];
  return /^\d{1,20}$/.test(normalizedUserId) && typeof token === 'string' && token.length >= 32
    ? token
    : null;
}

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
    const error = new Error('A named administrator token is not configured for this Telegram account.');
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

module.exports = { getNamedApprovalToken, buildReleaseApprovalRequest };
