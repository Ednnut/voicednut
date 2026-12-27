import type {
  AddCustomerMemberRequest,
  AddCustomerMemberResponse,
  CustomerMembersResponse,
  CustomerProfileResponse,
  UpdateCustomerProfileRequest,
  UpdateCustomerProfileResponse,
} from './customerWorkspace.js';

const user = { id: 'fixture-user', email: 'person@example.test', display_name: 'Ada User', status: 'active', created_at: null };
const organization = { id: 'fixture-workspace', name: 'Example Workspace', status: 'active', role: 'owner' as const, created_at: null };

export const customerWorkspaceContractFixture = {
  profile: {
    success: true,
    user,
    organization,
    memberships: [organization],
    features: { staging_test_calls_available: false },
    request_id: null,
  } satisfies CustomerProfileResponse,
  members: {
    success: true,
    members: [{ ...user, role: 'owner' as const, created_at: '2026-01-01T00:00:00.000Z' }],
    request_id: null,
  } satisfies CustomerMembersResponse,
  addMemberRequest: { email: 'new-member@example.test' } satisfies AddCustomerMemberRequest,
  addMemberResponse: {
    success: true,
    member: { id: 'fixture-new-member', email: 'new-member@example.test', display_name: 'New Member', status: 'active', role: 'member' },
    request_id: null,
  } satisfies AddCustomerMemberResponse,
  updateRequest: { display_name: 'Ada Lovelace' } satisfies UpdateCustomerProfileRequest,
  updateResponse: { success: true, user, request_id: null } satisfies UpdateCustomerProfileResponse,
};
