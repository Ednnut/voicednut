'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/speko-agent-lifecycle-audit.openapi.json');
const { app, __testables } = require('../../app');

describe('SPEKO agent lifecycle audit OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'speko-agent-lifecycle-audit');

  function findRoute() {
    const stack = app._router?.stack || app.router?.stack || [];
    return stack.find((layer) => layer.route?.path === '/admin/speko/agent-lifecycle-audit'
      && layer.route.methods?.get)?.route;
  }

  it('documents the authenticated, bounded lifecycle audit filters', () => {
    const route = findRoute();
    assert.ok(route);
    assert.equal(route.stack[0]?.handle?.name, 'requireAdminToken');
    assert.equal(contract.paths['/admin/speko/agent-lifecycle-audit'].get.operationId, 'listSpekoAgentLifecycleAudit');
    assert.deepEqual(contract.paths['/admin/speko/agent-lifecycle-audit'].get.parameters[2].schema.enum,
      ['started', 'succeeded', 'failed', 'uncertain', 'acknowledged', 'reconciled']);
  });

  it('returns only schema-described redacted fields with bounded filters', async () => {
    const route = findRoute();
    const handler = route.stack.at(-1).handle;
    let query;
    __testables.setDbForTests({ db: {
      all(sql, values, callback) {
        query = { sql, values };
        callback(null, [{
          id: 'event-1', status: 'succeeded', timestamp: '2026-12-27 00:00:00',
          details: JSON.stringify({
            operation: 'deploy', agent_id: 'agent-1', operation_id: 'op-1',
            manifest_digest: `sha256:${'a'.repeat(64)}`, provider_version_history_verified: true,
            changed_fields: ['voice', 'private_field'], systemPrompt: 'private prompt',
          }),
        }]);
      },
    } });
    let body;
    const response = {
      set() { return this; },
      status(code) { this.statusCode = code; return this; },
      json(value) { body = value; return this; },
    };
    try {
      await handler({ query: { limit: '10', agent_id: 'agent-1', status: 'succeeded', operation: 'deploy' } }, response);
    } finally {
      __testables.setDbForTests(null);
    }

    assert.equal(response.statusCode, undefined);
    assert.deepEqual(query.values, ['speko_agent_lifecycle', 'agent-1', 'succeeded', 'deploy', 10]);
    assert.match(query.sql, /ORDER BY id DESC\s+LIMIT \?/);
    assert.deepEqual(body.events[0].details, {
      operation: 'deploy', agent_id: 'agent-1', operation_id: 'op-1',
      manifest_digest: `sha256:${'a'.repeat(64)}`, provider_version_history_verified: true, changed_fields: ['voice'],
    });
    const validate = ajv.getSchema('speko-agent-lifecycle-audit#/components/schemas/SpekoAgentLifecycleAuditResponse');
    assert.equal(validate(body), true);
  });
});
