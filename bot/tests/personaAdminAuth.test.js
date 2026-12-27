'use strict';

const assert = require('node:assert/strict');
const { buildPersonaAdminHeaders } = require('../utils/personaAdminAuth');

async function main() {
  const named = 'persona-named-admin-token-with-more-than-32-characters';
  const shared = 'persona-shared-admin-token';
  const config = { admin: { apiToken: shared, namedApiTokensByTelegramUserId: { '12345': named } } };
  assert.deepEqual(buildPersonaAdminHeaders(config, 12345), { 'x-admin-token': named });
  assert.deepEqual(buildPersonaAdminHeaders(config, 99999), { 'x-admin-token': shared });
  process.stdout.write('✓ persona writes select the authenticated Telegram actor token with shared-token compatibility fallback\n');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
