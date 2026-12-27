'use strict';

const assert = require('node:assert/strict');
const { listCallerFlags, upsertCallerFlag } = require('../utils/callerFlagsApi');

async function main() {
  const calls = [];
  const transport = {
    async get(ctx, url, options) { calls.push({ method: 'get', ctx, url, options }); return { data: { success: true, flags: [] } }; },
    async post(ctx, url, body, options) { calls.push({ method: 'post', ctx, url, body, options }); return { data: { success: true, flag: body } }; },
  };
  const apiUrl = 'https://api.example.test';
  const readHeaders = { 'x-admin-token': 'shared-admin-token' };
  const writeHeaders = { 'x-admin-token': 'named-operator-token' };
  await listCallerFlags(transport, apiUrl, { status: 'blocked', limit: 50 }, readHeaders);
  const body = { phone_number: '+15551234567', status: 'blocked', note: 'reviewed' };
  const result = await upsertCallerFlag(transport, apiUrl, body, writeHeaders);
  assert.deepEqual(result.flag, body);
  assert.deepEqual(calls, [
    { method: 'get', ctx: null, url: `${apiUrl}/api/caller-flags`, options: { params: { status: 'blocked', limit: 50 }, timeout: 15000, headers: { ...readHeaders, 'Content-Type': 'application/json' } } },
    { method: 'post', ctx: null, url: `${apiUrl}/api/caller-flags`, body, options: { timeout: 15000, headers: { ...writeHeaders, 'Content-Type': 'application/json' } } },
  ]);
  process.stdout.write('✓ caller flag clients preserve administrator headers, query, body, and timeout contracts\n');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
