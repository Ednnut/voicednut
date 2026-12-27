'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/bot-operator-queues.openapi.json');
const { app } = require('../../app');
const { __testables } = require('../../routes/calls');

describe('Bot operator queue OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'bot-operator-queues');

  it('documents existing callback and review list routes behind outbound authorization', () => {
    const stack = app._router?.stack || app.router?.stack || [];
    for (const path of ['/api/callback-tasks', '/api/review-cases']) {
      const route = stack.find((layer) => layer.route?.path === path && layer.route.methods?.get)?.route;
      assert.ok(route, `existing GET ${path} route must remain registered`);
      assert.equal(route.stack[0]?.handle?.name, 'requireOutboundAuthorization');
      assert.deepEqual(contract.paths[path].get.security, [
        { apiHmacTimestamp: [], apiHmacSignature: [] },
        { adminToken: [] },
      ]);
    }
    assert.equal(contract.paths['/api/callback-tasks'].get.parameters[0].schema.maximum, 100);
    assert.equal(contract.paths['/api/review-cases'].get.parameters[1].schema.enum.includes('in_progress'), true);
  });

  it('lists callback rows using the validated status filter and bounded limit', async () => {
    let listOptions;
    const handler = __testables.createListCallbackTasksHandler({
      db: { async listCallJobs(options) { listOptions = options; return [{ id: 7, job_type: 'callback_call', status: 'pending', run_at: '2026-12-27T12:00:00.000Z', attempts: 1, payload: '{"number":"+15551234567","source_call_sid":"CA1"}' }]; } },
      parseBoundedInteger(value, options) { return Math.max(options.min, Math.min(Number(value) || options.defaultValue, options.max)); },
    });
    let body;
    await handler({ query: { limit: '500', status: 'pending' } }, { json(value) { body = value; return this; } });
    assert.deepEqual(listOptions, { job_type: 'callback_call', status: 'pending', limit: 100 });
    assert.equal(ajv.getSchema('bot-operator-queues#/components/schemas/CallbackTasksResponse')(body), true);
  });

  it('lists review cases and validates the normalized operator response', async () => {
    let listOptions;
    const handler = __testables.createListReviewCasesHandler({
      db: { async listReviewCases(options) { listOptions = options; return [{ id: 'case-1', call_sid: 'CA1', phone_number: '+15551234567', requested_action: 'review_call', reason: 'low confidence', status: 'open', metadata: '{"source":"qa"}' }]; } },
      parseBoundedInteger(value, options) { return Math.max(options.min, Math.min(Number(value) || options.defaultValue, options.max)); },
    });
    let body;
    await handler({ query: { limit: '10', status: '' } }, { json(value) { body = value; return this; } });
    assert.deepEqual(listOptions, { status: null, limit: 10 });
    assert.equal(ajv.getSchema('bot-operator-queues#/components/schemas/ReviewCasesResponse')(body), true);
  });
});
