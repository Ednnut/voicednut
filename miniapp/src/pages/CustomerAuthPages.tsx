import type { FormEventHandler } from 'react';
import { Link } from 'react-router-dom';

export type CustomerRecoveryRoute = 'verify' | 'forgot' | 'reset';

export type CustomerAuthFields = {
  email: string;
  password: string;
  display_name: string;
  organization_name: string;
};

type CustomerRecoveryPageProps = {
  route: CustomerRecoveryRoute;
  token: string;
  email: string;
  password: string;
  error: string;
  notice: string;
  submitting: boolean;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onVerifyEmail: FormEventHandler<HTMLFormElement>;
  onResendVerification: FormEventHandler<HTMLFormElement>;
  onForgotPassword: FormEventHandler<HTMLFormElement>;
  onResetPassword: FormEventHandler<HTMLFormElement>;
};

export function CustomerRecoveryPage({
  route,
  token,
  email,
  password,
  error,
  notice,
  submitting,
  onEmailChange,
  onPasswordChange,
  onVerifyEmail,
  onResendVerification,
  onForgotPassword,
  onResetPassword,
}: CustomerRecoveryPageProps) {
  const title = route === 'verify'
    ? 'Verify your email'
    : route === 'forgot'
      ? 'Reset your password'
      : 'Choose a new password';

  return (
    <main className="customer-portal">
      <section className="customer-auth-card" aria-labelledby="customer-recovery-title">
        <div className="customer-eyebrow">Voicednut account recovery</div>
        <h1 id="customer-recovery-title">{title}</h1>
        <p className="customer-muted">
          {route === 'verify'
            ? 'Verify the email address for your account before signing in.'
            : route === 'forgot'
              ? 'Enter your account email. If it belongs to a verified account, reset instructions will be sent.'
              : 'Use a new password with at least 12 characters. This will sign out existing sessions.'}
        </p>
        {error ? <div className="customer-alert customer-alert--error" role="alert">{error}</div> : null}
        {notice ? <div className="customer-alert customer-alert--success" role="status">{notice}</div> : null}
        {route === 'verify' && token ? (
          <form className="customer-form" onSubmit={(event) => { void onVerifyEmail(event); }}>
            <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
              {submitting ? 'Verifying…' : 'Verify email and continue'}
            </button>
          </form>
        ) : null}
        {route === 'verify' && !token ? (
          <form className="customer-form" onSubmit={(event) => { void onResendVerification(event); }}>
            <label>
              Email
              <input autoComplete="email" type="email" value={email}
                onChange={(event) => onEmailChange(event.target.value)} maxLength={254} required />
            </label>
            <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
              {submitting ? 'Please wait…' : 'Resend verification email'}
            </button>
          </form>
        ) : null}
        {route === 'forgot' ? (
          <form className="customer-form" onSubmit={(event) => { void onForgotPassword(event); }}>
            <label>
              Email
              <input autoComplete="email" type="email" value={email}
                onChange={(event) => onEmailChange(event.target.value)} maxLength={254} required />
            </label>
            <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
              {submitting ? 'Please wait…' : 'Send reset instructions'}
            </button>
          </form>
        ) : null}
        {route === 'reset' && token ? (
          <form className="customer-form" onSubmit={(event) => { void onResetPassword(event); }}>
            <label>
              New password
              <input autoComplete="new-password" type="password" value={password}
                onChange={(event) => onPasswordChange(event.target.value)} minLength={12} maxLength={256} required />
              <span className="customer-field-hint">Use at least 12 characters.</span>
            </label>
            <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
              {submitting ? 'Updating…' : 'Update password'}
            </button>
          </form>
        ) : null}
        {route === 'reset' && !token ? (
          <div className="customer-alert customer-alert--error" role="alert">This reset link is invalid. Request a new one below.</div>
        ) : null}
        <p className="customer-auth-switch"><Link to="/customer/login">Return to sign in</Link></p>
        {route !== 'forgot' ? <p className="customer-auth-switch"><Link to="/customer/forgot-password">Forgot password?</Link></p> : null}
      </section>
    </main>
  );
}

type CustomerAuthenticationPageProps = {
  registration: boolean;
  fields: CustomerAuthFields;
  error: string;
  notice: string;
  emailVerificationNeeded: boolean;
  submitting: boolean;
  onFieldChange: (field: keyof CustomerAuthFields, value: string) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
};

export function CustomerAuthenticationPage({
  registration,
  fields,
  error,
  notice,
  emailVerificationNeeded,
  submitting,
  onFieldChange,
  onSubmit,
}: CustomerAuthenticationPageProps) {
  return (
    <main className="customer-portal">
      <section className="customer-auth-card" aria-labelledby="customer-auth-title">
        <div className="customer-eyebrow">Voicednut workspace</div>
        <h1 id="customer-auth-title">{registration ? 'Create your account' : 'Welcome back'}</h1>
        <p className="customer-muted">
          {registration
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
        <form className="customer-form" onSubmit={(event) => { void onSubmit(event); }}>
          {registration ? (
            <>
              <label>
                Your name
                <input autoComplete="name" value={fields.display_name}
                  onChange={(event) => onFieldChange('display_name', event.target.value)}
                  minLength={2} maxLength={80} required />
              </label>
              <label>
                Workspace name
                <input autoComplete="organization" value={fields.organization_name}
                  onChange={(event) => onFieldChange('organization_name', event.target.value)}
                  minLength={2} maxLength={100} required />
              </label>
            </>
          ) : null}
          <label>
            Email
            <input autoComplete="email" type="email" value={fields.email}
              onChange={(event) => onFieldChange('email', event.target.value)} maxLength={254} required />
          </label>
          <label>
            Password
            <input autoComplete={registration ? 'new-password' : 'current-password'} type="password"
              value={fields.password} onChange={(event) => onFieldChange('password', event.target.value)}
              minLength={registration ? 12 : 1} maxLength={256} required />
            {registration ? <span className="customer-field-hint">Use at least 12 characters.</span> : null}
          </label>
          <button className="customer-button customer-button--primary" type="submit" disabled={submitting}>
            {submitting ? 'Please wait…' : registration ? 'Create account' : 'Sign in'}
          </button>
        </form>
        <p className="customer-auth-switch">
          {registration ? 'Already have an account?' : 'New to Voicednut?'}{' '}
          <Link to={registration ? '/customer/login' : '/customer/register'}>
            {registration ? 'Sign in' : 'Create an account'}
          </Link>
        </p>
        {!registration ? <p className="customer-auth-switch"><Link to="/customer/forgot-password">Forgot password?</Link></p> : null}
        <p className="customer-muted customer-small">Customer accounts use separate credentials from Telegram operator access.</p>
      </section>
    </main>
  );
}
