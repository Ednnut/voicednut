const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot email templates OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-email-templates.openapi.json'),
    'utf8',
  ));

  it('documents the existing authenticated list, detail, and CRUD routes', () => {
    assert.deepEqual(Object.keys(contract.paths), ['/email/templates', '/email/templates/{id}']);
    assert.deepEqual(Object.keys(contract.paths['/email/templates']), ['get', 'post']);
    assert.deepEqual(Object.keys(contract.paths['/email/templates/{id}']), ['parameters', 'get', 'put', 'delete']);
    assert.equal(contract.components.securitySchemes.ApiHmac.name, 'x-api-signature');
    assert.equal(contract.components.securitySchemes.ApiHmacTimestamp.name, 'x-api-timestamp');
    assert.equal(contract.components.securitySchemes.adminToken.name, 'x-admin-token');
    for (const operation of Object.values(contract.paths['/email/templates/{id}']).filter((entry) => entry.operationId)) {
      assert.deepEqual(operation.security, [
        { ApiHmac: [], ApiHmacTimestamp: [] },
        { adminToken: [] },
      ]);
    }
  });

  it('preserves Bot-consumed response fields and template write inputs', () => {
    const schemas = contract.components.schemas;
    assert.deepEqual(schemas.EmailTemplateListResponse.required, ['success', 'templates']);
    assert.deepEqual(schemas.EmailTemplateResponse.required, ['success', 'template']);
    assert.deepEqual(schemas.DeleteEmailTemplateResponse.required, ['success']);
    assert.deepEqual(schemas.CreateEmailTemplateRequest.required, ['template_id', 'subject']);
    assert.deepEqual(schemas.CreateEmailTemplateRequest.anyOf, [{ required: ['html'] }, { required: ['text'] }]);
    assert.equal(schemas.UpdateEmailTemplateRequest.minProperties, 1);
  });
});
