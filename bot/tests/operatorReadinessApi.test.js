'use strict';

const assert = require('node:assert/strict');
const {
  getOperatorReadiness,
  listOperatorSpekoWebhookInbox,
  listOperatorCallJobDlqSummaries,
} = require('../utils/operatorReadinessApi');

async function main() {
  const readiness = {
    status: 'healthy',
    timestamp: '2026-12-27T00:00:00.000Z',
    readiness: 'ready',
    active_calls: 2,
    services: { database: { connected: true, recent_calls: 2 } },
  };
  const inbox = { success: true, rows: [{
    event_id: 'evt:one', event_type: 'call.report', status: 'dead_letter', attempts: 2,
    received_at: null, updated_at: null, next_attempt_at: null, safe_error_code: null,
    replay_eligible: true, replay_action: 'explicit_admin_replay',
  }] };
  const dlq = { success: true, rows: [{
    id: 3, job_id: 42, job_type: 'outbound_call', attempts: 1,
    dead_letter_reason: null, status: 'open',
    created_at: '2026-12-27T00:00:00.000Z', updated_at: '2026-12-27T00:01:00.000Z', provider: 'speko',
  }], limit: 3, offset: 0, status: 'open' };
  const calls = [];
  let resultNumber = 0;
  const transport = {
    async get(ctx, url, options) {
      calls.push({ ctx, url, options });
      resultNumber += 1;
      return { data: [readiness, inbox, dlq][resultNumber - 1] };
    },
  };

  const result = await getOperatorReadiness(transport, 'https://api.example.test', {
    Accept: 'application/json',
    'x-admin-token': 'test-admin-token',
  });
  const inboxResult = await listOperatorSpekoWebhookInbox(transport, 'https://api.example.test', {
    Accept: 'application/json',
    'x-admin-token': 'test-admin-token',
  });
  const dlqResult = await listOperatorCallJobDlqSummaries(transport, 'https://api.example.test', {
    Accept: 'application/json',
    'x-admin-token': 'test-admin-token',
  });

  assert.equal(result, readiness);
  assert.equal(inboxResult, inbox);
  assert.equal(dlqResult, dlq);
  assert.deepEqual(calls, [{
    ctx: null,
    url: 'https://api.example.test/ready',
    options: {
      timeout: 15000,
      headers: { Accept: 'application/json', 'x-admin-token': 'test-admin-token' },
    },
  }, {
    ctx: null,
    url: 'https://api.example.test/admin/speko/webhook-inbox?status=dead_letter&limit=3',
    options: { timeout: 8000, headers: { Accept: 'application/json', 'x-admin-token': 'test-admin-token' } },
  }, {
    ctx: null,
    url: 'https://api.example.test/admin/call-jobs/dlq/summary?status=open&limit=3&provider_details=true',
    options: { timeout: 8000, headers: { Accept: 'application/json', 'x-admin-token': 'test-admin-token' } },
  }]);
  console.log('✓ operator read client preserves all existing authenticated status GET contracts');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
