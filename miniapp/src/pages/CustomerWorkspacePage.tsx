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
} from '@/services/customerAccounts/customerApi';
import './CustomerWorkspacePage.css';

type WorkspaceUsage = {
  total_calls: number;
  completed_calls: number;
  total_duration_seconds: number;
};

type PendingTestCall = {
  agentId: string;
  number: string;
  idempotencyKey: string;
};

type CustomerSection = 'overview' | 'agents' | 'calls' | 'settings';

const CUSTOMER_SECTION_ROUTES: { section: CustomerSection; label: string; path: string }[] = [
  { section: 'overview', label: 'Overview', path: '/customer' },
  { section: 'agents', label: 'Agents', path: '/customer/agents' },
  { section: 'calls', label: 'Calls', path: '/customer/calls' },
  { section: 'settings', label: 'Settings', path: '/customer/settings' },
];

const PENDING_TEST_CALL_KEY = 'voicednut.customer.pending-test-call.v1';

function readPendingTestCall(): PendingTestCall | null {
  try {
    const value = window.sessionStorage.getItem(PENDING_TEST_CALL_KEY);
    const parsed = value ? JSON.parse(value) as Partial<PendingTestCall> : null;
    return parsed && typeof parsed.agentId === 'string' && typeof parsed.number === 'string' &&
      typeof parsed.idempotencyKey === 'string'
      ? parsed as PendingTestCall
      : null;
  } catch {
    return null;
  }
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
  const recoveryRoute = routePath.endsWith('/verify-email')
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
  const [expandedVersionAgentId, setExpandedVersionAgentId] = useState<string | null>(null);
  const [loadingVersionsAgentId, setLoadingVersionsAgentId] = useState<string | null>(null);
  const [rollingBackAgentId, setRollingBackAgentId] = useState<string | null>(null);
  const [publishingAgentId, setPublishingAgentId] = useState<string | null>(null);
  const [calls, setCalls] = useState<CustomerCall[]>([]);
  const [usage, setUsage] = useState<WorkspaceUsage | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [agentError, setAgentError] = useState('');
  const [agentVersionError, setAgentVersionError] = useState('');
  const [notice, setNotice] = useState('');
  const [emailVerificationNeeded, setEmailVerificationNeeded] = useState(false);
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [authFields, setAuthFields] = useState({
    email: '',
    password: '',
    display_name: '',
    organization_name: '',
  });
  const [agentFields, setAgentFields] = useState<CustomerAgentInput>({ name: '', description: '', system_prompt: '', first_message: '' });
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [editingAgentVersionNumber, setEditingAgentVersionNumber] = useState<number | null>(null);
  const [profileName, setProfileName] = useState('');
  const [testDestinations, setTestDestinations] = useState<Record<string, string>>({});
  const [testingAgentId, setTestingAgentId] = useState<string | null>(null);
  const [testCallError, setTestCallError] = useState('');
  const [pendingTestCall, setPendingTestCall] = useState<PendingTestCall | null>(readPendingTestCall);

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
    setAgentFields({ name: '', description: '', system_prompt: '', first_message: '' });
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
      (total, value) => total + new TextEncoder().encode(value).length,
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
    const number = (testDestinations[agent.id] || '').trim();
    if (!/^\+[1-9]\d{1,14}$/.test(number)) {
      setTestCallError('Enter a staging destination in E.164 format, for example +15551234567.');
      return;
    }
    if (pendingTestCall?.agentId === agent.id && pendingTestCall.number !== number) {
      setTestCallError('A prior call outcome is unresolved. Retry the same destination with the saved request key first.');
      return;
    }
    const isRetry = pendingTestCall?.agentId === agent.id && pendingTestCall.number === number;
    const action = isRetry ? 'Retry the same staging call request' : 'Place a real staging test call';
    if (!window.confirm(`${action} to ${number} using “${agent.name}”? This connects to a real phone and may incur provider charges. Continue only with an operator-approved staging number.`)) return;

    const attempt = isRetry ? pendingTestCall : {
      agentId: agent.id,
      number,
      idempotencyKey: createIdempotencyKey(),
    };
    if (!isRetry) {
      setPendingTestCall(attempt);
      try { window.sessionStorage.setItem(PENDING_TEST_CALL_KEY, JSON.stringify(attempt)); } catch { /* The in-memory retry key still protects this page. */ }
    }
    setTestingAgentId(agent.id);
    setTestCallError('');
    setAgentError('');
    setNotice('');
    try {
      const result = await customerApi.startStagingTestCall(agent.id, number, attempt.idempotencyKey);
      setPendingTestCall(null);
      try { window.sessionStorage.removeItem(PENDING_TEST_CALL_KEY); } catch { /* Ignore unavailable browser storage. */ }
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
        try { window.sessionStorage.removeItem(PENDING_TEST_CALL_KEY); } catch { /* Ignore unavailable browser storage. */ }
      }
      setTestCallError(errorMessage(callError));
    } finally {
      setTestingAgentId(null);
    }
  }

  if (recoveryRoute) {
    const title = recoveryRoute === 'verify'
      ? 'Verify your email'
      : recoveryRoute === 'forgot'
        ? 'Reset your password'
        : 'Choose a new password';
    return (
      <main className="customer-portal">
        <section className="customer-auth-card" aria-labelledby="customer-recovery-title">
          <div className="customer-eyebrow">Voicednut account recovery</div>
          <h1 id="customer-recovery-title">{title}</h1>
          <p className="customer-muted">
            {recoveryRoute === 'verify'
              ? 'Verify the email address for your account before signing in.'
              : recoveryRoute === 'forgot'
                ? 'Enter your account email. If it belongs to a verified account, reset instructions will be sent.'
                : 'Use a new password with at least 12 characters. This will sign out existing sessions.'}
          </p>
          {error ? <div className="customer-alert customer-alert--error" role="alert">{error}</div> : null}
          {notice ? <div className="customer-alert customer-alert--success" role="status">{notice}</div> : null}
          {recoveryRoute === 'verify' && recoveryToken ? (
            <form className="customer-form" onSubmit={(event) => { void handleVerifyEmail(event); }}>
              <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
                {submitting ? 'Verifying…' : 'Verify email and continue'}
              </button>
            </form>
          ) : null}
          {recoveryRoute === 'verify' && !recoveryToken ? (
            <form className="customer-form" onSubmit={(event) => { void handleResendVerification(event); }}>
              <label>
                Email
                <input autoComplete="email" type="email" value={authFields.email}
                  onChange={(event) => setAuthFields((current) => ({ ...current, email: event.target.value }))}
                  maxLength={254} required />
              </label>
              <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
                {submitting ? 'Please wait…' : 'Resend verification email'}
              </button>
            </form>
          ) : null}
          {recoveryRoute === 'forgot' ? (
            <form className="customer-form" onSubmit={(event) => { void handleForgotPassword(event); }}>
              <label>
                Email
                <input autoComplete="email" type="email" value={authFields.email}
                  onChange={(event) => setAuthFields((current) => ({ ...current, email: event.target.value }))}
                  maxLength={254} required />
              </label>
              <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
                {submitting ? 'Please wait…' : 'Send reset instructions'}
              </button>
            </form>
          ) : null}
          {recoveryRoute === 'reset' && recoveryToken ? (
            <form className="customer-form" onSubmit={(event) => { void handleResetPassword(event); }}>
              <label>
                New password
                <input autoComplete="new-password" type="password" value={recoveryPassword}
                  onChange={(event) => setRecoveryPassword(event.target.value)} minLength={12} maxLength={256} required />
                <span className="customer-field-hint">Use at least 12 characters.</span>
              </label>
              <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
                {submitting ? 'Updating…' : 'Update password'}
              </button>
            </form>
          ) : null}
          {recoveryRoute === 'reset' && !recoveryToken ? (
            <div className="customer-alert customer-alert--error" role="alert">This reset link is invalid. Request a new one below.</div>
          ) : null}
          <p className="customer-auth-switch"><Link to="/customer/login">Return to sign in</Link></p>
          {recoveryRoute !== 'forgot' ? <p className="customer-auth-switch"><Link to="/customer/forgot-password">Forgot password?</Link></p> : null}
        </section>
      </main>
    );
  }

  if (!token) {
    return (
      <main className="customer-portal">
        <section className="customer-auth-card" aria-labelledby="customer-auth-title">
          <div className="customer-eyebrow">Voicednut workspace</div>
          <h1 id="customer-auth-title">{isRegisterRoute ? 'Create your account' : 'Welcome back'}</h1>
          <p className="customer-muted">
            {isRegisterRoute
              ? 'Create a customer account and a private workspace for your team.'
              : 'Sign in to open your private workspace.'}
          </p>
          {error ? <div className="customer-alert customer-alert--error" role="alert">{error}</div> : null}
          {notice ? <div className="customer-alert customer-alert--success" role="status">{notice}</div> : null}
          {emailVerificationNeeded ? (
            <div className="customer-alert customer-alert--success" role="status">
              This account needs email verification. <Link to="/customer/verify-email">Resend the verification email</Link>.
            </div>
          ) : null}
          <form className="customer-form" onSubmit={(event) => { void handleAuthenticate(event); }}>
            {isRegisterRoute ? (
              <>
                <label>
                  Your name
                  <input
                    autoComplete="name"
                    value={authFields.display_name}
                    onChange={(event) => setAuthFields((current) => ({ ...current, display_name: event.target.value }))}
                    minLength={2}
                    maxLength={80}
                    required
                  />
                </label>
                <label>
                  Workspace name
                  <input
                    autoComplete="organization"
                    value={authFields.organization_name}
                    onChange={(event) => setAuthFields((current) => ({ ...current, organization_name: event.target.value }))}
                    minLength={2}
                    maxLength={100}
                    required
                  />
                </label>
              </>
            ) : null}
            <label>
              Email
              <input
                autoComplete="email"
                type="email"
                value={authFields.email}
                onChange={(event) => setAuthFields((current) => ({ ...current, email: event.target.value }))}
                maxLength={254}
                required
              />
            </label>
            <label>
              Password
              <input
                autoComplete={isRegisterRoute ? 'new-password' : 'current-password'}
                type="password"
                value={authFields.password}
                onChange={(event) => setAuthFields((current) => ({ ...current, password: event.target.value }))}
                minLength={isRegisterRoute ? 12 : 1}
                maxLength={256}
                required
              />
              {isRegisterRoute ? <span className="customer-field-hint">Use at least 12 characters.</span> : null}
            </label>
            <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
              {submitting ? 'Please wait…' : isRegisterRoute ? 'Create account' : 'Sign in'}
            </button>
          </form>
          <p className="customer-auth-switch">
            {isRegisterRoute ? 'Already have an account?' : 'New to Voicednut?'}{' '}
            <Link to={isRegisterRoute ? '/customer/login' : '/customer/register'}>
              {isRegisterRoute ? 'Sign in' : 'Create an account'}
            </Link>
          </p>
          {!isRegisterRoute ? <p className="customer-auth-switch"><Link to="/customer/forgot-password">Forgot password?</Link></p> : null}
          <p className="customer-muted customer-small">Customer accounts use separate credentials from Telegram operator access.</p>
        </section>
      </main>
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
        <section className="customer-panel" aria-labelledby="customer-agent-heading">
          <div className="customer-panel-heading">
            <div><div className="customer-eyebrow">Agent configuration</div><h2 id="customer-agent-heading">Your agents</h2></div>
            <span className="customer-count">{agents.length}</span>
          </div>
          {agentError ? <div className="customer-alert customer-alert--error" role="alert">{agentError}</div> : null}
          <form className="customer-form customer-form--compact" onSubmit={(event) => { void handleAgentSave(event); }}>
            <label>
              Agent name
              <input value={agentFields.name} onChange={(event) => setAgentFields((current) => ({ ...current, name: event.target.value }))} minLength={2} maxLength={80} required />
              <span className="customer-field-hint">2–80 characters</span>
            </label>
            <label>
              Description <span className="customer-field-optional">(optional)</span>
              <textarea value={agentFields.description || ''} onChange={(event) => setAgentFields((current) => ({ ...current, description: event.target.value }))} maxLength={500} rows={2} />
            </label>
            <label>
              Instructions
              <textarea value={agentFields.system_prompt} onChange={(event) => setAgentFields((current) => ({ ...current, system_prompt: event.target.value }))} maxLength={12000} rows={4} required />
              <span className="customer-field-hint">Up to 12,000 characters. Tool execution and provider settings are not available.</span>
            </label>
            <label>
              First spoken message
              <textarea value={agentFields.first_message} onChange={(event) => setAgentFields((current) => ({ ...current, first_message: event.target.value }))} maxLength={1000} rows={2} required />
              <span className="customer-field-hint">Up to 1,000 characters</span>
            </label>
            <div className="customer-agent-form-actions">
              <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
                {submitting ? 'Saving…' : editingAgentId ? 'Update agent' : 'Save agent'}
              </button>
              {editingAgentId ? <button className="customer-button" type="button" onClick={clearAgentForm} disabled={submitting}>Cancel edit</button> : null}
            </div>
          </form>
          <div className="customer-agent-list">
            {agents.length ? agents.map((agent) => (
              <article className="customer-agent-card" key={agent.id}>
                <div className="customer-agent-card__heading"><h3>{agent.name}</h3><span>{agent.status}</span></div>
                {agent.description ? <p>{agent.description}</p> : null}
                <p className="customer-muted">First message: “{agent.first_message}”</p>
                {Number.isSafeInteger(agent.version_number) ? <small>Latest saved revision {agent.version_number}</small> : null}
                <small>
                  {Number.isSafeInteger(agent.published_version_number)
                    ? `Workspace-published revision ${agent.published_version_number}`
                    : 'No revision published'}
                </small>
                {profile.organization.role === 'owner' && agent.has_unpublished_changes ? (
                  <button type="button" className="customer-button customer-button--primary" onClick={() => void handleAgentPublish(agent)} disabled={publishingAgentId === agent.id}>
                    {publishingAgentId === agent.id ? 'Publishing…' : `Publish revision ${agent.version_number}`}
                  </button>
                ) : null}
                <small className="customer-muted">Publishing records a workspace version only; live deployment and customer calls are not available.</small>
                <small>Updated {formatDate(agent.updated_at)}</small>
                <div className="customer-agent-card__actions">
                  <button type="button" className="customer-button" onClick={() => handleAgentEdit(agent)} disabled={submitting}>Edit</button>
                  <button type="button" className="customer-button" onClick={() => void handleAgentArchive(agent)} disabled={submitting}>Archive</button>
                  <button type="button" className="customer-button" onClick={() => void handleAgentVersionToggle(agent.id)} disabled={loadingVersionsAgentId === agent.id} aria-expanded={expandedVersionAgentId === agent.id}>
                    {loadingVersionsAgentId === agent.id ? 'Loading history…' : expandedVersionAgentId === agent.id ? 'Hide history' : 'Version history'}
                  </button>
                </div>
                {expandedVersionAgentId === agent.id ? (
                  <div className="customer-agent-versions" aria-label={`Version history for ${agent.name}`}>
                    <h4>Saved configuration revisions</h4>
                    {agentVersionError ? <div className="customer-alert customer-alert--error" role="alert">{agentVersionError}</div> : null}
                    {loadingVersionsAgentId === agent.id ? <p className="customer-muted">Loading saved revisions…</p> : null}
                    {!loadingVersionsAgentId && !agentVersionError && !(agentVersions[agent.id] || []).length ? <p className="customer-muted">No saved revisions are available.</p> : null}
                    {(agentVersions[agent.id] || []).map((version) => (
                      <article className="customer-agent-version" key={version.id}>
                        <div className="customer-agent-card__heading">
                          <strong>Revision {version.version_number}</strong>
                          <small>{formatDate(version.created_at)}</small>
                        </div>
                        {version.published_at ? (
                          <small>{version.is_published ? 'Current published version' : 'Previously published'} · {formatDate(version.published_at)}</small>
                        ) : null}
                        <p>{version.name}{version.rollback_of_version ? ` · restored from revision ${version.rollback_of_version}` : ''}</p>
                        <details>
                          <summary>View saved text</summary>
                          <p><strong>Instructions</strong></p>
                          <p className="customer-agent-version__text">{version.system_prompt}</p>
                          <p><strong>First message</strong></p>
                          <p className="customer-agent-version__text">{version.first_message}</p>
                        </details>
                        {profile.organization.role === 'owner' && version.version_number !== agent.version_number ? (
                          <button type="button" className="customer-button" onClick={() => void handleAgentRollback(agent, version)} disabled={rollingBackAgentId === agent.id}>
                            {rollingBackAgentId === agent.id ? 'Restoring…' : `Restore revision ${version.version_number}`}
                          </button>
                        ) : null}
                      </article>
                    ))}
                  </div>
                ) : null}
                {profile.features?.staging_test_calls_available && profile.organization.role === 'owner' ? (
                  <form className="customer-test-call-form" onSubmit={(event) => { event.preventDefault(); void handleStagingTestCall(agent); }}>
                    <label>
                      Approved staging destination
                      <input
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        placeholder="+15551234567"
                        value={testDestinations[agent.id] || ''}
                        onChange={(event) => setTestDestinations((current) => ({ ...current, [agent.id]: event.target.value }))}
                        maxLength={16}
                        pattern="\+[1-9][0-9]{1,14}"
                        required
                      />
                    </label>
                    <button className="customer-button customer-button--primary" type="submit" disabled={testingAgentId === agent.id}>
                      {testingAgentId === agent.id ? 'Submitting…' : pendingTestCall?.agentId === agent.id ? 'Retry same call' : 'Start staging test call'}
                    </button>
                  </form>
                ) : null}
              </article>
            )) : <p className="customer-empty">No agents yet. Save an agent configuration above to begin building your workspace.</p>}
          </div>
          {testCallError ? <div className="customer-alert customer-alert--error" role="alert">{testCallError}</div> : null}
          <p className="customer-small customer-muted">Agents use the server-configured provider only. Provider selection, language and voice choices, integrations, and tools are not customer-configurable. Staging test calls appear only when enabled by the operator and use an exact server-side destination allowlist.</p>
        </section>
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
