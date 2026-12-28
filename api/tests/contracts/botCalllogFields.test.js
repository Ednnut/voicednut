const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot call-log disposition contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-calllog.openapi.json'),
    'utf8',
  ));
  const appSource = fs.readFileSync(path.join(__dirname, '../../app.js'), 'utf8');

  it('documents the nullable disposition fields normalized for API responses', () => {
    const properties = contract.components.schemas.CallLogRecord.properties;
    for (const field of [
      'call_disposition',
      'call_disposition_label',
      'call_disposition_source',
      'call_disposition_updated_at',
    ]) {
      assert.deepEqual(properties[field].type, ['string', 'null']);
      assert.ok(appSource.includes(field), `Expected API normalization for ${field}`);
    }
  });
});
