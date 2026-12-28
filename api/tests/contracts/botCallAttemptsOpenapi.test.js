const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot outbound call-attempt OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-call-attempts.openapi.json'),
    'utf8',
  ));
  const routeSource = fs.readFileSync(path.join(__dirname, '../../routes/calls.js'), 'utf8');

  it('documents the existing outbound-authorized read-only route and Telegram chat scoping', () => {
    assert.ok(routeSource.includes('"/api/call-attempts/:idempotencyKey"'));
    assert.ok(routeSource.includes('requireOutboundAuthorization'));
    const operation = contract.paths['/api/call-attempts/{idempotencyKey}'].get;
    assert.deepEqual(operation.security, [
      { ApiHmac: [], ApiHmacTimestamp: [] },
      { adminToken: [] },
    ]);
    assert.deepEqual(operation.parameters.map(({ name }) => name), ['idempotencyKey', 'telegram_chat_id']);
  });

  it('covers every sanitized field returned for an existing attempt', () => {
    assert.deepEqual(contract.components.schemas.OutboundCallAttemptResponse.required, [
      'idempotency_key', 'provider', 'attempt_status', 'call_sid', 'call_status', 'updated_at',
    ]);
  });
});
