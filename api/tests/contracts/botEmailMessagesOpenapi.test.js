const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot email message OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-email-messages.openapi.json'),
    'utf8',
  ));
  const appSource = fs.readFileSync(path.join(__dirname, '../../app.js'), 'utf8');

  it('documents the existing outbound-authorized timeline route and identifier bounds', () => {
    const route = contract.paths['/email/messages/{id}'].get;
    assert.ok(appSource.includes('app.get("/email/messages/:id", requireOutboundAuthorization'));
    assert.deepEqual(route.security, [
      { ApiHmac: [], ApiHmacTimestamp: [] },
      { adminToken: [] },
    ]);
    assert.deepEqual(route.parameters, [
      { name: 'id', in: 'path', required: true, schema: { type: 'string', minLength: 1, maxLength: 128 } },
    ]);
  });

  it('preserves the Bot-used timeline envelope and display fields', () => {
    const schemas = contract.components.schemas;
    assert.deepEqual(schemas.EmailMessageTimelineResponse.required, ['success', 'message', 'events']);
    for (const field of ['message_id', 'status']) assert.ok(schemas.EmailMessage.properties[field]);
    for (const field of ['event_type', 'timestamp', 'reason']) assert.ok(schemas.EmailEvent.properties[field]);
    assert.equal(schemas.EmailMessage.additionalProperties, true);
    assert.equal(schemas.EmailEvent.additionalProperties, true);
  });
});
