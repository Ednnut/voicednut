const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot SPEKO agent catalog OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-speko-agent-catalog.openapi.json'),
    'utf8',
  ));
  const appSource = fs.readFileSync(path.join(__dirname, '../../app.js'), 'utf8');

  it('documents the existing administrator-protected catalog route', () => {
    assert.ok(appSource.includes('app.get("/admin/speko/agents", requireAdminToken'));
    assert.deepEqual(contract.paths['/admin/speko/agents'].get.security, [{ adminToken: [] }]);
    assert.deepEqual(contract.components.schemas.SpekoAgentCatalogResponse.required, [
      'success', 'agents', 'default_agent_id',
    ]);
  });

  it('covers the agent identity fields consumed by Bot call setup', () => {
    assert.ok(contract.components.schemas.SpekoAgent.properties.id);
    assert.ok(contract.components.schemas.SpekoAgent.properties.name);
    assert.equal(contract.components.schemas.SpekoAgentCatalogResponse.properties.default_agent_id.type[1], 'null');
  });
});
