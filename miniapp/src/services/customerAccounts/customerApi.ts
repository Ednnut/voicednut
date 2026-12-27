import { buildApiUrl } from '@/services/admin-dashboard/dashboardTransport';
import type { CustomerUsageResponse } from '@/contracts/customerUsage';
import type { components as CustomerReadComponents } from '@/contracts/generated/customerRead';
import type {
  CustomerMessageResponse,
  CustomerLogoutResponse,
  CustomerEmailRequest,
  CustomerLoginRequest,
  CustomerPasswordResetRequest,
  CustomerRegistrationResponse,
  CustomerRegistrationRequest,
  CustomerSessionResponse,
  CustomerTokenRequest,
  CustomerWorkspaceSwitchResponse,
} from '@/contracts/customerAuth';
import type {
  CustomerMembersResponse,
  CustomerProfileResponse,
  UpdateCustomerProfileRequest,
  UpdateCustomerProfileResponse,
} from '@/contracts/customerWorkspace';
import type {
  CustomerAgentArchiveResponse,
  CustomerAgentInput,
  CustomerAgentPreviewResponse,
  CustomerAgentPreviewRequest,
  CustomerAgentRollbackRequest,
  CustomerAgentTemplateValues,
  CustomerAgentUpdateInput,
  CustomerAgentPublishResponse,
  CustomerAgentResponse,
  CustomerAgentRollbackResponse,
  CustomerAgentsResponse,
  CustomerAgentTestCallResponse,
  CustomerAgentVersionsResponse,
} from '@/contracts/customerAgents';
export type { CustomerOrganization, CustomerUser } from '@/contracts/customerAuth';
export type { CustomerMember, CustomerProfile } from '@/contracts/customerWorkspace';
export type {
  CustomerAgent,
  CustomerAgentConfiguration,
  CustomerAgentConfigurationV2,
  CustomerAgentInput,
  CustomerAgentVersion,
  CustomerTemplateVariable,
  CustomerAgentTemplatePreview,
  CustomerAgentTemplateValues,
  CustomerTemplateVariableInput,
} from '@/contracts/customerAgents';
export type { CustomerUsage } from '@/contracts/customerUsage';

const API_BASE_URL = String(
  import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_BASE || '',
).trim().replace(/\/+$/, '');
const SESSION_KEY = 'voicednut.customer.session.v1';
const NGROK_BYPASS_HEADER = 'ngrok-skip-browser-warning';
let volatileToken: string | null = null;

export type CustomerCall = CustomerReadComponents['schemas']['CallSummary'];

export class CustomerApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'CustomerApiError';
    this.status = status;
    this.code = code;
  }
}

function readToken(): string | null {
  try {
    volatileToken = window.sessionStorage.getItem(SESSION_KEY) || volatileToken;
  } catch {
    // Use a tab-local value when browser storage is unavailable.
  }
  return volatileToken;
}

function storeToken(token: string | null): void {
  volatileToken = token;
  try {
    if (token) window.sessionStorage.setItem(SESSION_KEY, token);
    else window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // The page will still work for this tab if browser storage is unavailable.
  }
}

type RequestOptions = RequestInit & { anonymous?: boolean; acceptedStatuses?: number[] };
type ApiResponse<T> = T & { success?: boolean; error?: string; message?: string };

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { anonymous = false, acceptedStatuses = [], ...init } = options;
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (!anonymous) {
    const token = readToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }
  if (NGROK_BYPASS_HEADER) headers.set(NGROK_BYPASS_HEADER, '1');

  let response: Response;
  try {
    response = await fetch(buildApiUrl(`/api/customer${path}`, API_BASE_URL), {
      ...init,
      headers,
      cache: 'no-store',
    });
  } catch {
    throw new CustomerApiError('Could not reach the account service. Check the connection and try again.', 0, 'network_error');
  }

  let payload: ApiResponse<T> = {} as ApiResponse<T>;
  try {
    payload = await response.json() as ApiResponse<T>;
  } catch {
    // The status and a safe fallback message below still identify an invalid response.
  }
  if (!response.ok && !acceptedStatuses.includes(response.status)) {
    if (response.status === 401 && !anonymous) storeToken(null);
    throw new CustomerApiError(
      payload.message || payload.error || 'The account service could not complete this request.',
      response.status,
      payload.error || 'request_failed',
    );
  }
  return payload as T;
}

async function acceptSession<T extends { token: string }>(promise: Promise<T>): Promise<T> {
  const result = await promise;
  if (!result.token) throw new CustomerApiError('The account service returned no session token.', 502, 'session_missing');
  storeToken(result.token);
  return result;
}

export const customerApi = {
  getToken: readToken,
  clearToken: () => storeToken(null),
  register(input: CustomerRegistrationRequest) {
    return request<CustomerRegistrationResponse>('/register', {
      method: 'POST',
      anonymous: true,
      body: JSON.stringify(input),
    });
  },
  resendVerification(email: CustomerEmailRequest['email']) {
    return request<CustomerMessageResponse>('/email/verification/resend', {
      method: 'POST', anonymous: true, body: JSON.stringify({ email }),
    });
  },
  verifyEmail(token: CustomerTokenRequest['token']) {
    return acceptSession(request<CustomerSessionResponse>('/email/verify', {
      method: 'POST', anonymous: true, body: JSON.stringify({ token }),
    }));
  },
  requestPasswordReset(email: CustomerEmailRequest['email']) {
    return request<CustomerMessageResponse>('/password/forgot', {
      method: 'POST', anonymous: true, body: JSON.stringify({ email }),
    });
  },
  resetPassword(token: CustomerPasswordResetRequest['token'], password: CustomerPasswordResetRequest['password']) {
    return request<CustomerMessageResponse>('/password/reset', {
      method: 'POST', anonymous: true, body: JSON.stringify({ token, password }),
    });
  },
  login(input: CustomerLoginRequest) {
    return acceptSession(request<CustomerSessionResponse>('/login', {
      method: 'POST',
      anonymous: true,
      body: JSON.stringify(input),
    }));
  },
  async logout(): Promise<void> {
    try {
      await request<CustomerLogoutResponse>('/logout', { method: 'POST' });
    } finally {
      storeToken(null);
    }
  },
  getProfile: () => request<CustomerProfileResponse>('/me'),
  updateProfile: (display_name: string) => request<UpdateCustomerProfileResponse>('/me', {
    method: 'PATCH', body: JSON.stringify({ display_name } satisfies UpdateCustomerProfileRequest),
  }),
  getMembers: () => request<CustomerMembersResponse>('/organization/members'),
  getAgents: () => request<CustomerAgentsResponse>('/agents'),
  createAgent: (input: CustomerAgentInput) =>
    request<CustomerAgentResponse>('/agents', { method: 'POST', body: JSON.stringify(input) }),
  cloneAgent: (agentId: string) =>
    request<CustomerAgentResponse>(`/agents/${encodeURIComponent(agentId)}/clone`, {
      method: 'POST', body: JSON.stringify({}),
    }),
  updateAgent: (agentId: string, input: CustomerAgentUpdateInput, expectedVersionNumber: number) =>
    request<CustomerAgentResponse>(`/agents/${encodeURIComponent(agentId)}`, {
      method: 'PATCH',
      headers: { 'If-Match': `"customer-agent:${encodeURIComponent(agentId)}:v${expectedVersionNumber}"` },
      body: JSON.stringify(input),
    }),
  getAgentVersions: (agentId: string) =>
    request<CustomerAgentVersionsResponse>(`/agents/${encodeURIComponent(agentId)}/versions`),
  previewAgent: (agentId: string, version?: CustomerAgentPreviewRequest['version']) =>
    request<CustomerAgentPreviewResponse>(`/agents/${encodeURIComponent(agentId)}/preview`, {
      method: 'POST',
      body: JSON.stringify({ ...(Number.isSafeInteger(version) ? { version } : {}) }),
      acceptedStatuses: [422],
    }),
  rollbackAgent: (agentId: string, version: CustomerAgentRollbackRequest['version']) =>
    request<CustomerAgentRollbackResponse>(`/agents/${encodeURIComponent(agentId)}/rollback`, {
      method: 'POST', body: JSON.stringify({ version }),
    }),
  publishAgent: (agentId: string) =>
    request<CustomerAgentPublishResponse>(`/agents/${encodeURIComponent(agentId)}/publish`, {
      method: 'POST', body: JSON.stringify({}),
    }),
  archiveAgent: (agentId: string) =>
    request<CustomerAgentArchiveResponse>(`/agents/${encodeURIComponent(agentId)}`, { method: 'DELETE' }),
  startStagingTestCall: (agentId: string, number: string, idempotencyKey: string, variables: CustomerAgentTemplateValues = {}) =>
    request<CustomerAgentTestCallResponse>(
      `/agents/${encodeURIComponent(agentId)}/test-call`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ number, variables }),
      },
    ),
  getCalls: () => request<CustomerReadComponents['schemas']['CallListResponse']>('/calls'),
  getUsage: () => request<CustomerUsageResponse>('/usage'),
  switchWorkspace: (organization_id: string) => acceptSession(request<CustomerWorkspaceSwitchResponse>('/workspace/switch', {
    method: 'POST', body: JSON.stringify({ organization_id }),
  })),
};
