'use strict';

const assert = require('node:assert/strict');
const { listCallbackTasks, listReviewCases } = require('../utils/operatorQueueApi');

async function main() {
  const calls = [];
  const transport = {
    async get(ctx, url, options) {
      calls.push({ ctx, url, options });
      return { data: { success: true, callback_tasks: [], review_cases: [] } };
    },
  };
  const base = 'https://api.example.test';
  const callbacks = await listCallbackTasks(transport, base);
  const reviews = await listReviewCases(transport, base);
  assert.deepEqual(callbacks.callback_tasks, []);
  assert.deepEqual(reviews.review_cases, []);
  assert.deepEqual(calls, [
    { ctx: null, url: `${base}/api/callback-tasks?limit=10`, options: { timeout: 15000 } },
    { ctx: null, url: `${base}/api/review-cases?limit=10`, options: { timeout: 15000 } },
  ]);
  process.stdout.write('✓ operator queue read helpers preserve authenticated transport URLs and timeouts\n');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
