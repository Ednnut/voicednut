import type {
  CustomerMessageResponse,
  CustomerLogoutResponse,
  CustomerOrganization,
  CustomerRegistrationResponse,
  CustomerSessionResponse,
  CustomerUser,
  CustomerWorkspaceSwitchResponse,
  CustomerWorkspaceSwitchRequest,
} from './customerAuth.js';

const user: CustomerUser = {
  id: 'fixture-user',
  email: 'person@example.test',
  display_name: 'Ada User',
  status: 'active',
  created_at: null,
};

const organization: CustomerOrganization = {
  id: 'fixture-workspace',
  name: 'Example Workspace',
  status: 'active',
  role: 'owner',
  created_at: null,
};

export const customerAuthContractFixture = {
  user,
  organization,
  session: {
    success: true,
    token_type: 'Bearer',
    token: 'fixture-session-token',
    expires_in: 3600,
    expires_at: 1_800_000_000,
    user,
    organization,
    memberships: [organization],
    request_id: null,
  } satisfies CustomerSessionResponse,
  registration: {
    success: true,
    verification_required: true,
    message: 'Verification requested.',
    request_id: null,
  } satisfies CustomerRegistrationResponse,
  message: {
    success: true,
    message: 'Request accepted.',
    request_id: null,
  } satisfies CustomerMessageResponse,
  logout: { success: true, revoked: true, request_id: null } satisfies CustomerLogoutResponse,
  workspaceSwitch: {
    success: true, token_type: 'Bearer', token: 'fixture-session-token', expires_in: 3600,
    expires_at: 1_800_000_000, organization, request_id: null,
  } satisfies CustomerWorkspaceSwitchResponse,
  workspaceSwitchRequest: { organization_id: 'fixture-workspace' } satisfies CustomerWorkspaceSwitchRequest,
};
