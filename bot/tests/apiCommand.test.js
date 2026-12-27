'use strict';

const assert = require('node:assert/strict');
process.env.ADMIN_TELEGRAM_ID ||= '123456789';
process.env.ADMIN_TELEGRAM_USERNAME ||= 'test-admin';
process.env.API_URL ||= 'https://api.example.test';
process.env.BOT_TOKEN ||= 'test-bot-token';
process.env.API_SECRET ||= 'test-api-secret-with-at-least-32-characters';
const httpClient = require('../utils/httpClient');
const { formatSpekoWebhookTriageLine, handleStatusCommand } = require('../commands/api');
const { calllogEventsFlow } = require('../commands/calllog');

assert.equal(
  formatSpekoWebhookTriageLine({
    event_id: 'evt:call-1', event_type: 'call.report', attempts: 3, replay_eligible: true,
    payload_json: 'sensitive payload must not be shown',
  }),
  '• evt:call-1 · call.report · 3 attempt(s) · guarded replay available',
);
assert.equal(
  formatSpekoWebhookTriageLine({ event_id: 'evt-2', event_type: 'call.human.update', attempts: 100 }),
  '• evt-2 · call.human.update · 99 attempt(s) · review required',
);
assert.equal(formatSpekoWebhookTriageLine({ event_id: 'bad\nevent' }), null);

async function testStatusCommand() {
  const originalGet = httpClient.get;
  const calls = [];
  const replies = [];
  httpClient.get = async (_ctx, url) => {
    calls.push(url);
    if (url.endsWith('/ready')) {
      return { data: { status: 'healthy', timestamp: new Date().toISOString(), active_calls: 0 } };
    }
    return { data: { rows: [{ event_id: 'evt:status-1', event_type: 'call.report', attempts: 2, replay_eligible: true }] } };
  };
  const ctx = {
    chat: { id: 123456789 },
    session: { accessProfile: { isAdmin: true, checkedAt: Date.now() } },
    reply: async (text) => { replies.push(text); return {}; },
  };
  try {
    await handleStatusCommand(ctx);
    assert.equal(calls.length, 3);
    assert.match(calls[1], /webhook-inbox\?status=dead_letter&limit=3$/);
    assert.match(calls[2], /admin\/provider-webhook-inbox$/);
    assert.match(replies.at(-1), /evt:status-1 · call\.report · 2 attempt\(s\) · guarded replay available/);
    assert.match(replies.at(-1), /Recent Provider Webhooks/);
    assert.match(replies.at(-1), /System Status Report/);

    httpClient.get = async (_ctx, url) => {
      if (url.endsWith('/ready')) {
        return { data: { status: 'healthy', timestamp: new Date().toISOString(), active_calls: 0 } };
      }
      throw new Error('optional inbox unavailable');
    };
    replies.length = 0;
    await handleStatusCommand(ctx);
    assert.match(replies.at(-1), /System Status Report/);
    assert.doesNotMatch(replies.at(-1), /webhook dead letters/);
  } finally {
    httpClient.get = originalGet;
  }
}

async function testCalllogTimeline() {
  const originalGet = httpClient.get;
  const calls = [];
  const replies = [];
  let page = 0;
  httpClient.get = async (_ctx, url, options) => {
    calls.push({ url, options });
    page += 1;
    return page === 1 ? { data: {
      events: [{
        event_type: 'call_status', status: 'in-progress', provider: 'speko',
        timestamp: '2026-12-01T10:00:00Z',
      }, {
        event_type: 'usage_updated', status: 'completed', duration_seconds: 37,
        timestamp: '2026-12-01T10:01:00Z',
      }, {
        event_type: 'dtmf_received', digit_count: 4,
        timestamp: '2026-12-01T10:02:00Z',
      }],
      pagination: { limit: 8, offset: 0, has_more: true, next_offset: 8 },
    } } : { data: {
      events: [{
        event_type: 'call_created', status: 'initiated', provider: 'speko',
        timestamp: '2026-12-01T09:59:00Z',
      }],
      pagination: { limit: 8, offset: 8, has_more: false, next_offset: null },
    } };
  };
  const ctx = {
    chat: { id: 123456789, type: 'private' },
    from: { id: 123456789, username: 'test-admin' },
    session: { accessProfile: { isAuthorized: true, isAdmin: true, checkedAt: Date.now() } },
    reply: async (text) => { replies.push(text); return {}; },
  };
  const updates = [
    { message: { text: 'timeline-call-1' } },
    { message: { text: 'more' } },
  ];
  try {
    await calllogEventsFlow({ wait: async () => updates.shift() }, ctx);
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /\/api\/calls\/timeline-call-1\/timeline$/);
    assert.deepEqual(calls[0].options.params, {
      limit: 8,
      offset: 0,
      telegram_chat_id: '123456789',
    });
    assert.match(replies[1], /in-progress · speko/);
    assert.match(replies[1], /usage\\_updated — completed · 37s/);
    assert.match(replies[1], /dtmf\\_received · 4 digits/);
    assert.deepEqual(calls[1].options.params, {
      limit: 8,
      offset: 8,
      telegram_chat_id: '123456789',
    });
    assert.match(replies.at(-1), /Older Events/);
    assert.match(replies.at(-1), /initiated · speko/);
  } finally {
    httpClient.get = originalGet;
  }
}

testStatusCommand().then(testCalllogTimeline).then(() => {
  process.stdout.write('✓ SPEKO webhook triage and canonical call timeline Bot flows are safe\n');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
