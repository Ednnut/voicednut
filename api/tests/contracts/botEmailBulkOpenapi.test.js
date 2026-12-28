const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('Bot bulk email OpenAPI contract', () => {
  const contract = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../contracts/bot-email-bulk.openapi.json'),
    'utf8',
  ));
  const appSource = fs.readFileSync(path.join(__dirname, '../../app.js'), 'utf8');

  it('documents the existing outbound-authorized read routes and effective query bounds', () => {
    assert.deepEqual(Object.keys(contract.paths), ['/email/bulk/{jobId}', '/email/bulk/history', '/email/bulk/stats']);
    for (const route of Object.keys(contract.paths)) {
      const expressPath = route.replace(/\{([^}]+)\}/g, ':$1');
      assert.ok(appSource.includes(`app.get("${expressPath}", requireOutboundAuthorization`), `Expected outbound-authorized route ${expressPath}`);
      assert.deepEqual(contract.paths[route].get.security, [
        { ApiHmac: [], ApiHmacTimestamp: [] },
        { adminToken: [] },
      ]);
    }
    assert.ok(
      appSource.indexOf('app.get("/email/bulk/history"') < appSource.indexOf('app.get("/email/bulk/:jobId"')
        && appSource.indexOf('app.get("/email/bulk/stats"') < appSource.indexOf('app.get("/email/bulk/:jobId"'),
      'Static bulk email reads must be registered before the parameterized job route',
    );
    assert.deepEqual(contract.paths['/email/bulk/history'].get.parameters.map(({ name }) => name), ['limit', 'offset']);
    assert.equal(contract.paths['/email/bulk/history'].get.parameters[0].schema.maximum, 50);
    assert.deepEqual(contract.paths['/email/bulk/stats'].get.parameters.map(({ name }) => name), ['hours']);
    assert.equal(contract.paths['/email/bulk/stats'].get.parameters[0].schema.maximum, 720);
    assert.equal(contract.paths['/email/bulk/{jobId}'].get.parameters[0].schema.maxLength, 128);
    assert.deepEqual(contract.components.schemas.BulkEmailJobResponse.required, ['success', 'job']);
  });

  it('preserves the Bot-used response envelope and database-derived fields', () => {
    const schemas = contract.components.schemas;
    assert.deepEqual(schemas.BulkEmailHistoryResponse.required, ['success', 'jobs', 'limit', 'offset']);
    assert.deepEqual(schemas.BulkEmailStatsResponse.required, ['success', 'stats', 'hours']);
    for (const field of ['job_id', 'status', 'total', 'sent', 'created_at']) {
      assert.ok(schemas.BulkEmailJob.properties[field]);
    }
    for (const field of ['total_jobs', 'total_recipients', 'sent', 'failed', 'delivered', 'bounced', 'complained', 'suppressed']) {
      assert.ok(schemas.BulkEmailStats.properties[field]);
    }
    assert.equal(schemas.BulkEmailJob.additionalProperties, true);
    assert.equal(schemas.BulkEmailStats.additionalProperties, true);
  });
});
