'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('operator provider OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/operator-provider.openapi.json'),
    'utf8',
  ));

  it('documents only the authenticated provider status read used by the Bot', () => {
    const operation = contract.paths['/admin/provider'].get;
    assert.equal(operation.operationId, 'getOperatorProviderStatus');
    assert.deepEqual(operation.security, [{ AdminToken: [] }]);
    assert.equal(contract.components.securitySchemes.AdminToken.name, 'x-admin-token');
    assert.equal(operation.responses['200'].content['application/json'].schema.$ref,
      '#/components/schemas/OperatorProviderStatusResponse');
  });

  it('guards provider names and the distinction between configured and live-verified SPEKO status', () => {
    const response = contract.components.schemas.OperatorProviderStatusResponse;
    assert.equal(response.properties.provider.type, 'string');
    assert.equal(response.properties.supported_providers.items.type, 'string');
    assert.equal(response.properties.speko_readiness.$ref, '#/components/schemas/SpekoReadiness');
    assert.equal(contract.components.schemas.SpekoReadiness.properties.live_verified.const, false);
    assert.equal(response.properties.providers.$ref, '#/components/schemas/ProviderChannels');
  });
});
