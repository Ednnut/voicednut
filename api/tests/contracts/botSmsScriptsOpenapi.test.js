const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot SMS Script OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-sms-scripts.openapi.json'),
    'utf8',
  ));

  it('documents the existing list, detail, and CRUD routes', () => {
    assert.deepEqual(Object.keys(contract.paths), ['/api/sms/scripts', '/api/sms/scripts/{scriptName}']);
    assert.deepEqual(Object.keys(contract.paths['/api/sms/scripts']), ['get', 'post']);
    assert.deepEqual(Object.keys(contract.paths['/api/sms/scripts/{scriptName}']), ['parameters', 'get', 'put', 'delete']);
    assert.equal(contract.paths['/api/sms/scripts'].get.operationId, 'listSmsScripts');
    assert.equal(contract.paths['/api/sms/scripts/{scriptName}'].get.operationId, 'getSmsScript');
    assert.equal(contract.components.securitySchemes.adminToken.name, 'x-admin-token');
    for (const operation of [
      contract.paths['/api/sms/scripts'].post,
      contract.paths['/api/sms/scripts/{scriptName}'].put,
      contract.paths['/api/sms/scripts/{scriptName}'].delete,
    ]) {
      assert.deepEqual(operation.security, [{ adminToken: [] }]);
      assert.equal(operation['x-required-admin-scope'], 'admin:sms-scripts:manage');
    }
  });

  it('preserves Bot-consumed response fields and existing create/update request shapes', () => {
    const schemas = contract.components.schemas;
    assert.deepEqual(schemas.SmsScriptListResponse.required,
      ['success', 'scripts', 'builtin', 'available_scripts', 'script_count']);
    assert.deepEqual(schemas.SmsScriptDetailResponse.required,
      ['success', 'script', 'script_name', 'original_script']);
    assert.deepEqual(schemas.SmsScriptResponse.required, ['success', 'script']);
    assert.deepEqual(schemas.DeleteSmsScriptResponse.required, ['success']);
    assert.deepEqual(schemas.CreateSmsScriptRequest.required, ['name', 'content']);
    assert.equal(schemas.UpdateSmsScriptRequest.minProperties, 1);
    assert.equal(schemas.SmsScript.additionalProperties, true);
  });
});
