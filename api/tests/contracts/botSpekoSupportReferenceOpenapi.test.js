const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot SPEKO support-reference OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-speko-support-reference.openapi.json'),
    'utf8',
  ));
  const appSource = fs.readFileSync(path.join(__dirname, '../../app.js'), 'utf8');

  it('documents the existing admin-protected route and bounded result shape', () => {
    assert.ok(appSource.includes('"/admin/speko/support-references/:requestId"'));
    const operation = contract.paths['/admin/speko/support-references/{requestId}'].get;
    assert.deepEqual(operation.security, [{ adminToken: [] }]);
    assert.equal(operation.parameters[0].schema.maxLength, 80);
    assert.deepEqual(contract.components.schemas.SpekoSupportReferenceResponse.required, [
      'success', 'request_id', 'status', 'call_count', 'calls', 'webhook_event_count', 'webhook_events', 'truncated',
    ]);
  });

  it('documents sanitized and capped call/event details without raw payloads', () => {
    const schemas = contract.components.schemas;
    assert.equal(schemas.SpekoSupportReferenceResponse.properties.calls.maxItems, 5);
    assert.equal(schemas.SpekoSupportReferenceResponse.properties.webhook_events.maxItems, 10);
    assert.equal(schemas.SpekoSupportWebhookEvent.properties.attempts.maximum, 1000);
    assert.equal(schemas.SpekoSupportWebhookEvent.properties.payload, undefined);
  });
});
