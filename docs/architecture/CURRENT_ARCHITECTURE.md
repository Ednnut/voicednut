# Current Architecture

**Snapshot:** 2026-12-03. This document describes the implementation in the current repository working tree, not a deployed environment. It complements the historical baseline in [`../audit-report.md`](../audit-report.md), the phase status in [`./IMPLEMENTATION_ROADMAP.md`](./IMPLEMENTATION_ROADMAP.md), and the customer API detail in [`../customer-accounts.md`](../customer-accounts.md).

## Runtime composition

- **API:** A single Express/Node.js application centered in [`api/app.js`](../../api/app.js). It owns voice orchestration, telephony/websocket handling, webhook registration, provider selection, the customer API, and several operational services. Call, status, and provider webhook routes are registered through [`api/services/callRoutes.js`](../../api/services/callRoutes.js), [`api/services/statusRoutes.js`](../../api/services/statusRoutes.js), and [`api/services/webhookRoutes.js`](../../api/services/webhookRoutes.js).
- **Persistence:** The API uses SQLite through [`api/db/db.js`](../../api/db/db.js). Schema creation and additive compatibility updates run from `createEnhancedTables()` during database initialization. The Telegram bot has its own process and database module; customer workspaces are not Telegram identities.
- **Mini App:** A Vite/React application. [`miniapp/src/components/App.tsx`](../../miniapp/src/components/App.tsx) uses `HashRouter`; operator/admin routes and `/customer/*` are separate route surfaces. The customer client is in [`miniapp/src/services/customerAccounts/customerApi.ts`](../../miniapp/src/services/customerAccounts/customerApi.ts), and the customer UI is in [`miniapp/src/pages/CustomerWorkspacePage.tsx`](../../miniapp/src/pages/CustomerWorkspacePage.tsx).
- **Telegram bot:** A separate Grammy process under [`bot/`](../../bot/). It retains existing operator conversations and workflows and does not authenticate customer accounts.

## Identity and tenant boundaries

There are separate credentials and authorization paths:

| Surface | Identity and authorization | Scope |
| --- | --- | --- |
| Operator/API operations | Existing HMAC middleware, admin token, and Telegram/operator authorization in the API and bot | Operational routes and legacy call workflows |
| Telegram Mini App | Existing Telegram Mini App session and role/capability checks | Operator dashboard and command workspaces |
| Customer API | `CUSTOMER_SESSION_SECRET` signed bearer session; current account, organization, membership, status, and session version are reloaded from SQLite | Only the authenticated organization and its explicitly owned resources |

The customer namespace is mounted at `/api/customer` and bypasses the internal HMAC layer; its own router applies customer authentication after public, rate-limited registration/login/verification/recovery endpoints. Authentication limits use a keyed IP digest and the existing SQLite rate-limit counter, which is shared only among workers using the same database file. Registration is disabled by default. Email verification and reset tokens are single-use and stored hashed; both verification and password reset increment the account session version to revoke prior tokens. Existing unverified customer rows remain unverified through migration, and their prior tokens cannot access protected routes.

`organizations` and `organization_memberships` define workspace access; `customer_agents` has a required organization owner. Customer agent create/edit writes immutable numbered `customer_agent_versions` rows; owners can restore prior content by creating another revision and mark the latest revision as published in the workspace. Immutable `customer_agent_publications` records provide publication history. This marker does not deploy provider settings, change an active runtime, or enable live customer calls. Existing agents get one baseline snapshot at migration time, while historical calls are not assigned either an organization or version. New staging calls persist their exact version ID in `calls` and `customer_call_usage`. Customer agent queries include the current organization in their predicates. Calls may have nullable `organization_id`, `customer_agent_id`, and `customer_agent_version_id`; no historical call is implicitly assigned to a workspace. Customer call, transcript, recording-metadata, and usage routes first restrict through owned call or usage rows. Customer agent settings are limited to name, description, prompt, and first message. Provider credentials, language/voice selection, operator scripts, tools, arbitrary URLs, provider deployment, and general customer call initiation are not exposed.

## Voice and call lifecycle

The API contains existing telephony adapters for Twilio, Plivo, Vonage, and Speko, with provider selection and provider-specific request/webhook logic. `registerCallRoutes()` registers outbound and history routes; `registerWebhookRoutes()` registers provider lifecycle and callback routes with their provider-specific signature validators. The application has an Express WebSocket endpoint at `/connection` for telephony media. Provider-specific runtime handlers pass media into speech services, persist transcript turns, generate assistant turns, synthesize audio, and manage stream/call cleanup. These paths are implemented in the large runtime module [`api/app.js`](../../api/app.js) and should not be mistaken for a provider-neutral gateway service.

The customer staging test-call endpoint is owner-only and disabled unless its staging gates pass. It loads the latest saved agent revision by both agent ID and authenticated workspace, validates an allowlisted destination and idempotency key, reserves a workspace usage attempt with that revision ID, and passes server-derived ownership into the existing `placeOutboundCall()` path. That path persists the call with the trusted organization, agent, and version IDs before provider submission. It uses the configured Speko agent, not a customer-selected provider configuration. A real call, audio exchange, or customer transcript has not been verified in staging.

Existing call records, `call_transcripts`, call-state/runtime-state tables, and post-call processing store lifecycle and conversation data. Customer-visible history is limited to explicitly assigned records; no ownership backfill from phone number, Telegram ID, or prompt is performed. Recording access returns allowlisted metadata rather than a media URL.

## Tool execution and integrations

Operator call tools are generated through [`api/functions/DynamicFunctionEngine.js`](../../api/functions/DynamicFunctionEngine.js) and executed through [`api/functions/FunctionExecutionService.js`](../../api/functions/FunctionExecutionService.js). A persisted-call authorizer checks the stored call before model-originated tool execution. Customer-owned calls fail closed and receive an empty tool/function system; provider-side customer tool execution is not enabled. See [`./TOOL_EXECUTION_SECURITY.md`](./TOOL_EXECUTION_SECURITY.md) for the current security boundary and remaining policy gaps.

The API also has SMS and email services, CRM/post-call automation, and Stripe, PayPal, and Square payment-link integrations. These are operational integrations, not evidence of Voicednut subscription billing or customer plan enforcement. Customer account emails reuse the existing queued `EmailService`; external delivery has not been tested in this implementation increment.

## Deployment and evidence

The repository CI workflow validates the Mini App, API, and bot before its configured deployment job. Current local checks report 385 API tests passing, 19 focused customer-account tests passing, four customer-auth preflight tests passing, and Mini App softphone tests, contract validation, lint, and production build passing. The offline customer-auth preflight reports missing local launch configuration; it sends no email. The Mini App build retains an existing warning for the LiveKit bundle exceeding 500 kB. Local tests mock mail and voice providers; no live email, telephony call, deployment, or production database mutation was performed.

## Explicitly incomplete or unverified

- Live staging voice acceptance is unmet; it requires staging provider credentials, approved test destination, operator approval, and persisted audio/call/transcript evidence.
- Email queueing is implemented, but delivery, sender-domain configuration, inbox placement, and recovery support operations need environment-level verification.
- Usage records cover staging call attempts/status/duration; customer cost attribution and hard plan limits are not established.
- Customer tools remain deny-all. Tenant-owned knowledge, agent tool allowlists, and unified approval/risk policies are not implemented.
- Customer accounts are separate from operator auth, but the bearer session is stored in browser `sessionStorage`; an XSS in the Mini App could access it.
- Provider-neutral capabilities, provider deployment and version-aware evaluation, dedicated voice gateway, browser voice, and stable public versioned API remain incomplete.
