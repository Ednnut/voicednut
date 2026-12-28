'use strict';

const assert = require('node:assert/strict');
const { getSmsStatus, listRecentSmsMessages, getStoredSmsConversation, getActiveSmsConversation, getBulkSmsStatus, getSmsServiceStats, getSmsDatabaseStats } = require('../utils/smsReadApi');

async function main() {
  const calls = [];
  const transport = {
    async get(ctx, url, options) {
      calls.push({ ctx, url, options });
      return { data: { success: true } };
    },
  };
  const base = 'https://api.example.test';

  await getSmsStatus(transport, base, 'SM/one');
  await listRecentSmsMessages(transport, base, 12);
  await getStoredSmsConversation(transport, base, '+15550000000');
  await getActiveSmsConversation(transport, base, '+15550000000');
  await getBulkSmsStatus(transport, base, { limit: 20, hours: 72 });
  await getSmsServiceStats(transport, base);
  await getSmsDatabaseStats(transport, base);
  await getSmsDatabaseStats(transport, base, 5000);

  assert.deepEqual(calls, [
    { ctx: null, url: `${base}/api/sms/status/SM%2Fone`, options: { timeout: 10000 } },
    { ctx: null, url: `${base}/api/sms/messages/recent`, options: { params: { limit: 12 }, timeout: 10000 } },
    { ctx: null, url: `${base}/api/sms/messages/conversation/%2B15550000000`, options: { timeout: 15000 } },
    { ctx: null, url: `${base}/api/sms/conversation/%2B15550000000`, options: { timeout: 15000 } },
    { ctx: null, url: `${base}/api/sms/bulk/status`, options: { params: { limit: 20, hours: 72 }, timeout: 15000 } },
    { ctx: null, url: `${base}/api/sms/stats`, options: { timeout: 10000 } },
    { ctx: null, url: `${base}/api/sms/database-stats`, options: { timeout: 10000 } },
    { ctx: null, url: `${base}/api/sms/database-stats`, options: { timeout: 5000 } },
  ]);
  process.stdout.write('✓ SMS read helpers preserve route, parameters, and timeout contracts\n');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
