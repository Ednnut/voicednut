# Customer Accounts and Tenant Isolation

**Status: PARTIAL.** Two-account workspace creation, negative cross-tenant API tests, email verification, and password recovery pass local API tests. A disabled-by-default, staging-only owner test-call path binds saved customer prompts and workspace ownership into the existing Speko outbound path. No real customer staging call has been performed, and this is not a general-availability claim.

## Scope

This change adds a customer-account foundation to the existing Express API and Telegram Mini App. Customer accounts do not authenticate through Telegram operator identity, the Mini App allowlist, or `x-admin-token`. The new API uses password authentication and signed bearer sessions with an independently configured `CUSTOMER_SESSION_SECRET`.

This is a foundation, not a complete self-service voice product. Customers can register (when explicitly enabled and email delivery is configured), create, edit, and archive workspace-owned agent configurations, view only calls assigned to their current workspace, and read workspace usage and supported transcript/recording metadata. Accounts must verify their email before login. Verification and password-reset links are single-use, expire after 30 minutes, and are stored hashed in the customer database. Password reset increments the account session version and invalidates previously issued customer sessions. These emails use the existing queued EmailService; local tests inject a mock and do not send mail. Provider configuration, operator call scripts, global admin functions, and legacy Telegram call flows remain operator-only.

## Identity and membership model

- `customer_users` stores an email, display name, account status, verified-email timestamp, session version, and a salted `scrypt` password hash. Passwords are never stored in plaintext.
- `customer_auth_tokens` stores SHA-256 hashes for email-verification and password-reset tokens; raw tokens are only sent through the configured email queue. Expired, consumed, and superseded tokens cannot be used.
- `organizations` stores a workspace and its original owner identity.
- `organization_memberships` is the authorization source for current workspace access. It supports only `owner` and `member` roles. Owners can rename a workspace and add an already registered customer. Members can read workspace details and use the customer agent/call/usage APIs.
- `customer_session_revocations` stores revoked session IDs until expiry. Sessions are short-lived signed tokens; account, organization, and membership status are reloaded on each request rather than trusted from token claims.
- `customer_agents` stores customer-authored agent configuration with a required `organization_id`. Every read or mutation includes the authenticated organization in its SQL predicate.
- `calls.organization_id` and `calls.customer_agent_id` are nullable migration fields. The staging test-call path writes both trusted IDs before provider submission. Customer call and usage reads require an exact organization match. Transcript turns join through an organization-filtered call. Recording metadata is queried only after the same call ownership check and is allowlisted; the customer API never returns a recording URL.
- `customer_call_usage` durably reserves one idempotent test-call attempt per workspace key and applies the UTC-day workspace attempt cap before provider submission. Terminal provider status and duration updates are synchronized from the existing call-status persistence method.

The database migration leaves existing Telegram/operator calls with `organization_id = NULL`. It does not infer customer ownership from phone numbers, Telegram IDs, prompts, or any other legacy field. Legacy `call_templates` remain operator resources and are not exposed through the customer API. No customer integration-secret store exists yet; provider credentials and integrations continue to use the existing server/operator configuration.

## Authentication and API behavior

The API route reference is in [`api/README.md`](../api/README.md). Customer endpoints are mounted under `/api/customer` and use `Authorization: Bearer <token>`. The customer namespace bypasses the API's internal HMAC middleware because customers cannot hold the server HMAC key; each defined route applies customer authentication except registration, login, verification, resend, and password recovery/reset. These authentication endpoints use the configured durable SQLite-backed IP limiter; the shared global limiter also applies.

Registration creates the user, organization, owner membership, and hashed verification token in one SQLite transaction. Registration is disabled unless `CUSTOMER_REGISTRATION_ENABLED=true`; an HTTPS `CUSTOMER_PUBLIC_URL` and working existing EmailService sender are also required. Registration, verification resend, and password-reset requests return generic responses to reduce account enumeration. Login returns `customer_email_unverified` only after a valid password is supplied for an unverified account, and protected requests reject any older unverified session. `POST /email/verify` consumes a valid token, increments the account session version to invalidate pre-verification tokens, and establishes the first verified session. `POST /password/forgot` queues a reset link only for a verified active account; `POST /password/reset` validates the new password, consumes the token, and invalidates all existing sessions. Login accepts an optional `organization_id` when the user has multiple active memberships. `POST /workspace/switch` verifies membership before issuing a token for the selected workspace. Logout revokes the presented session. Account suspension, organization suspension, membership suspension/removal, revoked tokens, and expired tokens prevent protected API use.

Before configuring a customer launch environment, run `npm run preflight:customer-auth` from `api/`. This offline check validates that the customer session secret is unique from API/admin/Mini App secrets and at least 32 characters, the customer app URL uses HTTPS, the selected SendGrid or Mailgun credentials are present, and the sender domain is explicitly allowlisted. It prints no secret values, makes no network requests, sends no emails, and never changes the registration switch. A passing configuration check is not launch acceptance: explicitly approved non-production verification and password-reset delivery, deployment rate-limit topology, and support operations must still be confirmed separately. Keep registration disabled until those manual gates pass.

Foreign or unknown agents, calls, transcripts, and recording metadata return the same `404` response so the API does not reveal whether a resource exists in another workspace. Workspace membership is checked server-side on every request. The Mini App keeps its customer bearer token in `sessionStorage`, separate from the existing operator Mini App session cache.

## Mini App

Open `#/customer/login` to sign in, `#/customer/register` to register, `#/customer/verify-email` to verify or resend verification, `#/customer/forgot-password` to request recovery, and the emailed `#/customer/reset-password` link to set a new password. `#/customer` is the protected workspace view. The customer view displays the current profile and workspace, member role, customer-owned agent configurations, recent workspace-owned calls, and aggregate usage. It includes loading, error, and empty states. The existing dashboard and Telegram command routes remain available through their existing authorization flow; a customer token cannot satisfy Telegram Mini App session validation or admin-token validation.

The agent panel supports create, edit, and soft archive. It validates fields in the browser for quick feedback and the API repeats all validation before persistence. The optional owner-only staging test-call control is returned by `/me` only when the API's staging feature gate is on. The control asks for explicit confirmation before starting a real PSTN call and preserves the same idempotency key after an uncertain response. Provider selection and credentials remain server-controlled.

Customer agent create and edit operations append immutable, numbered configuration snapshots in `customer_agent_versions`. `GET /agents/:agentId/versions` returns history only after checking the agent belongs to the current organization. Owners can `POST /agents/:agentId/rollback` with `{ "version": <number> }`; rollback copies the selected snapshot into the mutable agent row and appends a new revision that records its source. Owners can `POST /agents/:agentId/publish` with `{}` to mark the latest revision as the workspace-published version. Publication events and version rows cannot be updated or deleted. Edits and rollbacks after publication are shown as unpublished changes. This publish marker does not deploy provider configuration, change an active call, or enable general customer calls; version-aware evaluation and deployment remain unavailable. Existing customer agents receive one baseline snapshot from their current saved configuration; earlier edits cannot be reconstructed. Existing calls remain unversioned. New staging calls load a saved snapshot and persist its version ID in both the call record and usage reservation, so later agent edits do not rewrite the configuration associated with that call.

Agent and revision responses also include a read-only `agent_configuration` projection using schema version 1, shared with the operator call-template mapping. Customer writes remain limited to `name`, `description`, `system_prompt`, and `first_message`; provider, voice, tools, payment, and workflow fields remain unsupported. This projection is derived from existing customer columns and adds no database columns. New gated test calls persist this exact projection in their immutable `call_created` state alongside the `customer_agent_version_id`. See [`architecture/AGENT_CONFIGURATION_CONTRACT.md`](./architecture/AGENT_CONFIGURATION_CONTRACT.md).

Agent detail reads return an `ETag` in the form `"customer-agent:<encoded-agent-id>:v<version>"`. `PATCH /agents/:agentId` requires that exact tag in `If-Match`: a stale version receives `409 customer_agent_version_conflict` and is not written; a missing precondition receives `428 agent_version_precondition_required`. The check and revision write run in the same immediate SQLite transaction. The customer Mini App sends the loaded version and preserves the draft form contents after a conflict. No schema migration is needed.

## Customer agent API and supported settings

`GET` and `POST /api/customer/agents`, `GET` and `PATCH /api/customer/agents/:agentId`, and `DELETE /api/customer/agents/:agentId` all require the current customer session. Every query and mutation includes the authenticated `organization_id`; a foreign or archived agent returns the same `404` response. `DELETE` marks a row archived and does not physically remove it.

The accepted configuration fields are:

| Field | Validation |
|---|---|
| `name` | Required on create; 2–80 trimmed characters |
| `description` | Optional; up to 500 characters; an empty value clears it |
| `system_prompt` | Required on create; 1–12,000 trimmed characters |
| `first_message` | Required on create; 1–1,000 trimmed characters |

The combined persisted configuration is capped at 16 KiB of UTF-8 data. Partial updates validate the resulting row size in the database update predicate, so simultaneous updates cannot bypass the aggregate cap. Unknown fields are rejected. Provider, language, voice, status activation, tool, integration, credential, webhook, and URL settings are not supported by this customer API. This keeps provider credentials and the existing operator-managed voice configuration server-side and prevents customers from submitting arbitrary internal URLs or tool instructions as executable settings. Existing Speko and telephony catalogs remain available only through their operator-managed routes.

The test-call route loads the saved agent prompt and first message under the authenticated organization, fixes the provider to the globally configured Speko agent, and delegates idempotent reservation, replay/recovery and result persistence to `CustomerStagingCallService`. The route still applies the session/owner gates and validates the destination/request before dispatch. Calls use server-derived ownership, get an empty Voicednut function/tool context, and fail closed unless the configured provider agent has no available tools. The Speko tool webhook independently rejects every organization- or customer-agent-owned call before callback reservation or dispatch. The staging path is verified with mocked route tests only; it is not accepted as live voice until a real approved staging call and persisted call evidence are reviewed.

## Staging test-call API and configuration

`POST /api/customer/agents/:agentId/test-call` is owner-only and requires the current customer bearer token, an `Idempotency-Key` header (12–128 allowlisted characters), and a body containing only `{ "number": "+1555…" }`. The agent is loaded by both agent ID and the authenticated organization. The destination must exactly match the server-side staging allowlist. Extra caller-controlled provider, prompt, tool, URL, user, or organization fields are rejected. Requests are additionally limited by the API IP limiter and a durable per-workspace UTC-day attempt limit (1–20).

The route is unavailable unless all of these are true: `NODE_ENV=staging`, `CUSTOMER_STAGING_CALLS_ENABLED=true`, valid `CUSTOMER_STAGING_CALL_ALLOWED_NUMBERS`, a daily limit from 1 through 20, `CALL_PROVIDER=speko`, Speko enabled with API key, agent ID, valid webhook secret, a finite positive `SPEKO_MONTHLY_SPEND_LIMIT_USD`, and `SPEKO_MAX_DURATION_SECONDS` between 30 and 300. The existing Speko pre-call budget check remains in force. It is a provider-global monthly threshold checked before submission, not per-workspace cost attribution or a strict in-flight financial reservation. Keep this feature disabled in production and do not configure general customer traffic.

For each request, the database reserves a hashed idempotency key and request hash before calling Speko; the stable provider idempotency key allows recovery through the existing Speko path. A definite failure consumes the attempt and requires a new key for another attempt. An uncertain response must be retried with the same key. The workspace daily limit counts attempts, including uncertain and definite failed attempts. The call record is pre-created with trusted organization and agent IDs before provider submission. Customer-call tools remain deny-all; use only a provider agent with no available tools.

Set `VITE_API_BASE_URL` (or the existing `VITE_API_BASE`) to the API origin when the Mini App and API are hosted on different origins. Add that exact frontend origin to `CORS_ORIGINS` in the API environment. Requests use bearer headers and do not rely on cross-site cookies.

## Configuration checklist

1. Generate a unique `CUSTOMER_SESSION_SECRET` with at least 32 characters, such as `openssl rand -hex 32`. Do not reuse `API_SECRET`, `MINI_APP_SESSION_SECRET`, `ADMIN_API_TOKEN`, or provider credentials.
2. Keep `CUSTOMER_REGISTRATION_ENABLED=false` until registration, rate limits, account recovery, and staging configuration have been reviewed. Set it to `true` only in the intended customer environment.
3. Set `CUSTOMER_PUBLIC_URL` to the HTTPS customer Mini App origin/base path. Configure the existing EmailService provider and verified sender (`EMAIL_DEFAULT_FROM`) so queued verification and reset emails can be delivered.
4. Set `CUSTOMER_SESSION_TTL_SECONDS` to the desired short session lifetime (default `3600`).
5. Set `CUSTOMER_AUTH_RATE_LIMIT_WINDOW_MS` and `CUSTOMER_AUTH_RATE_LIMIT_MAX` if the default limit of 10 authentication requests per 15 minutes per client IP is not appropriate. Do not disable the limiter. The counter is shared only by workers using the same SQLite database.
6. Configure `CORS_ORIGINS` and `VITE_API_BASE_URL` for the actual deployment origins. HTTPS is required for a production customer-facing deployment.
7. Apply the existing startup migration by deploying the updated API or running the API database initialization in a backed-up non-production environment first. Existing customer accounts gain nullable `email_verified_at` and `session_version=0`; they must verify their email before the next login and can request a resend. Existing customer agents gain a one-time baseline version from their current saved fields; historical edits and calls are not reconstructed.
8. For staging voice only, set `NODE_ENV=staging`, install staging Speko API key/agent/webhook credentials through the secret store, set a positive finite `SPEKO_MONTHLY_SPEND_LIMIT_USD`, cap `SPEKO_MAX_DURATION_SECONDS` at 300, configure exact operator-approved test destinations, and choose a low `CUSTOMER_STAGING_CALL_DAILY_LIMIT` (1–20). Leave `CUSTOMER_STAGING_CALLS_ENABLED=false` until an operator explicitly enables the reviewed staging deployment. Never copy these settings into production.

## Validation

The focused tests in [`api/tests/integration/customerAccountRoutes.test.js`](../api/tests/integration/customerAccountRoutes.test.js) cover registration and email verification, hashed/single-use/expired tokens, password reset and session invalidation, invalid credentials, concurrent registration, configured auth rate limiting, session expiry/revocation, suspension, owner/member roles, workspace membership, cross-tenant agents and calls/transcripts/recording metadata, agent validation, staging-call owner/destination/tool checks, idempotency, durable usage limits, uncertain retry, additive migration compatibility, and operator/customer separation. They use in-memory and temporary SQLite databases with a mocked email queue and make no provider or email network calls.

Validation performed for account recovery and existing staging-call/customer workspace behavior:

- Focused customer API integration tests (`npx mocha tests/integration/customerAccountRoutes.test.js`): **19 passing**.
- Customer-auth offline preflight tests (`npx mocha tests/security/customerAuthPreflight.test.js`): **4 passing**.
- Full API suite (`npm test` in `api`): **385 passing**, including the customer-auth preflight, agent revisions, and Speko outbound recovery coverage.
- Mini App lint (`npm run lint`): **passed**.
- Mini App TypeScript/production build (`npm run build`): **passed**; Vite reported the existing LiveKit chunk-size warning (>500 kB).
- Mini App contract validation (`npm run validate:contracts`): **passed**, validating the existing 10 operator command-page contracts.
- `git diff --check`: **passed**.
- No live/staging provider call or production mutation was performed. Route tests use an injected mock call initiator; this does not verify actual provider audio exchange, transcript, or live persistence.

The local configuration gate was inspected without printing secret values: `NODE_ENV` is unset, the staging-call feature is disabled, there are no allowlisted staging destinations or attempt limit, and the Speko API key, agent ID, valid webhook secret, and positive monthly spend limit are not configured. `CALL_PROVIDER` is also unset in this local environment and must explicitly be `speko` in the staging deployment. These missing requirements and the lack of per-call operator approval block live staging acceptance; no external call was attempted.

The route tests verify that ownership columns and idempotent usage records are persisted before an injected provider result is accepted, and that call status/duration update the usage row. They do not prove that Speko actually received, processed, or returned audio. The live voice acceptance criterion remains unmet.

## Migration and rollback considerations

Migration is additive and follows the API's existing idempotent startup schema pattern (`CREATE TABLE IF NOT EXISTS`, conditional `ALTER TABLE`, and `CREATE INDEX IF NOT EXISTS`). Existing rows and operator data are preserved. Existing customer rows gain nullable `email_verified_at` and `session_version DEFAULT 0`; no email is automatically treated as verified. Existing customer agents receive one baseline immutable version reflecting the current configuration only, plus nullable publication-pointer columns. `customer_agent_publications` stores immutable publication events with restrictive foreign keys. New nullable `customer_agent_version_id` columns preserve version references for new calls and usage reservations; historical calls remain unversioned and no call is backfilled or attributed to a customer workspace. `customer_call_usage` and `customer_auth_tokens` are retained additively.

Before deployment, make and verify a SQLite backup using the deployment's normal backup procedure. Rollback should first disable customer registration, then roll back the API code. Do not drop the new tables or call columns as part of routine rollback: they contain customer accounts, immutable agent revisions/publications, and version references. The version/publication immutability triggers intentionally prevent update/delete; a destructive schema rollback needs an explicitly reviewed data export and migration. Code rollback leaves the additive schema in place and existing operator flows continue to use their prior fields.

## Known limitations before general availability

- No general customer voice-call access, provider/voice/language selection, provider credential management, recording playback, integration/tool settings, organization-level provider cost attribution, or billable metering. Staging test calls use one globally configured Speko agent and tools are deny-all; per-organization tool authorization and knowledge isolation are not implemented.
- Agent revision history, workspace publication markers, and owner rollback are available in the customer workspace. Provider deployment and version-aware evaluation are not implemented; publication does not activate a live agent.
- No account deletion, member removal, or member invitation email flow. Owners can add only an already registered account; members may be removed by an authorized operational database process.
- Legacy calls and operator templates remain unowned and operator-only until a trusted, explicit migration or customer workflow assigns them.
- API bearer tokens are short-lived and held in browser `sessionStorage`; an XSS vulnerability in the Mini App could access the active token. A pending staging-call idempotency key is also held in `sessionStorage` for safe same-key retries.
- Email sending remains dependent on the existing EmailService provider and sender configuration; the local flow queues messages but does not prove external delivery or inbox placement. The durable IP counter is shared by API workers using one SQLite file, but separate databases/deployments do not share limits.

Do not describe tenant isolation as covering resources that are not available through the customer API. Before enabling broad customer traffic, verify deployment secrets, actual email delivery, CORS/rate-limit topology, build organization-level provider cost attribution and plan enforcement, and verify a real staging call with audio exchange plus persisted call/transcript evidence under explicit operator approval. The mocked staging-route tests do not satisfy the live-call acceptance criterion.
