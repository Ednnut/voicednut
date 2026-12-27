'use strict';

const assert = require('node:assert/strict');
const { getOperatorProviderStatus } = require('../utils/operatorProviderApi');

async function main() {
  const status = {
    channel: 'call',
    provider: 'speko',
    stored_provider: 'speko',
    supported_providers: ['twilio', 'plivo', 'vonage', 'speko'],
    speko_ready: true,
    speko_readiness: {
      status: 'configured',
      evidence: 'configuration_only',
      live_verified: false,
      transports: { http_origin: 'https://api.example.test', websocket_origin: 'wss://api.example.test' },
    },
    providers: { call: { provider: 'speko', supported_providers: ['speko'], readiness: { speko: true } } },
  };
  const calls = [];
  const transport = {
    async get(ctx, url, options) {
      calls.push({ ctx, url, options });
      return { data: status };
    },
  };
  const headers = { 'x-admin-token': 'admin-token', 'Content-Type': 'application/json' };
  const result = await getOperatorProviderStatus(transport, 'https://api.example.test', headers);

  assert.equal(result, status);
  assert.deepEqual(calls, [{
    ctx: null,
    url: 'https://api.example.test/admin/provider',
    options: { timeout: 10000, headers },
  }]);
  console.log('✓ operator provider status client preserves the authenticated status GET');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
