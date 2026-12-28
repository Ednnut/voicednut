const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot provider preflight OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-provider-preflight.openapi.json'),
    'utf8',
  ));
  const appSource = fs.readFileSync(path.join(__dirname, '../../app.js'), 'utf8');

  it('documents the existing administrator-protected, read-only GET route and effective options', () => {
    assert.ok(appSource.includes('app.get("/admin/provider/preflight", requireAdminToken'));
    const operation = contract.paths['/admin/provider/preflight'].get;
    assert.deepEqual(operation.security, [{ adminToken: [] }]);
    assert.deepEqual(operation.parameters.map(({ name }) => name), [
      'channel', 'provider', 'network', 'reachability', 'timeout_ms',
    ]);
    assert.equal(operation.responses['409'].content['application/json'].schema.$ref,
      '#/components/schemas/ProviderPreflightResponse');
    assert.equal(operation.parameters[4].schema.maximum, 20000);
  });

  it('documents the report fields consumed by the Bot without closing provider-specific additions', () => {
    const report = contract.components.schemas.ProviderPreflightReport;
    assert.ok(report.properties.checks);
    for (const field of ['key', 'ready', 'status', 'reason', 'suggestedFix']) {
      assert.ok(contract.components.schemas.ProviderPreflightCheck.properties[field]);
    }
    assert.equal(report.additionalProperties, true);
  });
});
