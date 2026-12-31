const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('../../app');
const { API_CAPABILITIES, API_CONTRACT_VERSION } = require('../../routes/metaRoutes');

describe('Bot startup metadata OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-startup-meta.openapi.json'),
    'utf8',
  ));

  it('registers the versioned metadata route behind outbound authorization', () => {
    const stack = app._router?.stack || app.router?.stack || [];
    const route = stack.find((layer) => layer.route?.path === '/api/v1/meta' && layer.route.methods?.get)?.route;
    assert.ok(route);
    assert.equal(route.stack[0]?.handle?.name, 'requireOutboundAuthorization');
    assert.deepEqual(contract.paths['/api/v1/meta'].get.security, [
      { apiHmacTimestamp: [], apiHmacSignature: [] },
      { adminToken: [] },
    ]);
  });

  it('documents the exact static contract version and capability list', () => {
    const schema = contract.components.schemas.ApiMetaResponse;
    assert.deepEqual(schema.required, ['success', 'contract_version', 'api_version', 'capabilities']);
    assert.equal(API_CONTRACT_VERSION, '1.0.0');
    assert.equal(schema.properties.capabilities.type, 'array');
    assert.equal(API_CAPABILITIES.includes('outbound_call'), true);
  });
});
