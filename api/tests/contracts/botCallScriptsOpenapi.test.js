const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot call scripts OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-call-scripts.openapi.json'),
    'utf8',
  ));
  const appSource = fs.readFileSync(path.join(__dirname, '../../app.js'), 'utf8');

  it('documents the existing admin-token list and detail routes', () => {
    for (const route of ['/api/call-scripts', '/api/call-scripts/{id}']) {
      const expressPath = route.replace('{id}', ':id');
      assert.ok(appSource.includes(`app.get("${expressPath}", requireAdminToken`));
      assert.deepEqual(contract.paths[route].get.security, [{ adminToken: [] }]);
    }
    assert.deepEqual(contract.components.schemas.CallScriptListResponse.required, ['success', 'scripts']);
    assert.deepEqual(contract.components.schemas.CallScriptDetailResponse.required, ['success', 'script']);
  });

  it('covers fields used for script selection and call configuration', () => {
    const listProperties = contract.components.schemas.CallScriptListItem.properties;
    const detailProperties = contract.components.schemas.CallScriptDetail.properties;
    for (const field of ['id', 'name', 'flow_type', 'flow_types']) assert.ok(listProperties[field]);
    for (const field of ['first_message', 'prompt', 'persona_config', 'business_id', 'voice_model', 'speko_agent_id', 'speko_agent_version']) assert.ok(detailProperties[field]);
    assert.equal(contract.paths['/api/call-scripts/{id}'].get.parameters[0].schema.type, 'number');
  });
});
