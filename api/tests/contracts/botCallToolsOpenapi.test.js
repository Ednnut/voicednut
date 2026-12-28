const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot call-tool capability OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-call-tools.openapi.json'),
    'utf8',
  ));
  const appSource = fs.readFileSync(path.join(__dirname, '../../app.js'), 'utf8');

  it('documents the existing admin-protected read and provider/agent query fields', () => {
    assert.ok(appSource.includes('app.get("/admin/call-tools", requireAdminToken'));
    assert.deepEqual(contract.paths['/admin/call-tools'].get.security, [{ adminToken: [] }]);
    assert.deepEqual(contract.paths['/admin/call-tools'].get.parameters.map(({ name }) => name), ['provider', 'agent_id']);
  });

  it('covers the tool, runtime, and optional agent availability fields used by Bot setup', () => {
    const schemas = contract.components.schemas;
    assert.deepEqual(schemas.CallToolCapabilitiesResponse.required, ['success', 'provider', 'mode', 'tools']);
    assert.deepEqual(schemas.CallToolDescriptor.required, ['name', 'description', 'class', 'risk_class', 'approval_required']);
    assert.deepEqual(schemas.AgentToolAvailability.required, ['name', 'configured']);
    assert.ok(schemas.CallToolCapabilitiesResponse.properties.tool_runtime);
    assert.ok(schemas.CallToolCapabilitiesResponse.properties.agent_tools);
  });
});
