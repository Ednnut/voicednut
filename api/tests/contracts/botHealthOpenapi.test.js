const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot public health OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-health.openapi.json'),
    'utf8',
  ));
  const routeSource = fs.readFileSync(path.join(__dirname, '../../routes/statusRoutes.js'), 'utf8');

  it('documents the public health route separately from authenticated readiness', () => {
    assert.ok(routeSource.includes('app.get("/health", handleHealth)'));
    assert.ok(routeSource.includes('app.get("/ready", handleHealth)'));
    assert.equal(contract.paths['/health'].get.security, undefined);
    assert.deepEqual(contract.paths['/health'].get.responses['200'].content['application/json'].schema, {
      $ref: '#/components/schemas/PublicHealthResponse',
    });
  });

  it('covers the healthy and degraded fields consumed by the Bot', () => {
    const schema = contract.components.schemas.PublicHealthResponse;
    assert.deepEqual(schema.required, ['status', 'timestamp']);
    assert.deepEqual(schema.properties.status.enum, ['healthy', 'degraded', 'unhealthy']);
    assert.equal(schema.properties.services.properties.database.properties.connected.type, 'boolean');
    assert.equal(schema.additionalProperties, true);
  });
});
