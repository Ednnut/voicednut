import type {
  CustomerAgent,
  CustomerAgentInput,
  CustomerAgentPreviewResponse,
  CustomerAgentVersion,
  CustomerAgentVersionsResponse,
  CustomerAgentResponse,
} from './customerAgents.js';

const configuration: CustomerAgent['agent_configuration'] = {
  schema_version: 1,
  identity: { name: 'Reception', description: null },
  context: { business_id: null },
  instructions: { system_prompt: 'Help callers', greeting: 'Hello' },
  objectives: { tags: [], profile: null },
  voice: { model_preference: null },
  workflows: {
    digit_capture: { supported: null, requires_otp: false, expected_length: null, allow_terminator: false, terminator_char: null },
    payment: { supported: null, enabled: false, connector: null, amount: null, currency: null, description: null, policy: null, messages: { start: null, success: null, failure: null, retry: null } },
  },
};

const agent: CustomerAgent = {
  id: 'fixture-agent', organization_id: 'fixture-workspace', name: 'Reception', description: null,
  system_prompt: 'Help callers', first_message: 'Hello', status: 'active', created_by: 'fixture-user',
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', version_number: 1,
  published_version_number: null, published_at: null, has_unpublished_changes: 1,
  template_variables: [{ name: 'customer_name', type: 'string', description: 'Caller name', required: false, source: 'runtime' }],
  agent_configuration: configuration, agent_configuration_v2: null,
};

const version: CustomerAgentVersion = {
  id: 'fixture-agent-version', version_number: 1, name: 'Reception', description: null,
  system_prompt: 'Help callers', first_message: 'Hello', created_by: 'fixture-user',
  created_at: '2026-01-01T00:00:00.000Z', rollback_of_version: null, published_at: null, is_published: 0,
  template_variables: agent.template_variables, knowledge_bases: [], agent_configuration: configuration, agent_configuration_v2: null,
};

export const customerAgentsContractFixture = {
  agentResponse: { success: true, agent, request_id: null } satisfies CustomerAgentResponse,
  versionsResponse: { success: true, versions: [version], request_id: null } satisfies CustomerAgentVersionsResponse,
  createRequest: { name: 'Reception', system_prompt: 'Help callers', first_message: 'Hello', template_variables: [{ name: 'customer_name', type: 'string', required: false }] } satisfies CustomerAgentInput,
  previewResponse: {
    success: true,
    preview: {
      agent_id: 'fixture-agent', version_id: 'fixture-agent-version', version_number: 1, valid: true,
      system_prompt: 'Help Ari', first_message: 'Hello Ari', issues: [],
      resolved_variable_names: ['customer_name'], unresolved_secret_references: [],
    },
    request_id: null,
  } satisfies CustomerAgentPreviewResponse,
};
