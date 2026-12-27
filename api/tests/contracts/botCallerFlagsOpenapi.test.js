'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/bot-caller-flags.openapi.json');
const { app } = require('../../app');

describe('Bot caller flags OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'bot-caller-flags');

  it('documents the existing administrator reads and scoped write', () => {
    const stack = app._router?.stack || app.router?.stack || [];
    const getRoute = stack.find((layer) => layer.route?.path === '/api/caller-flags' && layer.route.methods?.get)?.route;
    const postRoute = stack.find((layer) => layer.route?.path === '/api/caller-flags' && layer.route.methods?.post)?.route;
    assert.ok(getRoute);
    assert.ok(postRoute);
    assert.equal(getRoute.stack[0]?.handle?.name, 'requireAdminToken');
    assert.ok(postRoute.stack.some((layer) => layer.handle.requiredAdminScope === 'admin:caller-flags:manage'));
    assert.equal(contract.paths['/api/caller-flags'].post['x-required-admin-scope'], 'admin:caller-flags:manage');
    assert.equal(contract.paths['/api/caller-flags'].get.security[0].adminToken.length, 0);
  });

  it('validates existing list and upsert response shapes and accepted values', () => {
    const flag = { phone_number: '+15551234567', status: 'blocked', note: null, updated_at: '2026-12-27T00:00:00.000Z', updated_by: 'operator', source: 'api' };
    assert.equal(ajv.getSchema('bot-caller-flags#/components/schemas/CallerFlagsResponse')({ success: true, flags: [flag] }), true);
    assert.equal(ajv.getSchema('bot-caller-flags#/components/schemas/CallerFlagResponse')({ success: true, flag }), true);
    assert.equal(ajv.getSchema('bot-caller-flags#/components/schemas/UpsertCallerFlagRequest')({ phone_number: '+15551234567', status: 'allowed' }), true);
    assert.equal(ajv.getSchema('bot-caller-flags#/components/schemas/UpsertCallerFlagRequest')({ phone_number: '+15551234567', status: 'invalid' }), false);
  });
});
