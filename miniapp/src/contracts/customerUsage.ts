import type { components } from './generated/customerRead.js';

type CustomerReadSchemas = components['schemas'];

export type CustomerAgentVersionUsage = CustomerReadSchemas['AgentVersionUsage'];
export type CustomerUsage = CustomerReadSchemas['WorkspaceUsage'];
export type CustomerUsageResponse = CustomerReadSchemas['UsageResponse'];
