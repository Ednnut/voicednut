'use strict';

/*
 * Configuration for the Telegram bot
 */

require('dotenv').config();
const DEFAULT_BOT_EPHEMERAL_TTL_MS = 8000;
const required = ['ADMIN_TELEGRAM_ID', 'ADMIN_TELEGRAM_USERNAME', 'API_URL', 'BOT_TOKEN'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length > 0) {
  console.error('❌ Bot environment is missing required variables:');
  missing.forEach((key) => console.error(`   - ${key}`));
  console.error('Edit bot/.env and supply the values. You can scaffold the file with `npm run setup --prefix bot` from the repo root.');
  process.exit(1);
}

const apiSecret = process.env.API_SECRET;
const adminApiToken = apiSecret || process.env.ADMIN_API_TOKEN;
const apiHmacSecret = apiSecret || process.env.API_HMAC_SECRET;
const { parseNamedAdminTokens } = require('../api/security/namedAdminTokens');
if (!adminApiToken || !apiHmacSecret) {
  console.error('❌ Bot environment is missing API credentials. Set API_SECRET (preferred) or both ADMIN_API_TOKEN + API_HMAC_SECRET.');
  process.exit(1);
}

const apiUrl = String(process.env.API_URL).replace(/\/+$/, '');
for (const deprecatedUrl of [process.env.SCRIPTS_API_URL, process.env.TEMPLATES_API_URL].filter(Boolean)) {
  try {
    if (new URL(deprecatedUrl).origin !== new URL(apiUrl).origin) {
      console.warn('SCRIPTS_API_URL/TEMPLATES_API_URL are deprecated; Bot requests use canonical API_URL');
      break;
    }
  } catch (_) {
    console.warn('SCRIPTS_API_URL/TEMPLATES_API_URL are deprecated; Bot requests use canonical API_URL');
    break;
  }
}
function parseTelegramNamedAdminTokens(rawValue) {
  const result = parseNamedAdminTokens(rawValue, {
    actorPattern: /^\d{1,20}$/,
    sharedToken: adminApiToken,
  });
  if (result.rejected) {
    console.warn(`TELEGRAM_ADMIN_API_USER_TOKENS rejected ${result.rejected} invalid, duplicate, or shared-token entr${result.rejected === 1 ? 'y' : 'ies'}`);
  }
  return result.tokens;
}
const namedAdminTokensByTelegramUserId = parseTelegramNamedAdminTokens(
  process.env.TELEGRAM_ADMIN_API_USER_TOKENS,
);
function resolveMiniAppUrl() {
  const explicit = String(process.env.MINI_APP_URL || '').trim();
  if (explicit) return explicit;
  try {
    return new URL('/miniapp', process.env.API_URL).toString();
  } catch {
    return '';
  }
}
const miniAppUrl = resolveMiniAppUrl();

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

try {
  // eslint-disable-next-line no-new
  new URL(apiUrl);
} catch (error) {
  console.error(`❌ Invalid API_URL: ${apiUrl || 'undefined'} (${error.message})`);
  process.exit(1);
}

// Check for required environment variables

module.exports = {
  admin: {
    userId: process.env.ADMIN_TELEGRAM_ID,
    username: process.env.ADMIN_TELEGRAM_USERNAME,
    apiToken: adminApiToken,
    namedApiTokensByTelegramUserId: namedAdminTokensByTelegramUserId,
  },
  apiUrl,
  botToken: process.env.BOT_TOKEN,
  miniApp: {
    url: miniAppUrl
  },
  defaultVoiceModel: process.env.DEFAULT_VOICE_MODEL || 'aura-asteria-en',
  defaultBusinessId: process.env.DEFAULT_BUSINESS_ID || 'general',
  defaultPurpose: process.env.DEFAULT_CALL_PURPOSE || 'general',
  ui: {
    ephemeralTtlMs: parsePositiveInt(process.env.BOT_EPHEMERAL_TTL_MS, DEFAULT_BOT_EPHEMERAL_TTL_MS),
  },
  apiAuth: {
    hmacSecret: apiHmacSecret,
  },
};
