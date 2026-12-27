import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  customerApi,
  CustomerAgent,
  CustomerAgentVersion,
  CustomerApiError,
  CustomerAgentInput,
  CustomerCall,
  CustomerMember,
  CustomerProfile,
  CustomerUsage,
  CustomerAgentTemplatePreview,
  CustomerAgentTemplateValues,
} from '@/services/customerAccounts/customerApi';
import {
  CustomerAuthenticationPage,
  CustomerAuthFields,
  CustomerRecoveryPage,
  CustomerRecoveryRoute,
} from './CustomerAuthPages';
import { CustomerAgentsSection } from './CustomerAgentsSection';
import './CustomerWorkspacePage.css';

type PendingTestCall = {
  agentId: string;
  number: string;
  idempotencyKey: string;
  variables: CustomerAgentTemplateValues;
};

type CustomerSection = 'overview' | 'agents' | 'calls' | 'settings';

const CUSTOMER_SECTION_ROUTES: { section: CustomerSection; label: string; path: string }[] = [
  { section: 'overview', label: 'Overview', path: '/customer' },
  { section: 'agents', label: 'Agents', path: '/customer/agents' },
  { section: 'calls', label: 'Calls', path: '/customer/calls' },
  { section: 'settings', label: 'Settings', path: '/customer/settings' },
];

const PENDING_TEST_CALL_KEY = 'voicednut.customer.pending-test-call.v1';

function pendingTestCallStorageKey(userId: string, organizationId: string): string {
  return `${PENDING_TEST_CALL_KEY}:${encodeURIComponent(userId)}:${encodeURIComponent(organizationId)}`;
}

function readPendingTestCall(storageKey: string): PendingTestCall | null {
  try {
    const value = window.sessionStorage.getItem(storageKey);
    const parsed = value ? JSON.parse(value) as Partial<PendingTestCall> & { variables?: unknown } : null;
    if (!parsed || typeof parsed.agentId !== 'string' || typeof parsed.number !== 'string' || typeof parsed.idempotencyKey !== 'string') return null;
    if (parsed.variables === undefined) return { ...parsed, variables: {} } as PendingTestCall;
    if (!parsed.variables || typeof parsed.variables !== 'object' || Array.isArray(parsed.variables)) return null;
    const entries = Object.entries(parsed.variables as Record<string, unknown>);
    if (entries.length > 50 || entries.some(([, entry]) => typeof entry !== 'string' && typeof entry !== 'number' && typeof entry !== 'boolean')) return null;
    return { ...parsed, variables: Object.fromEntries(entries) as CustomerAgentTemplateValues } as PendingTestCall;
  } catch {
    return null;
  }
}

function readWorkspacePendingTestCall(userId: string, organizationId: string, agentIds: string[]): PendingTestCall | null {
  const scopedKey = pendingTestCallStorageKey(userId, organizationId);
  const scoped = readPendingTestCall(scopedKey);
  if (scoped) return scoped;
  const legacy = readPendingTestCall(PENDING_TEST_CALL_KEY);
  if (!legacy || !agentIds.includes(legacy.agentId)) return null;
  try {
    window.sessionStorage.setItem(scopedKey, JSON.stringify(legacy));
    window.sessionStorage.removeItem(PENDING_TEST_CALL_KEY);
  } catch {
    // Keep the original key and in-memory attempt so an upgrade does not silently replace its idempotency request.
  }
  return legacy;
}

function createIdempotencyKey(): string {
  if (window.crypto.randomUUID) return window.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function formatDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

function formatDuration(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds || 0));
  const minutes = Math.floor(safeSeconds / 60);
  const remainingSeconds = safeSeconds % 60;
  return minutes > 0 ? `${minutes}m ${remainingSeconds}s` : `${remainingSeconds}s`;
}

function errorMessage(error: unknown): string {
  if (error instanceof CustomerApiError) return error.message;
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export function CustomerWorkspacePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const routePath = location.pathname.replace(/\/+$/, '') || '/customer';
  const activeSection = CUSTOMER_SECTION_ROUTES.find((route) => route.path === routePath)?.section || null;
  const isRegisterRoute = routePath === '/customer/register';
  const recoveryRoute: CustomerRecoveryRoute | null = routePath.endsWith('/verify-email')
    ? 'verify'
    : routePath.endsWith('/forgot-password')
      ? 'forgot'
      : routePath.endsWith('/reset-password')
        ? 'reset'
        : null;
  const recoveryToken = new URLSearchParams(location.search).get('token') || '';
  const [token, setToken] = useState<string | null>(() => customerApi.getToken());
  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  const [members, setMembers] = useState<CustomerMember[]>([]);
  const [agents, setAgents] = useState<CustomerAgent[]>([]);
  const [agentVersions, setAgentVersions] = useState<Record<string, CustomerAgentVersion[]>>({});
  const [agentPreviews, setAgentPreviews] = useState<Record<string, CustomerAgentTemplatePreview>>({});
  const [expandedVersionAgentId, setExpandedVersionAgentId] = useState<string | null>(null);
  const [loadingVersionsAgentId, setLoadingVersionsAgentId] = useState<string | null>(null);
  const [rollingBackAgentId, setRollingBackAgentId] = useState<string | null>(null);
  const [publishingAgentId, setPublishingAgentId] = useState<string | null>(null);
  const [previewingAgentId, setPreviewingAgentId] = useState<string | null>(null);
  const [calls, setCalls] = useState<CustomerCall[]>([]);
  const [usage, setUsage] = useState<CustomerUsage | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [agentError, setAgentError] = useState('');
  const [agentVersionError, setAgentVersionError] = useState('');
  const [notice, setNotice] = useState('');
  const [emailVerificationNeeded, setEmailVerificationNeeded] = useState(false);
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [authFields, setAuthFields] = useState<CustomerAuthFields>({
    email: '',
    password: '',
    display_name: '',
    organization_name: '',
  });
  const [agentFields, setAgentFields] = useState<CustomerAgentInput>({ name: '', description: '', system_prompt: '', first_message: '', template_variables: [] });
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [editingAgentVersionNumber, setEditingAgentVersionNumber] = useState<number | null>(null);
  const [profileName, setProfileName] = useState('');
  const [testDestinations, setTestDestinations] = useState<Record<string, string>>({});
  const [testVariableValues, setTestVariableValues] = useState<Record<string, Record<string, string | boolean>>>({});
  const [testingAgentId, setTestingAgentId] = useState<string | null>(null);
  const [testCallError, setTestCallError] = useState('');
  const [pendingTestCall, setPendingTestCall] = useState<PendingTestCall | null>(null);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [nextProfile, nextMembers, nextAgents, nextCalls, nextUsage] = await Promise.all([
        customerApi.getProfile(),
        customerApi.getMembers(),
        customerApi.getAgents(),
        customerApi.getCalls(),
        customerApi.getUsage(),
      ]);
      setProfile(nextProfile);
      const pending = readWorkspacePendingTestCall(nextProfile.user.id, nextProfile.organization.id, nextAgents.agents.map((agent) => agent.id));
      setPendingTestCall(pending);
      setTestDestinations(pending ? { [pending.agentId]: pending.number } : {});
      if (pending) {
        const values: Record<string, string | boolean> = {};
        Object.entries(pending.variables).forEach(([name, value]) => { values[name] = typeof value === 'boolean' ? value : String(value); });
        setTestVariableValues({ [pending.agentId]: values });
      } else {
        setTestVariableValues({});
      }
      setMembers(nextMembers.members);
      setAgents(nextAgents.agents);
      setCalls(nextCalls.calls);
      setUsage(nextUsage.usage);
      setProfileName(nextProfile.user.display_name);
    } catch (loadError) {
      if (loadError instanceof CustomerApiError && loadError.status === 401) {
        customerApi.clearToken();
        setToken(null);
        navigate('/customer/login', { replace: true });
      } else {
        setError(errorMessage(loadError));
      }
    } finally {
      setLoading(false);
    }
  }, [navigate]);

  useEffect(() => {
    if (!token) {
      setProfile(null);
      setLoading(false);
      return;
    }
    void loadWorkspace();
  }, [loadWorkspace, token]);

  useEffect(() => {
    if (token && profile && (routePath === '/customer/login' || isRegisterRoute)) {
      navigate('/customer', { replace: true });
    }
  }, [isRegisterRoute, navigate, profile, routePath, token]);

  useEffect(() => {
    if (token && profile && !recoveryRoute && !activeSection &&
      routePath !== '/customer/login' && !isRegisterRoute) {
      navigate('/customer', { replace: true });
    }
  }, [activeSection, isRegisterRoute, navigate, profile, recoveryRoute, routePath, token]);

  const memberships = useMemo(() => profile?.memberships || [], [profile]);

  async function handleAuthenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    setNotice('');
    setEmailVerificationNeeded(false);
    try {
      if (isRegisterRoute) {
        const result = await customerApi.register(authFields);
        setNotice(result.message);
        navigate('/customer/verify-email', { replace: true });
        return;
      }
      const result = await customerApi.login({ email: authFields.email, password: authFields.password });
      setToken(result.token);
      navigate(activeSection ? routePath : '/customer', { replace: true });
    } catch (authError) {
      setEmailVerificationNeeded(authError instanceof CustomerApiError && authError.code === 'customer_email_unverified');
      setError(errorMessage(authError));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResendVerification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const result = await customerApi.resendVerification(authFields.email);
      setNotice(result.message);
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerifyEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      if (!recoveryToken) throw new CustomerApiError('This verification link is missing its token. Request a new email link.', 400, 'customer_verification_token_invalid');
      const result = await customerApi.verifyEmail(recoveryToken);
      setToken(result.token);
      navigate('/customer', { replace: true });
    } catch (verificationError) {
      setError(errorMessage(verificationError));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const result = await customerApi.requestPasswordReset(authFields.email);
      setNotice(result.message);
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      if (!recoveryToken) throw new CustomerApiError('This reset link is missing its token. Request a new password reset email.', 400, 'customer_reset_token_invalid');
      const result = await customerApi.resetPassword(recoveryToken, recoveryPassword);
      setNotice(result.message);
      setRecoveryPassword('');
      navigate('/customer/login', { replace: true });
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogout() {
    setSubmitting(true);
    try {
      await customerApi.logout();
    } catch (logoutError) {
      setError(errorMessage(logoutError));
    } finally {
      setToken(null);
      setProfile(null);
      setSubmitting(false);
      navigate('/customer/login', { replace: true });
    }
  }

  async function handleWorkspaceChange(organizationId: string) {
    if (!organizationId || organizationId === profile?.organization.id) return;
    setSubmitting(true);
    setError('');
    try {
      const result = await customerApi.switchWorkspace(organizationId);
      setToken(result.token);
      setNotice(`Switched to ${result.organization.name}.`);
    } catch (switchError) {
      setError(errorMessage(switchError));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleProfileSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      await customerApi.updateProfile(profileName);
      await loadWorkspace();
      setNotice('Profile updated.');
    } catch (profileError) {
      setError(errorMessage(profileError));
    } finally {
      setSubmitting(false);
    }
  }

  function clearAgentForm() {
    setAgentFields({ name: '', description: '', system_prompt: '', first_message: '', template_variables: [] });
    setEditingAgentId(null);
    setEditingAgentVersionNumber(null);
    setAgentError('');
  }

  function handleAgentEdit(agent: CustomerAgent) {
    setEditingAgentId(agent.id);
    setEditingAgentVersionNumber(Number.isSafeInteger(agent.version_number) && Number(agent.version_number) > 0
      ? Number(agent.version_number)
      : null);
    setAgentFields({
      name: agent.name,
      description: agent.description || '',
      system_prompt: agent.system_prompt,
      first_message: agent.first_message,
      template_variables: agent.template_variables,
    });
    setAgentError('');
    setNotice('');
  }

  async function handleAgentSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editingAgentId && editingAgentVersionNumber === null) {
      setAgentError('The current agent revision is unavailable. Reload the workspace before editing this agent.');
      return;
    }
    const normalizedFields = {
      name: agentFields.name.trim(),
      description: (agentFields.description || '').trim(),
      system_prompt: agentFields.system_prompt.trim(),
      first_message: agentFields.first_message.trim(),
      template_variables: agentFields.template_variables || [],
    };
    if (normalizedFields.name.length < 2 || normalizedFields.name.length > 80) {
      setAgentError('Agent name must contain 2 to 80 characters.');
      return;
    }
    if (!normalizedFields.system_prompt || normalizedFields.system_prompt.length > 12000) {
      setAgentError('Instructions are required and must be no longer than 12,000 characters.');
      return;
    }
    if (!normalizedFields.first_message || normalizedFields.first_message.length > 1000) {
      setAgentError('First spoken message is required and must be no longer than 1,000 characters.');
      return;
    }
    if (normalizedFields.description.length > 500) {
      setAgentError('Description must be no longer than 500 characters.');
      return;
    }
    const configBytes = Object.values(normalizedFields).reduce(
      (total, value) => total + new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)).length,
      0,
    );
    if (configBytes > 16 * 1024) {
      setAgentError('The complete agent configuration must be no larger than 16 KiB.');
      return;
    }

    setSubmitting(true);
    setAgentError('');
    setNotice('');
    try {
      const result = editingAgentId
        ? await customerApi.updateAgent(editingAgentId, normalizedFields, editingAgentVersionNumber as number)
        : await customerApi.createAgent(normalizedFields);
      if (editingAgentId) {
        setAgents((current) => current.map((agent) => agent.id === result.agent.id ? result.agent : agent));
        setAgentPreviews((current) => {
          const next = { ...current };
          delete next[result.agent.id];
          return next;
        });
        setNotice('Agent configuration updated.');
      } else {
        setAgents((current) => [result.agent, ...current]);
        setNotice('Agent configuration saved to this workspace.');
      }
      clearAgentForm();
    } catch (agentError) {
      const isVersionConflict = agentError instanceof CustomerApiError &&
        agentError.code === 'customer_agent_version_conflict';
      setAgentError(isVersionConflict
        ? 'Another editor saved a newer version. Your form is still here; copy your changes, reload the workspace, and reapply them.'
        : errorMessage(agentError));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAgentArchive(agent: CustomerAgent) {
    if (!window.confirm(`Archive “${agent.name}”? Archived agents are hidden from this workspace.`)) return;
    setSubmitting(true);
    setAgentError('');
    setNotice('');
    try {
      await customerApi.archiveAgent(agent.id);
      setAgents((current) => current.filter((entry) => entry.id !== agent.id));
      if (editingAgentId === agent.id) clearAgentForm();
      setNotice('Agent configuration archived.');
    } catch (archiveError) {
      setAgentError(errorMessage(archiveError));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAgentClone(agent: CustomerAgent) {
    setSubmitting(true);
    setAgentError('');
    setNotice('');
    try {
      const result = await customerApi.cloneAgent(agent.id);
      setAgents((current) => [result.agent, ...current]);
      setNotice(`Created “${result.agent.name}” as a new unpublished draft revision. No provider deployment or calls were started.`);
    } catch (cloneError) {
      setAgentError(errorMessage(cloneError));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAgentPreview(agent: CustomerAgent) {
    setAgentError('');
    setPreviewingAgentId(agent.id);
    try {
      const result = await customerApi.previewAgent(agent.id, agent.version_number || undefined);
      if (!result.preview) throw new Error(result.message || 'The saved revision did not return a preview.');
      setAgentPreviews((current) => ({ ...current, [agent.id]: result.preview as CustomerAgentTemplatePreview }));
    } catch (previewError) {
      setAgentError(errorMessage(previewError));
    } finally {
      setPreviewingAgentId(null);
    }
  }

  async function loadAgentVersions(agentId: string) {
    setLoadingVersionsAgentId(agentId);
    setAgentVersionError('');
    try {
      const result = await customerApi.getAgentVersions(agentId);
      setAgentVersions((current) => ({ ...current, [agentId]: result.versions }));
    } catch (versionsError) {
      setAgentVersionError(errorMessage(versionsError));
    } finally {
      setLoadingVersionsAgentId(null);
    }
  }

  async function handleAgentVersionToggle(agentId: string) {
    if (expandedVersionAgentId === agentId) {
      setExpandedVersionAgentId(null);
      setAgentVersionError('');
      return;
    }
    setExpandedVersionAgentId(agentId);
    await loadAgentVersions(agentId);
  }

  async function handleAgentRollback(agent: CustomerAgent, version: CustomerAgentVersion) {
    if (!Number.isSafeInteger(version.version_number)) return;
    if (!window.confirm(`Restore “${agent.name}” to saved revision ${version.version_number}? This creates a new revision; existing calls are unchanged.`)) return;
    setRollingBackAgentId(agent.id);
    setAgentVersionError('');
    setNotice('');
    try {
      const result = await customerApi.rollbackAgent(agent.id, version.version_number);
      setAgents((current) => current.map((entry) => entry.id === agent.id ? result.agent : entry));
      setNotice(`Restored revision ${result.rolled_back_from_version} as revision ${result.agent.version_number}.`);
      await loadAgentVersions(agent.id);
    } catch (rollbackError) {
      setAgentVersionError(errorMessage(rollbackError));
    } finally {
      setRollingBackAgentId(null);
    }
  }

  async function handleAgentPublish(agent: CustomerAgent) {
    if (!agent.has_unpublished_changes) return;
    if (!window.confirm(`Publish saved revision ${agent.version_number} of “${agent.name}” in this workspace? This records a published version only; it does not deploy an agent or enable live calls.`)) return;
    setPublishingAgentId(agent.id);
    setAgentError('');
    setNotice('');
    try {
      const result = await customerApi.publishAgent(agent.id);
      setAgents((current) => current.map((entry) => entry.id === agent.id ? result.agent : entry));
      setNotice(`Revision ${result.agent.published_version_number} is marked published in this workspace. No live deployment or calls were started.`);
      if (expandedVersionAgentId === agent.id) await loadAgentVersions(agent.id);
    } catch (publishError) {
      setAgentError(errorMessage(publishError));
    } finally {
      setPublishingAgentId(null);
    }
  }

  async function handleStagingTestCall(agent: CustomerAgent) {
    if (!profile) {
      setTestCallError('Reload the workspace before starting a staging test call.');
      return;
    }
    const pendingStorageKey = pendingTestCallStorageKey(profile.user.id, profile.organization.id);
    const number = (testDestinations[agent.id] || '').trim();
    if (!/^\+[1-9]\d{1,14}$/.test(number)) {
      setTestCallError('Enter a staging destination in E.164 format, for example +15551234567.');
      return;
    }
    if (pendingTestCall && (pendingTestCall.agentId !== agent.id || pendingTestCall.number !== number)) {
      setTestCallError('A prior call outcome is unresolved. Retry the same agent and destination with the saved request key first.');
      return;
    }
    const isRetry = pendingTestCall?.agentId === agent.id && pendingTestCall.number === number;
    const variables: CustomerAgentTemplateValues = {};
    if (!isRetry) {
      const supplied = testVariableValues[agent.id] || {};
      for (const declaration of agent.template_variables || []) {
        if (declaration.source === 'secret_reference') {
          setTestCallError(`Secret reference “${declaration.name}” cannot be resolved by this staging request.`);
          return;
        }
        const input = supplied[declaration.name];
        if (declaration.type === 'boolean') {
          const value = typeof input === 'boolean'
            ? input
            : typeof declaration.default_value === 'boolean' ? declaration.default_value : false;
          variables[declaration.name] = value;
          continue;
        }
        if (declaration.type === 'number') {
          const raw = typeof input === 'string' && input.trim() !== '' ? input : declaration.default_value;
          if (raw === undefined || raw === '') {
            if (declaration.required) {
              setTestCallError(`Enter a value for required variable “${declaration.name}”.`);
              return;
            }
            continue;
          }
          const value = Number(raw);
          if (!Number.isFinite(value)) {
            setTestCallError(`Enter a valid number for “${declaration.name}”.`);
            return;
          }
          variables[declaration.name] = value;
          continue;
        }
        const raw = typeof input === 'string' && input.trim() !== '' ? input : declaration.default_value;
        if (typeof raw !== 'string' || raw === '') {
          if (declaration.required) {
            setTestCallError(`Enter a value for required variable “${declaration.name}”.`);
            return;
          }
          continue;
        }
        variables[declaration.name] = raw;
        if (declaration.type === 'enum' && !(declaration.options || []).includes(raw)) {
          setTestCallError(`Choose a declared option for “${declaration.name}”.`);
          return;
        }
      }
    }
    const action = isRetry ? 'Retry the same staging call request' : 'Place a real staging test call';
    if (!window.confirm(`${action} to ${number} using “${agent.name}”? This connects to a real phone and may incur provider charges. Continue only with an operator-approved staging number.`)) return;

    const attempt = isRetry ? pendingTestCall : {
      agentId: agent.id,
      number,
      idempotencyKey: createIdempotencyKey(),
      variables,
    };
    if (!isRetry) {
      setPendingTestCall(attempt);
      try { window.sessionStorage.setItem(pendingStorageKey, JSON.stringify(attempt)); } catch { /* The in-memory retry key still protects this page. */ }
    }
    setTestingAgentId(agent.id);
    setTestCallError('');
    setAgentError('');
    setNotice('');
    try {
      const result = await customerApi.startStagingTestCall(agent.id, number, attempt.idempotencyKey, attempt.variables);
      setPendingTestCall(null);
      try { window.sessionStorage.removeItem(pendingStorageKey); } catch { /* Ignore unavailable browser storage. */ }
      setNotice(`Staging call ${result.call.call_sid} was submitted (${result.call.status}).`);
      await loadWorkspace();
    } catch (callError) {
      const uncertain = callError instanceof CustomerApiError && (
        callError.code === 'customer_call_outcome_unknown' ||
        callError.code === 'idempotency_in_progress' ||
        callError.code === 'network_error'
      );
      if (!uncertain) {
        setPendingTestCall(null);
        try { window.sessionStorage.removeItem(pendingStorageKey); } catch { /* Ignore unavailable browser storage. */ }
      }
      setTestCallError(errorMessage(callError));
    } finally {
      setTestingAgentId(null);
    }
  }

  if (recoveryRoute) {
    return (
      <CustomerRecoveryPage
        route={recoveryRoute}
        token={recoveryToken}
        email={authFields.email}
        password={recoveryPassword}
        error={error}
        notice={notice}
        submitting={submitting}
        onEmailChange={(email) => setAuthFields((current) => ({ ...current, email }))}
        onPasswordChange={setRecoveryPassword}
        onVerifyEmail={(event) => { void handleVerifyEmail(event); }}
        onResendVerification={(event) => { void handleResendVerification(event); }}
        onForgotPassword={(event) => { void handleForgotPassword(event); }}
        onResetPassword={(event) => { void handleResetPassword(event); }}
      />
    );
  }

  if (!token) {
    return (
      <CustomerAuthenticationPage
        registration={isRegisterRoute}
        fields={authFields}
        error={error}
        notice={notice}
        emailVerificationNeeded={emailVerificationNeeded}
        submitting={submitting}
        onFieldChange={(field, value) => setAuthFields((current) => ({ ...current, [field]: value }))}
        onSubmit={(event) => { void handleAuthenticate(event); }}
      />
    );
  }

  if (loading && !profile) {
    return <main className="customer-portal"><div className="customer-state" role="status">Loading your workspace…</div></main>;
  }

  if (!profile) {
    return (
      <main className="customer-portal">
        <div className="customer-state" role="alert">
          <p>{error || 'Your workspace could not be loaded.'}</p>
          <button type="button" className="customer-button" onClick={() => void loadWorkspace()}>Try again</button>
          <button type="button" className="customer-link-button" onClick={() => void handleLogout()}>Sign out</button>
        </div>
      </main>
    );
  }

  return (
    <main className="customer-portal customer-portal--workspace">
      <button
        className="customer-skip-link"
        type="button"
        onClick={() => document.getElementById('customer-content')?.focus()}
      >
        Skip to workspace content
      </button>
      <header className="customer-topbar">
        <div>
          <div className="customer-eyebrow">Voicednut customer workspace</div>
          <h1>{profile.organization.name}</h1>
          <p className="customer-muted">Signed in as {profile.user.email}</p>
        </div>
        <div className="customer-topbar__actions">
          {memberships.length > 1 ? (
            <label className="customer-workspace-switch">
              <span>Workspace</span>
              <select value={profile.organization.id} onChange={(event) => void handleWorkspaceChange(event.target.value)} disabled={submitting}>
                {memberships.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
              </select>
            </label>
          ) : null}
          <span className="customer-role-pill">{profile.organization.role}</span>
          <button type="button" className="customer-button" onClick={() => void handleLogout()} disabled={submitting}>Sign out</button>
        </div>
      </header>

      <nav className="customer-workspace-nav" aria-label="Customer workspace">
        {CUSTOMER_SECTION_ROUTES.map((route) => (
          <NavLink
            key={route.section}
            to={route.path}
            end
            className={({ isActive }) => `customer-workspace-nav__link${isActive ? ' is-active' : ''}`}
          >
            {route.label}
          </NavLink>
        ))}
      </nav>

      {error ? <div className="customer-alert customer-alert--error" role="alert">{error}</div> : null}
      {notice ? <div className="customer-alert customer-alert--success" role="status">{notice}</div> : null}
      {loading ? <div className="customer-loading-inline" role="status">Refreshing workspace data…</div> : null}

      <div className="customer-workspace-content" id="customer-content" tabIndex={-1}>
        {activeSection === 'overview' ? (
          <>
            <section className="customer-metrics" aria-label="Workspace usage">
              <article><span>Total calls</span><strong>{usage?.total_calls ?? '—'}</strong></article>
              <article><span>Completed calls</span><strong>{usage?.completed_calls ?? '—'}</strong></article>
              <article><span>Call duration</span><strong>{formatDuration(usage?.total_duration_seconds || 0)}</strong></article>
              <article><span>Workspace members</span><strong>{members.length}</strong></article>
            </section>
            <section className="customer-panel" aria-labelledby="customer-usage-breakdown-heading">
              <div className="customer-panel-heading">
                <div>
                  <div className="customer-eyebrow">Usage details</div>
                  <h2 id="customer-usage-breakdown-heading">By agent version</h2>
                </div>
              </div>
              <p>Call counts and duration are shown here. Billing charges are not included.</p>
              {usage?.by_agent_version.length ? (
                <div className="customer-agent-list">
                  {usage.by_agent_version.map((entry, index) => (
                    <article
                      className="customer-agent-card"
                      key={entry.agent_version_id || entry.agent_id || `usage-${index}`}
                    >
                      <div className="customer-agent-card__heading">
                        <h3>{entry.agent_name || 'Agent'}</h3>
                        <span>{entry.version_number === null ? 'Legacy version' : `Version ${entry.version_number}`}</span>
                      </div>
                      <p>
                        {entry.total_calls} {entry.total_calls === 1 ? 'call' : 'calls'} · {entry.completed_calls} completed · {formatDuration(entry.total_duration_seconds)}
                      </p>
                    </article>
                  ))}
                </div>
              ) : (
                <p>No agent-version usage recorded yet.</p>
              )}
            </section>
            <section className="customer-overview" aria-label="Workspace sections">
              <article className="customer-panel customer-overview-card">
                <div className="customer-eyebrow">Agent configuration</div>
                <h2>{agents.length} {agents.length === 1 ? 'agent' : 'agents'}</h2>
                <Link className="customer-button" to="/customer/agents">Open agents</Link>
              </article>
              <article className="customer-panel customer-overview-card">
                <div className="customer-eyebrow">Call history</div>
                <h2>{calls.length} {calls.length === 1 ? 'call' : 'calls'}</h2>
                <Link className="customer-button" to="/customer/calls">Open calls</Link>
              </article>
              <article className="customer-panel customer-overview-card">
                <div className="customer-eyebrow">Workspace settings</div>
                <h2>{members.length} {members.length === 1 ? 'member' : 'members'}</h2>
                <Link className="customer-button" to="/customer/settings">Open settings</Link>
              </article>
            </section>
          </>
        ) : null}

      {activeSection === 'settings' ? (
        <section className="customer-panel" aria-labelledby="customer-profile-heading">
          <div className="customer-panel-heading">
            <div><div className="customer-eyebrow">Account</div><h2 id="customer-profile-heading">Your profile</h2></div>
          </div>
          <form className="customer-form customer-form--compact" onSubmit={(event) => { void handleProfileSave(event); }}>
            <label>
              Display name
              <input value={profileName} onChange={(event) => setProfileName(event.target.value)} minLength={2} maxLength={80} required />
            </label>
            <label>Email<input value={profile.user.email} readOnly /></label>
            <button className="customer-button customer-button--primary" type="submit" disabled={submitting || profileName === profile.user.display_name}>Save profile</button>
          </form>
          <div className="customer-member-list">
            <h3>Workspace members</h3>
            {members.length ? members.map((member) => (
              <div className="customer-member" key={member.id}>
                <div><strong>{member.display_name}</strong><span>{member.email}</span></div>
                <span className="customer-role-pill">{member.role}</span>
              </div>
            )) : <p className="customer-empty">No members are available.</p>}
          </div>
        </section>
      ) : null}

      {activeSection === 'agents' ? (
        <CustomerAgentsSection
          agents={agents}
          role={profile.organization.role}
          stagingTestCallsAvailable={Boolean(profile.features?.staging_test_calls_available)}
          error={agentError}
          versionError={agentVersionError}
          testCallError={testCallError}
          fields={agentFields}
          editingAgentId={editingAgentId}
          submitting={submitting}
          publishingAgentId={publishingAgentId}
          previewingAgentId={previewingAgentId}
          loadingVersionsAgentId={loadingVersionsAgentId}
          expandedVersionAgentId={expandedVersionAgentId}
          rollingBackAgentId={rollingBackAgentId}
          testingAgentId={testingAgentId}
          testDestinations={testDestinations}
          pendingTestCall={pendingTestCall}
          testVariableValues={testVariableValues}
          agentVersions={agentVersions}
          agentPreviews={agentPreviews}
          onFieldChange={(field, value) => setAgentFields((current) => ({ ...current, [field]: value }))}
          onTemplateVariablesChange={(template_variables) => setAgentFields((current) => ({ ...current, template_variables }))}
          onDestinationChange={(agentId, value) => setTestDestinations((current) => ({ ...current, [agentId]: value }))}
          onSave={(event) => { void handleAgentSave(event); }}
          onCancelEdit={clearAgentForm}
          onPublish={(agent) => { void handleAgentPublish(agent); }}
          onPreview={(agent) => { void handleAgentPreview(agent); }}
          onClone={(agent) => { void handleAgentClone(agent); }}
          onEdit={handleAgentEdit}
          onArchive={(agent) => { void handleAgentArchive(agent); }}
          onToggleVersions={(agentId) => { void handleAgentVersionToggle(agentId); }}
          onRollback={(agent, version) => { void handleAgentRollback(agent, version); }}
          onTestCall={(agent) => { void handleStagingTestCall(agent); }}
          onTestVariableChange={(agentId, variableName, value) => setTestVariableValues((current) => ({
            ...current,
            [agentId]: { ...(current[agentId] || {}), [variableName]: value },
          }))}
        />
      ) : null}

      {activeSection === 'calls' ? (
        <section className="customer-panel" aria-labelledby="customer-calls-heading">
          <div className="customer-panel-heading">
            <div><div className="customer-eyebrow">Call history</div><h2 id="customer-calls-heading">Workspace calls</h2></div>
            <button type="button" className="customer-button" onClick={() => void loadWorkspace()} disabled={loading}>Refresh</button>
          </div>
          {calls.length ? (
            <div className="customer-call-list">
              {calls.map((call) => (
                <article className="customer-call-row" key={call.call_sid}>
                  <div><strong>{call.phone_number}</strong><span>{call.agent_name || 'Voice call'} · {formatDate(call.created_at)}</span></div>
                  <span className={`customer-status customer-status--${call.status.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}>{call.status}</span>
                  <span>{formatDuration(call.duration || 0)}</span>
                  {call.call_summary ? <p>{call.call_summary}</p> : null}
                </article>
              ))}
            </div>
          ) : <p className="customer-empty">No calls are assigned to this workspace yet.</p>}
        </section>
      ) : null}
      </div>
    </main>
  );
}
