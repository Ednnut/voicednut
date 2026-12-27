'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/speko-knowledge-bases.openapi.json');
const { app, __testables } = require('../../app');

describe('SPEKO knowledge-base list OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'speko-knowledge-bases');

  function findRoute() {
    const stack = app._router?.stack || app.router?.stack || [];
    return stack.find((layer) => layer.route?.path === '/admin/speko/knowledge-bases'
      && layer.route.methods?.get)?.route;
  }

  it('documents the authenticated agent-filtered SDK response', () => {
    const route = findRoute();
    assert.ok(route);
    assert.equal(route.stack[0]?.handle?.name, 'requireAdminToken');
    assert.equal(contract.paths['/admin/speko/knowledge-bases'].get.operationId, 'listSpekoKnowledgeBases');
    const validate = ajv.getSchema('speko-knowledge-bases#/components/schemas/SpekoKnowledgeBasesResponse');
    assert.equal(validate({
      success: true,
      knowledge_bases: [{
        id: 'kb-1', organizationId: 'org-1', agentId: 'agent-1', name: 'Support', description: null,
        embeddingModel: 'embedding-v1', documentCount: 2, chunkCount: 14,
        createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z',
      }],
    }), true);
  });

  it('forwards the exact agent filter and returns knowledge-base rows', async () => {
    const route = findRoute();
    const handler = route.stack.at(-1).handle;
    let requestedAgentId;
    const knowledgeBases = [{
      id: 'kb-1', organizationId: 'org-1', agentId: 'agent-1', name: 'Support', description: null,
      embeddingModel: 'embedding-v1', documentCount: 2, chunkCount: 14,
      createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z',
    }];
    __testables.setSpekoVoiceAdapterForTests({
      async listKnowledgeBases(agentId) {
        requestedAgentId = agentId;
        return knowledgeBases;
      },
    });
    let body;
    let status = 200;
    const response = {
      status(code) { status = code; return this; },
      json(value) { body = value; return this; },
    };
    try {
      await handler({ query: { agentId: 'agent-1' } }, response);
    } finally {
      __testables.setSpekoVoiceAdapterForTests(null);
    }

    assert.equal(status, 200);
    assert.equal(requestedAgentId, 'agent-1');
    assert.deepEqual(body, { success: true, knowledge_bases: knowledgeBases });
    assert.equal(ajv.getSchema('speko-knowledge-bases#/components/schemas/SpekoKnowledgeBasesResponse')(body), true);
  });
});
