'use strict';

const { getAdminTokenForTelegramUser } = require('./releaseApprovalApi');

/** @param {{ admin?: { namedApiTokensByTelegramUserId?: Record<string, string>, apiToken?: string } }} config @param {string | number | undefined} telegramUserId */
function buildPersonaAdminHeaders(config, telegramUserId) {
  return {
    'x-admin-token': getAdminTokenForTelegramUser(
      config?.admin?.namedApiTokensByTelegramUserId,
      telegramUserId,
      config?.admin?.apiToken,
    ),
  };
}

module.exports = { buildPersonaAdminHeaders };
