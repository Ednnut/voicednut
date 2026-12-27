'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/speko-agent-workflow.openapi.json');
const { app, __testables } = require('../../app');

describe('SPEKO agent workflow OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'speko-agent-workflow');

  function findRoute() {
    const stack = app._router?.stack || app.router?.stack || [];
    return stack.find((layer) => layer.route?.path === '/admin/speko/agents/:agentId/workflow'
      && layer.route.methods?.get)?.route;
  }

  it('documents the authenticated graph envelope while leaving provider nodes opaque', () => {
    const route = findRoute();
    assert.ok(route);
    assert.equal(route.stack[0]?.handle?.name, 'requireAdminToken');
    assert.equal(contract.paths['/admin/speko/agents/{agentId}/workflow'].get.operationId, 'getSpekoAgentWorkflow');
    const validate = ajv.getSchema('speko-agent-workflow#/components/schemas/SpekoAgentWorkflowResponse');
    assert.equal(validate({ success: true, workflow: {
      version: 2, revision: 'provider-revision',
      graph: { entryNodeId: 'start', nodes: [{ id: 'start', provider_payload: { future: true } }], edges: [] },
    } }), true);
  });

  it('forwards the exact agent ID and validates the provider workflow response', async () => {
    const route = findRoute();
    const handler = route.stack.at(-1).handle;
    let requestedAgentId;
    __testables.setSpekoVoiceAdapterForTests({
      async getAgentWorkflowGraph(agentId) {
        requestedAgentId = agentId;
        return {
          version: 2, revision: 17,
          graph: { entryNodeId: 'start', nodes: [{ id: 'start', provider_payload: { future: true } }], edges: [] },
        };
      },
    });
    let body;
    let status = 200;
    let cacheControl;
    const response = {
      set(name, value) { if (name === 'Cache-Control') cacheControl = value; return this; },
      status(value) { status = value; return this; },
      json(value) { body = value; return this; },
    };
    try {
      await handler({ params: { agentId: 'agent-1' } }, response);
    } finally {
      __testables.setSpekoVoiceAdapterForTests(null);
    }

    assert.equal(status, 200);
    assert.equal(cacheControl, 'no-store');
    assert.equal(requestedAgentId, 'agent-1');
    assert.deepEqual(body.workflow.graph.nodes, [{ id: 'start', provider_payload: { future: true } }]);
    assert.equal(ajv.getSchema('speko-agent-workflow#/components/schemas/SpekoAgentWorkflowResponse')(body), true);
  });
});
