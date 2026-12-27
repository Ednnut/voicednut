const assert = require('node:assert/strict');
const contract = require('../../contracts/provider-webhook-inbox.openapi.json');

describe('provider webhook inbox OpenAPI contract', () => {
  it('documents sanitized listing and named-scope replay routes', () => {
    assert.deepEqual(Object.keys(contract.paths), [
      '/admin/provider-webhook-inbox',
      '/admin/provider-webhook-inbox/{eventRowId}/replay',
    ]);
    assert.equal(contract.paths['/admin/provider-webhook-inbox'].get.operationId, 'listProviderWebhookInbox');
    const replay = contract.paths['/admin/provider-webhook-inbox/{eventRowId}/replay'].post;
    assert.equal(replay.operationId, 'replayProviderWebhookInboxEvent');
    assert.equal(replay['x-required-admin-scope'], 'provider:webhook-inbox:replay');
    assert.equal(contract.components.schemas.ProviderWebhookInboxRow.properties.payload_json, undefined);
  });

  it('keeps Bot queue fields bounded and typed', () => {
    const row = contract.components.schemas.ProviderWebhookInboxRow;
    assert.equal(row.properties.id.type, 'integer');
    assert.equal(row.properties.attempts.type, 'integer');
    assert.equal(row.properties.status.enum.includes('dead_letter'), true);
    assert.deepEqual(contract.components.schemas.ProviderWebhookInboxResponse.required, ['success', 'rows']);
  });
});
