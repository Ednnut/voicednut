'use strict';

const assert = require('node:assert/strict');
const { getCallTimeline } = require('../utils/callTimelineApi');

async function main() {
  const calls = [];
  const timeline = {
    success: true,
    call_id: 'call/1',
    events: [],
    pagination: {
      limit: 8,
      offset: 0,
      has_more: false,
      next_offset: null,
      truncated: false,
      order: 'sequence_desc',
    },
  };
  const transport = {
    async get(ctx, url, options) {
      calls.push({ ctx, url, options });
      return { data: timeline };
    },
  };
  const signal = new AbortController().signal;
  const result = await getCallTimeline(transport, 'https://api.example.test', 'call/1', {
    signal,
    limit: 8,
    offset: 0,
    telegramChatId: '12345',
  });

  assert.equal(result, timeline);
  assert.deepEqual(calls, [{
    ctx: null,
    url: 'https://api.example.test/api/calls/call%2F1/timeline',
    options: {
      timeout: 12000,
      signal,
      params: { limit: 8, offset: 0, telegram_chat_id: '12345' },
    },
  }]);
  console.log('✓ call timeline client preserves the authenticated Bot read contract');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
