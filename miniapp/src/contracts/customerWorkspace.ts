import type { components } from './generated/customerWorkspace.js';

type CustomerWorkspaceSchemas = components['schemas'];

export type CustomerProfile = Omit<CustomerWorkspaceSchemas['CustomerProfileResponse'], 'success' | 'request_id'>;
export type CustomerMember = CustomerWorkspaceSchemas['CustomerMember'];
export type AddedCustomerMember = CustomerWorkspaceSchemas['AddedCustomerMember'];
export type CustomerProfileResponse = CustomerWorkspaceSchemas['CustomerProfileResponse'];
export type CustomerMembersResponse = CustomerWorkspaceSchemas['CustomerMembersResponse'];
export type AddCustomerMemberRequest = CustomerWorkspaceSchemas['AddCustomerMemberRequest'];
export type AddCustomerMemberResponse = CustomerWorkspaceSchemas['AddCustomerMemberResponse'];
export type UpdateCustomerProfileRequest = CustomerWorkspaceSchemas['UpdateCustomerProfileRequest'];
export type UpdateCustomerProfileResponse = CustomerWorkspaceSchemas['UpdateCustomerProfileResponse'];
