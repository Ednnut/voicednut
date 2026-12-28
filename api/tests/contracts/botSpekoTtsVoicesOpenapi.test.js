const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot SPEKO TTS voices OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-speko-tts-voices.openapi.json'),
    'utf8',
  ));
  const appSource = fs.readFileSync(path.join(__dirname, '../../app.js'), 'utf8');

  it('documents the existing admin-protected TTS voice route and nested payload', () => {
    assert.ok(appSource.includes('app.get("/admin/speko/tts/voices", requireAdminToken'));
    assert.deepEqual(contract.paths['/admin/speko/tts/voices'].get.security, [{ adminToken: [] }]);
    assert.deepEqual(contract.components.schemas.SpekoTtsVoiceResponse.required, ['success', 'voices']);
    assert.deepEqual(contract.components.schemas.SpekoTtsVoicePayload.required, ['voices']);
  });

  it('documents only the voice fields used for call setup while allowing provider additions', () => {
    const properties = contract.components.schemas.SpekoTtsVoice.properties;
    for (const field of ['id', 'name', 'vendor']) assert.ok(properties[field]);
    assert.equal(contract.components.schemas.SpekoTtsVoice.additionalProperties, true);
  });
});
