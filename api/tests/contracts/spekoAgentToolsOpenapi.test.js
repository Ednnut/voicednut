'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/speko-agent-tools.openapi.json');
const { app, __testables } = require('../../app');

describe('SPEKO agent tools OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'speko-agent-tools');

  function findRoute() {
    const stack = app._router?.stack || app.router?.stack || [];
    return stack.find((layer) => layer.route?.path === '/admin/speko/agents/:agentId/tools'
      && layer.route.methods?.get)?.route;
  }

  it('documents authenticated tool reads and the exact available filter behavior', () => {
    const route = findRoute();
    assert.ok(route);
    assert.equal(route.stack[0]?.handle?.name, 'requireAdminToken');
    assert.equal(contract.paths['/admin/speko/agents/{agentId}/tools'].get.operationId, 'listSpekoAgentTools');
    assert.match(contract.paths['/admin/speko/agents/{agentId}/tools'].get.parameters[1].description, /exact value 1/);
  });

  it('forwards availability selection and returns SDK-shaped rows with secret references', async () => {
    const route = findRoute();
    const handler = route.stack.at(-1).handle;
    let requested;
    const tools = [{
      id: 'tool-1', agentId: 'agent-1', name: 'lookup', description: 'Look up an item.',
      parameters: { type: 'object', properties: { id: { type: 'string' } } },
      source: { kind: 'webhook', url: 'https://tools.example/lookup', secretRef: 'secret-ref-1' },
      preToolSpeech: 'auto', createdAt: '2026-12-27T00:00:00Z', updatedAt: '2026-12-27T00:00:00Z',
    }];
    __testables.setSpekoVoiceAdapterForTests({
      async listAgentTools(agentId, options) {
        requested = { agentId, options };
        return tools;
      },
    });
    let body;
    let status = 200;
    const response = {
      status(code) { status = code; return this; },
      json(value) { body = value; return this; },
    };
    try {
      await handler({ params: { agentId: 'agent-1' }, query: { available: '1' } }, response);
    } finally {
      __testables.setSpekoVoiceAdapterForTests(null);
    }

    assert.equal(status, 200);
    assert.deepEqual(requested, { agentId: 'agent-1', options: { available: true } });
    assert.deepEqual(body, { success: true, tools });
    assert.equal('secret' in body.tools[0].source, false);
    assert.equal(ajv.getSchema('speko-agent-tools#/components/schemas/SpekoAgentToolsResponse')(body), true);
  });
});
