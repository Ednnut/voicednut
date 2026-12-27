'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/speko-inbound-readiness.openapi.json');
const { registerSpekoReadinessRoutes } = require('../../routes/providers');

describe('SPEKO inbound readiness OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'speko-inbound-readiness');

  it('matches the existing authenticated read-only route', () => {
    const registered = [];
    const requireAdminToken = function requireAdminToken() {};
    registerSpekoReadinessRoutes({ get: (...args) => registered.push(args) }, {
      requireAdminToken,
      config: {},
      buildSpekoInboundAssignmentEvidence: () => ({ status: 'unknown' }),
    });
    const route = registered.find(([path]) => path === '/admin/speko/inbound-readiness');
    assert.ok(route);
    assert.equal(route[1], requireAdminToken);
    assert.deepEqual(Object.keys(contract.paths), ['/admin/speko/inbound-readiness']);
  });

  it('validates assignment evidence without claiming unverified provider state', () => {
    const validate = ajv.getSchema('speko-inbound-readiness#/components/schemas/InboundReadinessResponse');
    assert.equal(validate({
      success: false,
      local_route_configured: false,
      provider_assignment: {
        status: 'unknown', source: 'read_only_speko_phone_number_catalog',
        checked_at: null, age_seconds: null, freshness: 'unknown', reason: 'assignment_evidence_unavailable',
      },
      error: 'speko_inbound_configuration_incomplete',
    }), true);
    assert.equal(validate({ success: false, provider_assignment: { status: 'verified' } }), false);
  });
});
