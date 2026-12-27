import type { components } from './generated/customerAgents.js';

type CustomerAgentSchemas = components['schemas'];

export type CustomerTemplateVariable = CustomerAgentSchemas['TemplateVariable'];
export type CustomerTemplateVariableInput = CustomerAgentSchemas['TemplateVariableInput'];
export type CustomerAgentConfiguration = CustomerAgentSchemas['CustomerAgentConfigurationV1'];
export type CustomerAgentConfigurationV2 = CustomerAgentSchemas['CustomerAgentConfigurationV2'];
export type CustomerAgent = CustomerAgentSchemas['CustomerAgent'];
export type CustomerAgentVersion = CustomerAgentSchemas['CustomerAgentVersion'];
export type CustomerAgentTemplateValue = string | number | boolean;
export type CustomerAgentTemplateValues = NonNullable<CustomerAgentSchemas['CustomerAgentTestCallRequest']['variables']>;
export type CustomerAgentInput = CustomerAgentSchemas['CreateCustomerAgentRequest'];
export type CustomerAgentUpdateInput = CustomerAgentSchemas['UpdateCustomerAgentRequest'];
export type CustomerAgentTemplatePreview = CustomerAgentSchemas['CustomerAgentTemplatePreview'];
export type CustomerAgentResponse = CustomerAgentSchemas['CustomerAgentResponse'];
export type CustomerAgentsResponse = CustomerAgentSchemas['CustomerAgentsResponse'];
export type CustomerAgentVersionsResponse = CustomerAgentSchemas['CustomerAgentVersionsResponse'];
export type CustomerAgentRollbackResponse = CustomerAgentSchemas['RollbackCustomerAgentResponse'];
export type CustomerAgentRollbackRequest = CustomerAgentSchemas['RollbackCustomerAgentRequest'];
export type CustomerAgentPublishResponse = CustomerAgentSchemas['PublishCustomerAgentResponse'];
export type CustomerAgentArchiveResponse = CustomerAgentSchemas['ArchiveCustomerAgentResponse'];
export type CustomerAgentTestCallRequest = CustomerAgentSchemas['CustomerAgentTestCallRequest'];
export type CustomerAgentTestCallResponse = CustomerAgentSchemas['CustomerAgentTestCallResponse'];
export type CustomerAgentPreviewRequest = CustomerAgentSchemas['CustomerAgentPreviewRequest'];
export type CustomerAgentPreviewResponse = CustomerAgentSchemas['CustomerAgentPreviewResponse'];
