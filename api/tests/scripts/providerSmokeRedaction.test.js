'use strict';

const assert = require('node:assert/strict');
const { createRunner, redactError, formatFatalError } = require('../../scripts/provider-smoke');

describe('provider smoke error redaction', () => {
  const secretMessage = 'request failed for +15551234567 with Authorization: Bearer live-secret-value';

  it('replaces raw per-check provider messages with a stable safe code', async () => {
    const runner = createRunner();
    const output = [];
    const originalLog = console.log;
    console.log = (...args) => output.push(args.join(' '));
    try {
      await runner.runCheck('provider.auth', async () => { throw new Error(secretMessage); }, { mode: 'live' });
      const report = runner.printReport();
      assert.equal(report.checks[0].error, 'provider_check_failed');
    } finally {
      console.log = originalLog;
    }
    assert.equal(output.join('\n').includes(secretMessage), false);
    assert.equal(output.join('\n').includes('live-secret-value'), false);
    assert.equal(output.join('\n').includes('+15551234567'), false);
  });

  it('keeps only known stable codes in the top-level fatal error path', () => {
    const rawError = Object.assign(new Error(secretMessage), { code: 'live-secret-value' });
    assert.equal(redactError(rawError), 'provider_check_failed');
    assert.equal(formatFatalError(rawError), 'Provider smoke runner failed: provider_check_failed');
    assert.equal(redactError(Object.assign(new Error(secretMessage), { code: 'smoke_timeout' })), 'smoke_timeout');
  });
});
