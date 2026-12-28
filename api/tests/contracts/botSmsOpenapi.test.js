'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const contract = require('../../contracts/bot-sms.openapi.json');
const { app } = require('../../app');

describe('Bot SMS OpenAPI contract', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'bot-sms');

  it('documents each existing authenticated SMS read route and its bounds', () => {
    const expected = [
      ['/api/sms/conversation/:phone', '/api/sms/conversation/{phone}'],
      ['/api/sms/status/:messageSid', '/api/sms/status/{messageSid}'],
      ['/api/sms/messages/recent', '/api/sms/messages/recent'],
      ['/api/sms/messages/conversation/:phone', '/api/sms/messages/conversation/{phone}'],
      ['/api/sms/bulk/status', '/api/sms/bulk/status'],
      ['/api/sms/stats', '/api/sms/stats'],
      ['/api/sms/database-stats', '/api/sms/database-stats'],
    ];
    const stack = app._router?.stack || app.router?.stack || [];
    for (const [expressPath, contractPath] of expected) {
      const route = stack.find((layer) => layer.route?.path === expressPath && layer.route.methods?.get)?.route;
      assert.ok(route, `existing GET ${expressPath} route must remain registered`);
      assert.equal(route.stack[0]?.handle?.name, 'requireOutboundAuthorization');
      assert.deepEqual(contract.paths[contractPath].get.security, [
        { apiHmacTimestamp: [], apiHmacSignature: [] },
        { adminToken: [] },
      ]);
    }
    assert.equal(contract.components.securitySchemes.apiHmacTimestamp.name, 'x-api-timestamp');
    assert.equal(contract.components.securitySchemes.apiHmacSignature.name, 'x-api-signature');
    assert.equal(contract.components.securitySchemes.adminToken.name, 'x-admin-token');
    assert.deepEqual(contract.paths['/api/sms/bulk/status'].get.parameters.map((parameter) => parameter.name), ['limit', 'hours']);
  });

  it('validates the response fields consumed by the Bot without rejecting API extensions', () => {
    const samples = [
      ['ActiveSmsConversationResponse', { success: true, conversation: null }],
      ['ActiveSmsConversationResponse', { success: true, conversation: { phone: '+15551234567', messages: [{ role: 'user', content: 'hello', timestamp: '2026-12-28T00:00:00.000Z' }], created_at: '2026-12-28T00:00:00.000Z', last_activity: '2026-12-28T00:01:00.000Z' } }],
      ['SmsStatusResponse', { success: true, message: { message_sid: 'SM1', direction: 'outbound', to_number: '+15551234567', status: 'delivered' } }],
      ['RecentSmsResponse', { success: true, messages: [], count: 0, limit: 10, offset: 0 }],
      ['SmsConversationResponse', { success: true, phone: '+15551234567', messages: [], message_count: 0 }],
      ['BulkSmsStatusResponse', { success: true, summary: { totalOperations: 0, totalRecipients: 0, totalSuccessful: 0, totalFailed: 0, successRate: 0 }, operations: [], time_period_hours: 24 }],
      ['SmsStatsResponse', { success: true, statistics: { active_conversations: 0, scheduled_messages: 0, message_queue_size: 0 }, active_conversations: [], provider_circuit_health: {}, reconcile: {}, sms_service_enabled: true }],
      ['SmsDatabaseStatsResponse', { success: true, total_messages: 0, sent_messages: 0, received_messages: 0, delivered_count: 0, failed_count: 0, pending_count: 0, bulk_operations: 0, recent_messages: [], recent_bulk_operations: [], status_breakdown: [], direction_breakdown: [], time_period_hours: 24, success_rate: 0 }],
    ];
    for (const [schemaName, sample] of samples) {
      assert.equal(ajv.getSchema(`bot-sms#/components/schemas/${schemaName}`)(sample), true, `${schemaName} sample should validate`);
    }
  });
});
