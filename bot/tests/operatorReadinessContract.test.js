'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const contractPath = path.join(__dirname, '../../api/contracts/operator-readiness.openapi.json');
const contract = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
const response = contract.components.schemas.ReadinessResponse;
const services = contract.components.schemas.ReadinessServices.properties;

assert.equal(contract.paths['/ready'].get.operationId, 'getOperatorReadiness');
assert.equal(contract.paths['/ready'].get.security[0].AdminToken.length, 0);
assert.equal(contract.paths['/admin/speko/webhook-inbox'].get.operationId, 'listOperatorSpekoWebhookInbox');
assert.equal(contract.paths['/admin/call-jobs/dlq/summary'].get.operationId, 'listOperatorCallJobDlqSummaries');
assert.equal(contract.components.securitySchemes.AdminToken.name, 'x-admin-token');

const inbox = contract.components.schemas.SpekoWebhookInboxRow.properties;
['event_id', 'event_type', 'status', 'attempts', 'safe_error_code', 'replay_eligible', 'replay_action'].forEach((field) => {
  assert.ok(inbox[field], `Bot inbox consumer field ${field} must remain documented`);
});
const dlq = contract.components.schemas.CallJobDlqSummary.properties;
['job_id', 'job_type', 'attempts', 'dead_letter_reason', 'status'].forEach((field) => {
  assert.ok(dlq[field], `Bot DLQ consumer field ${field} must remain documented`);
});

const botReadinessFields = [
  'status',
  'timestamp',
  'active_calls',
  'adaptation_engine',
  'inbound_defaults',
  'inbound_env_defaults',
  'services',
  'system_health',
];
botReadinessFields.forEach((field) => {
  assert.ok(response.properties[field], `Bot readiness field ${field} must remain documented`);
});

const botServiceFields = [
  'database',
  'webhook_service',
  'call_jobs',
  'notification_system',
  'provider_failover',
];
botServiceFields.forEach((field) => {
  assert.ok(services[field], `Bot readiness service ${field} must remain documented`);
});

assert.equal(services.database.properties.connected.type, 'boolean');
assert.equal(services.webhook_service.properties.status.type, 'string');
assert.equal(services.call_jobs.properties.pending.type, 'integer');
assert.equal(services.call_jobs.properties.running.type, 'integer');
assert.equal(services.call_jobs.properties.open_dead_letters.type, 'integer');
assert.equal(services.notification_system.properties.success_rate.type, 'string');
assert.ok(services.provider_failover.additionalProperties.properties.circuit_state.enum.includes('half_open'));

console.log('✅ Bot status read fields match the operator OpenAPI contract');
