'use strict';

const assert = require('node:assert/strict');
const { getCallLogDetails, getRecentCalls, listCallLogCalls, searchCallLog } = require('../utils/callLogApi');

async function main() {
  const signal = new AbortController().signal;
  const filteredCalls = [{
    call_sid: 'call-filtered',
    status: 'completed',
    created_at: '2026-12-27T03:00:00.000Z',
    phone_number: '+15550000000',
    provider: 'speko',
    transcript_count: 0,
  }];
  const calls = [];
  const filteredTransport = {
    async get(ctx, url, options) {
      calls.push({ ctx, url, options });
      return { data: { success: true, calls: filteredCalls, pagination: { limit: 10, offset: 0, has_more: false } } };
    },
  };
  const filtered = await listCallLogCalls(filteredTransport, 'https://api.example.test', {
    limit: 10,
    params: { limit: 10, phone: '+15550000000' },
    signal,
  });
  assert.deepEqual(filtered, { calls: filteredCalls, filtered: true });
  assert.deepEqual(calls, [{
    ctx: null,
    url: 'https://api.example.test/api/calls/list',
    options: { timeout: 12000, signal, params: { limit: 10, phone: '+15550000000' } },
  }]);

  const fallbackCalls = [];
  const fallbackTransport = {
    async get(ctx, url, options) {
      fallbackCalls.push({ ctx, url, options });
      if (url.endsWith('/api/calls/list')) {
        const error = new Error('not found');
        error.response = { status: 404 };
        throw error;
      }
      return { data: { success: true, calls: filteredCalls, pagination: { limit: 10, offset: 0, has_more: false } } };
    },
  };
  const fallback = await listCallLogCalls(fallbackTransport, 'https://api.example.test', {
    limit: 10,
    params: { limit: 10 },
    signal,
  });
  assert.deepEqual(fallback, { calls: filteredCalls, filtered: false });
  assert.deepEqual(fallbackCalls.map(({ url }) => url), [
    'https://api.example.test/api/calls/list',
    'https://api.example.test/api/calls',
  ]);
  assert.ok(fallbackCalls.every((call) => call.options.signal === signal));

  const domainCallRecords = [{
    call_sid: 'call-domain-1',
    call_disposition: 'appointment_booked',
    call_disposition_label: 'Appointment booked',
    call_disposition_source: 'operator',
    call_disposition_updated_at: '2026-12-27T03:00:00.000Z',
  }];
  const recentCalls = await getRecentCalls({
    async get(ctx, url, options) {
      calls.push({ ctx, url, options });
      return { data: { success: true, calls: domainCallRecords, pagination: { limit: 20, offset: 0, has_more: false } } };
    },
  }, 'https://api.example.test');
  assert.deepEqual(recentCalls.calls, domainCallRecords);
  assert.deepEqual(calls.at(-1), {
    ctx: null,
    url: 'https://api.example.test/api/calls?limit=20',
    options: { timeout: 15000 },
  });

  const searchCalls = [];
  const searchResponse = { success: true, query: 'hello', results: filteredCalls, result_count: 1, enhanced_search: true };
  const searchResult = await searchCallLog({
    async get(ctx, url, options) {
      searchCalls.push({ ctx, url, options });
      return { data: searchResponse };
    },
  }, 'https://api.example.test', 'hello', { limit: 10, signal });
  assert.equal(searchResult, searchResponse);
  assert.deepEqual(searchCalls, [{
    ctx: null,
    url: 'https://api.example.test/api/calls/search',
    options: { timeout: 12000, signal, params: { q: 'hello', limit: 10 } },
  }]);

  const detailResponse = { call: { call_sid: 'call/1' }, transcripts: [], transcript_count: 0, transcript_pagination: { limit: 200, offset: 0, has_more: false, next_offset: null }, status_timeline: [] };
  const detailCalls = [];
  const detailResult = await getCallLogDetails({
    async get(ctx, url, options) {
      detailCalls.push({ ctx, url, options });
      return { data: detailResponse };
    },
  }, 'https://api.example.test', 'call/1', { signal });
  assert.equal(detailResult, detailResponse);
  assert.deepEqual(detailCalls, [{
    ctx: null,
    url: 'https://api.example.test/api/calls/call%2F1',
    options: { timeout: 12000, signal },
  }]);
  console.log('✓ call-log list and search clients preserve URLs, filters, fallback, and cancellation');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
