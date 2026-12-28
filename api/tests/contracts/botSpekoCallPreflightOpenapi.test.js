const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot SPEKO call preflight OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-speko-call-preflight.openapi.json'),
    'utf8',
  ));
  const appSource = fs.readFileSync(path.join(__dirname, '../../app.js'), 'utf8');

  it('documents the admin-protected SPEKO-specific route and exact Bot inputs', () => {
    assert.ok(appSource.includes('app.get("/admin/speko/call-preflight", requireAdminToken'));
    const operation = contract.paths['/admin/speko/call-preflight'].get;
    assert.deepEqual(operation.security, [{ adminToken: [] }]);
    assert.deepEqual(operation.parameters.map(({ name }) => name), [
      'agent_id', 'agent_version', 'voice_id', 'number', 'catalog',
    ]);
    assert.equal(operation.responses['409'].content['application/json'].schema.$ref,
      '#/components/schemas/SpekoCallPreflightResponse');
  });

  it('covers the check fields consumed by the call setup flow', () => {
    const response = contract.components.schemas.SpekoCallPreflightResponse;
    assert.deepEqual(response.required, ['success', 'checks']);
    const check = contract.components.schemas.SpekoCallPreflightCheck;
    assert.ok(check.properties.key);
    assert.ok(check.properties.ready);
    assert.ok(check.properties.code);
    assert.ok(check.properties.status);
    assert.equal(check.additionalProperties, true);
  });
});
