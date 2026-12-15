import { buildApiUrl } from '@/services/admin-dashboard/dashboardTransport';

const API_BASE_URL = String(
  import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_BASE || '',
).trim().replace(/\/+$/, '');
const SESSION_KEY = 'voicednut.customer.session.v1';
const NGROK_BYPASS_HEADER = 'ngrok-skip-browser-warning';
let volatileToken: string | null = null;

export type CustomerOrganization = {
  id: string;
  name: string;
  status: string;
  role: 'owner' | 'member' | null;
  created_at?: string | null;
};

export type CustomerUser = {
  id: string;
  email: string;
  display_name: string;
  status: string;
  created_at?: string | null;
};

export type CustomerAgentConfiguration = {
  schema_version: 1;
  identity: { name: string | null; description: string | null };
  context: { business_id: string | null };
  instructions: { system_prompt: string | null; greeting: string | null };
  objectives: { tags: string[]; profile: string | null };
  voice: { model_preference: string | null };
  workflows: {
    digit_capture: {
      supported: boolean | null;
      requires_otp: boolean;
      expected_length: number | null;
      allow_terminator: boolean;
      terminator_char: string | null;
    };
    payment: {
      supported: boolean | null;
      enabled: boolean;
      connector: string | null;
      amount: string | null;
      currency: string | null;
      description: string | null;
      policy: unknown;
      messages: {
        start: string | null;
        success: string | null;
        failure: string | null;
        retry: string | null;
      };
    };
  };
};

export type CustomerAgent = {
  id: string;
  name: string;
  description?: string | null;
  system_prompt: string;
  first_message: string;
  status: string;
  version_number?: number;
  created_at?: string | null;
  updated_at?: string | null;
  published_version_number?: number | null;
  published_at?: string | null;
  has_unpublished_changes?: boolean | number;
  agent_configuration?: CustomerAgentConfiguration;
};

export type CustomerAgentVersion = Omit<Pick<
  CustomerAgent,
  'name' | 'description' | 'system_prompt' | 'first_message' | 'version_number' | 'created_at'
>, 'version_number'> & {
  id: string;
  version_number: number;
  created_by: string;
  rollback_of_version?: number | null;
  published_at?: string | null;
  is_published?: boolean | number;
  agent_configuration?: CustomerAgentConfiguration;
};

export type CustomerAgentInput = Pick<CustomerAgent, 'name' | 'system_prompt' | 'first_message'> & {
  description?: string;
};

export type CustomerCall = {
  call_sid: string;
  phone_number: string;
  status: string;
  direction?: string | null;
  created_at?: string | null;
  duration?: number | null;
  call_summary?: string | null;
  agent_name?: string | null;
};

export type CustomerProfile = {
  user: CustomerUser;
  organization: CustomerOrganization;
  memberships: CustomerOrganization[];
  features?: {
    staging_test_calls_available: boolean;
  };
};

export type CustomerMember = CustomerUser & { role: 'owner' | 'member' };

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

type RequestOptions = RequestInit & { anonymous?: boolean };
type ApiResponse<T> = T & { success?: boolean; error?: string; message?: string };

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { anonymous = false, ...init } = options;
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
  if (!response.ok) {
    if (response.status === 401 && !anonymous) storeToken(null);
    throw new CustomerApiError(
      payload.message || payload.error || 'The account service could not complete this request.',
      response.status,
      payload.error || 'request_failed',
    );
  }
  return payload as T;
}

type SessionResponse = {
  token: string;
  expires_at: number;
  user: CustomerUser;
  organization: CustomerOrganization;
  memberships?: CustomerOrganization[];
};

type RegistrationResponse = {
  success: boolean;
  verification_required: boolean;
  message: string;
};

async function acceptSession(promise: Promise<SessionResponse>): Promise<SessionResponse> {
  const result = await promise;
  if (!result.token) throw new CustomerApiError('The account service returned no session token.', 502, 'session_missing');
  storeToken(result.token);
  return result;
}

export const customerApi = {
  getToken: readToken,
  clearToken: () => storeToken(null),
  register(input: { email: string; password: string; display_name: string; organization_name: string }) {
    return request<RegistrationResponse>('/register', {
      method: 'POST',
      anonymous: true,
      body: JSON.stringify(input),
    });
  },
  resendVerification(email: string) {
    return request<{ success: boolean; message: string }>('/email/verification/resend', {
      method: 'POST', anonymous: true, body: JSON.stringify({ email }),
    });
  },
  verifyEmail(token: string) {
    return acceptSession(request<SessionResponse>('/email/verify', {
      method: 'POST', anonymous: true, body: JSON.stringify({ token }),
    }));
  },
  requestPasswordReset(email: string) {
    return request<{ success: boolean; message: string }>('/password/forgot', {
      method: 'POST', anonymous: true, body: JSON.stringify({ email }),
    });
  },
  resetPassword(token: string, password: string) {
    return request<{ success: boolean; message: string }>('/password/reset', {
      method: 'POST', anonymous: true, body: JSON.stringify({ token, password }),
    });
  },
  login(input: { email: string; password: string; organization_id?: string }) {
    return acceptSession(request<SessionResponse>('/login', {
      method: 'POST',
      anonymous: true,
      body: JSON.stringify(input),
    }));
  },
  async logout(): Promise<void> {
    try {
      await request('/logout', { method: 'POST' });
    } finally {
      storeToken(null);
    }
  },
  getProfile: () => request<CustomerProfile>('/me'),
  updateProfile: (display_name: string) => request<{ user: CustomerUser }>('/me', {
    method: 'PATCH', body: JSON.stringify({ display_name }),
  }),
  getMembers: () => request<{ members: CustomerMember[] }>('/organization/members'),
  getAgents: () => request<{ agents: CustomerAgent[] }>('/agents'),
  createAgent: (input: CustomerAgentInput) =>
    request<{ agent: CustomerAgent }>('/agents', { method: 'POST', body: JSON.stringify(input) }),
  updateAgent: (agentId: string, input: Partial<CustomerAgentInput>, expectedVersionNumber: number) =>
    request<{ agent: CustomerAgent }>(`/agents/${encodeURIComponent(agentId)}`, {
      method: 'PATCH',
      headers: { 'If-Match': `"customer-agent:${encodeURIComponent(agentId)}:v${expectedVersionNumber}"` },
      body: JSON.stringify(input),
    }),
  getAgentVersions: (agentId: string) =>
    request<{ versions: CustomerAgentVersion[] }>(`/agents/${encodeURIComponent(agentId)}/versions`),
  rollbackAgent: (agentId: string, version: number) =>
    request<{ agent: CustomerAgent; rolled_back_from_version: number }>(`/agents/${encodeURIComponent(agentId)}/rollback`, {
      method: 'POST', body: JSON.stringify({ version }),
    }),
  publishAgent: (agentId: string) =>
    request<{ agent: CustomerAgent; published_version_id: string }>(`/agents/${encodeURIComponent(agentId)}/publish`, {
      method: 'POST', body: JSON.stringify({}),
    }),
  archiveAgent: (agentId: string) =>
    request<{ archived: boolean }>(`/agents/${encodeURIComponent(agentId)}`, { method: 'DELETE' }),
  startStagingTestCall: (agentId: string, number: string, idempotencyKey: string) =>
    request<{ call: { call_sid: string; status: string; provider: string }; replayed?: boolean }>(
      `/agents/${encodeURIComponent(agentId)}/test-call`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ number }),
      },
    ),
  getCalls: () => request<{ calls: CustomerCall[] }>('/calls'),
  getUsage: () => request<{ usage: { total_calls: number; completed_calls: number; total_duration_seconds: number } }>('/usage'),
  switchWorkspace: (organization_id: string) => acceptSession(request<SessionResponse>('/workspace/switch', {
    method: 'POST', body: JSON.stringify({ organization_id }),
  })),
};
