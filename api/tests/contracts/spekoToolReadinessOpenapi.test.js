'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/speko-tool-readiness.openapi.json');
const { registerSpekoReadinessRoutes } = require('../../routes/providers');

describe('SPEKO tool readiness OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'speko-tool-readiness');

  it('matches the existing authenticated read-only route registration', () => {
    const registered = [];
    const requireAdminToken = function requireAdminToken() {};
    registerSpekoReadinessRoutes({ get: (...args) => registered.push(args) }, {
      requireAdminToken,
      config: {},
      buildSpekoAgentToolEvidence: () => ({ evaluation_allowed: false }),
      buildSpekoAgentToolRuntimeReadiness: () => ({ status: 'not_ready' }),
    });
    const toolRoute = registered.find(([path]) => path === '/admin/speko/tool-readiness');
    assert.ok(toolRoute);
    assert.equal(toolRoute[1], requireAdminToken);
    assert.deepEqual(Object.keys(contract.paths), ['/admin/speko/tool-readiness']);
    assert.equal(contract.paths['/admin/speko/tool-readiness'].get.operationId, 'getSpekoToolReadiness');
    assert.equal(contract.paths['/admin/speko/tool-readiness'].get.security[0].AdminToken.length, 0);
  });

  it('validates configuration-only runtime evidence and unavailable response shapes', () => {
    const validate = ajv.getSchema('speko-tool-readiness#/components/schemas/ToolReadinessResponse');
    assert.equal(validate({
      success: false,
      agent_id: 'agent-1',
      error: 'speko_agent_tools_unavailable',
      evidence: { evaluation_allowed: false, checks: [] },
      tool_runtime: {
        status: 'not_ready', evidence: 'configuration_only', live_verified: false,
        selected_agent_tool_availability: 'unknown', simulation_mode: 'unknown',
        checks: [{ key: 'runtime', ready: false, status: 'unavailable' }],
      },
    }), true);
    assert.equal(validate({ success: false, error: 'speko_agent_not_configured' }), false);
  });
});
