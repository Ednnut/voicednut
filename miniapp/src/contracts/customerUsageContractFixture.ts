import type { CustomerUsage } from './customerUsage.js';

// This compile-time fixture ensures the Mini App's usage client type can
// represent the public OpenAPI response fields used by customer views.
export const customerUsageContractFixture: CustomerUsage = {
  total_calls: 2,
  completed_calls: 1,
  total_duration_seconds: 45.5,
  by_agent_version: [{
    agent_id: 'agent-1',
    agent_name: 'Support',
    agent_version_id: 'version-2',
    version_number: 2,
    total_calls: 2,
    completed_calls: 1,
    total_duration_seconds: 45.5,
  }],
};
