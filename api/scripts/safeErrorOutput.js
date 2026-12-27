'use strict';

const SAFE_ERROR_CODES = new Set([
  'assertion_failed',
  'smoke_timeout',
  'live_vonage_auth_timeout',
]);

function safeErrorCode(error) {
  const code = error && typeof error === 'object' ? error.code : error;
  return typeof code === 'string' && SAFE_ERROR_CODES.has(code)
    ? code
    : 'provider_check_failed';
}

function formatSafeError(prefix, error) {
  return `${prefix}: ${safeErrorCode(error)}`;
}

module.exports = { safeErrorCode, formatSafeError };
