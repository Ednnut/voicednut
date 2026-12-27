'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/speko-agent-calls.openapi.json');
const { app, __testables } = require('../../app');

describe('SPEKO agent call history OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'speko-agent-calls');

  function findCallsRoute() {
    const stack = app._router?.stack || app.router?.stack || [];
    return stack.find((layer) => layer.route?.path === '/admin/speko/agents/:agentId/calls' && layer.route.methods?.get)?.route;
  }

  it('documents the authenticated route, bounded cursor inputs, and metadata-only response', () => {
    const route = findCallsRoute();
    assert.ok(route);
    assert.equal(route.stack[0]?.handle?.name, 'requireAdminToken');
    assert.equal(contract.paths['/admin/speko/agents/{agentId}/calls'].get.operationId, 'listSpekoAgentCalls');
    assert.equal(contract.paths['/admin/speko/agents/{agentId}/calls'].get.security[0].AdminToken.length, 0);

    const validate = ajv.getSchema('speko-agent-calls#/components/schemas/SpekoAgentCallsResponse');
    assert.equal(validate({
      success: true,
      calls: [{
        id: 'session-1', status: 'ended', kind: 'cascade', language: 'en-US',
        created_at: '2026-12-27T00:00:00.000Z', ended_at: null,
        duration_seconds: null, recording_status: null,
      }],
      next_cursor: null,
    }), true);
    assert.equal(validate({ success: true, calls: [{ id: 'session-1', phone_number: '+12015550123' }], next_cursor: null }), false);
  });

  it('forwards bounded provider pagination and strips sensitive fields before returning calls', async () => {
    const route = findCallsRoute();
    const handler = route.stack.at(-1).handle;
    const cursor = '2026-12-27T00:00:00.000Z';
    let requested;
    __testables.setSpekoVoiceAdapterForTests({
      async listAgentCalls(agentId, params) {
        requested = { agentId, params };
        return {
          calls: [{
            id: 'session-1', status: 'ended', kind: 'cascade', language: 'en-US',
            created_at: cursor, ended_at: null, duration_seconds: null, recording_status: null,
            phone_number: '+12015550123', transcript: { text: 'private content' }, provider_call_id: 'raw-provider-id',
          }],
          next_cursor: null,
        };
      },
    });
    let body;
    let status = 200;
    const response = {
      set() { return this; },
      status(value) { status = value; return this; },
      json(value) { body = value; return this; },
    };
    try {
      await handler({ params: { agentId: 'agent-1' }, query: { limit: '8', cursor, since: '2026-12-01T00:00:00.000Z' } }, response);
    } finally {
      __testables.setSpekoVoiceAdapterForTests(null);
    }
    assert.equal(status, 200);
    assert.deepEqual(requested, {
      agentId: 'agent-1',
      params: { limit: 8, cursor, since: '2026-12-01T00:00:00.000Z' },
    });
    assert.deepEqual(body, {
      success: true,
      calls: [{
        id: 'session-1', status: 'ended', kind: 'cascade', language: 'en-US',
        created_at: cursor, ended_at: null, duration_seconds: null, recording_status: null,
      }],
      next_cursor: null,
    });
  });
});
