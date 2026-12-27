'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/speko-agent-operations.openapi.json');
const { app, __testables } = require('../../app');

describe('SPEKO agent operations OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'speko-agent-operations');

  function findRoute() {
    const stack = app._router?.stack || app.router?.stack || [];
    return stack.find((layer) => layer.route?.path === '/admin/speko/agents/:agentId/operations' && layer.route.methods?.get)?.route;
  }

  it('documents the authenticated operation-history route and filter contract', () => {
    const route = findRoute();
    assert.ok(route);
    assert.equal(route.stack[0]?.handle?.name, 'requireAdminToken');
    assert.equal(contract.paths['/admin/speko/agents/{agentId}/operations'].get.operationId, 'listSpekoAgentOperations');
    assert.deepEqual(contract.paths['/admin/speko/agents/{agentId}/operations'].get.parameters.at(-1).schema.enum, ['0', '1']);
  });

  it('returns bounded release and draft operation rows for the exact agent/filter', async () => {
    const route = findRoute();
    const handler = route.stack.at(-1).handle;
    const operation = {
      id: 'operation-1', release_id: null, agent_id: 'agent-1', manifest_digest: null,
      draft_version: 3, target_version: null, actor_id: 'operator-1', operation_type: 'draft_update',
      status: 'succeeded', provider_version: null, observed_live_version: null, error_code: null,
      requested_at: '2026-12-27 00:00:00', completed_at: '2026-12-27 00:00:01',
    };
    let query;
    __testables.setDbForTests({ db: {
      all(sql, values, callback) {
        query = { sql, values };
        callback(null, [operation]);
      },
    } });
    let body;
    const response = { status(code) { this.statusCode = code; return this; }, json(value) { body = value; return this; }, set() { return this; } };
    try {
      await handler({ params: { agentId: 'agent-1' }, query: { limit: '4', offset: '2', active_only: '1' } }, response);
    } finally {
      __testables.setDbForTests(null);
    }
    assert.deepEqual(query.values, ['agent-1', 'agent-1', 4, 2]);
    assert.match(query.sql, /status IN \('requested', 'validating', 'in_progress', 'outcome_unknown', 'reconciliation_required'\)/);
    assert.deepEqual(body, { success: true, operations: [operation], pagination: { limit: 4, offset: 2 } });
    assert.equal(ajv.getSchema('speko-agent-operations#/components/schemas/SpekoAgentOperationsResponse')(body), true);
  });
});
