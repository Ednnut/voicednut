# Current Architecture

**Snapshot:** 2026-12-15. This document describes the implementation in the current repository working tree, not a deployed environment. It complements the historical baseline in [`../audit-report.md`](../audit-report.md), the phase status in [`./IMPLEMENTATION_ROADMAP.md`](./IMPLEMENTATION_ROADMAP.md), and the customer API detail in [`../customer-accounts.md`](../customer-accounts.md).

## Runtime composition

- **API:** A single Express/Node.js application composed in [`api/app.js`](../../api/app.js). Route registrars live in [`api/routes/`](../../api/routes): calls, customer accounts, status, webhooks, and provider staging-readiness. Provider clients/policies are under [`api/providers/`](../../api/providers); speech/media runtime classes are under [`api/gateway/`](../../api/gateway); existing email, SMS, CRM, payment-link, and post-call automation implementations are under [`api/integrations/`](../../api/integrations). The composition root still owns many inline admin, call-script, Mini App, email, and SMS routes and most call/WebSocket orchestration, so the API is reorganized but not yet a thin composition-only entry point.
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

`organizations` and `organization_memberships` define workspace access; `customer_agents` has a required organization owner. Customer agent create/edit writes immutable numbered `customer_agent_versions` rows; owners can restore prior content by creating another revision and mark the latest revision as published in the workspace. Customer-agent detail reads return a version-specific `ETag`; updates require that tag in `If-Match`, and a stale concurrent edit is rejected without writing a new version. The customer Mini App sends the version loaded when editing began. Immutable `customer_agent_publications` records provide publication history. This marker does not deploy provider settings, change an active runtime, or enable live customer calls. Existing agents get one baseline snapshot at migration time, while historical calls are not assigned either an organization or version. New staging calls persist their exact version ID in `calls` and `customer_call_usage`. Customer agent queries include the current organization in their predicates. Calls may have nullable `organization_id`, `customer_agent_id`, and `customer_agent_version_id`; no historical call is implicitly assigned to a workspace. Customer call, transcript, recording-metadata, and usage routes first restrict through owned call or usage rows. Customer agent settings are limited to name, description, prompt, and first message. Provider credentials, language/voice selection, operator scripts, tools, arbitrary URLs, provider deployment, and general customer call initiation are not exposed.

## Voice and call lifecycle

The API contains existing telephony adapters for Twilio, Plivo, Vonage, and Speko, with provider selection and provider-specific request/webhook logic. `registerCallRoutes()` in [`api/routes/calls.js`](../../api/routes/calls.js) registers outbound and history routes; [`api/routes/webhookRoutes.js`](../../api/routes/webhookRoutes.js) registers provider lifecycle and callback routes with their provider-specific signature validators. The read-only staging readiness endpoints are registered from [`api/routes/providers.js`](../../api/routes/providers.js). Speech/media runtime classes now live in [`api/gateway/`](../../api/gateway), while provider implementations live in [`api/providers/`](../../api/providers). The Express WebSocket endpoint and most call orchestration, persistence, runtime wiring, and other route handlers remain in [`api/app.js`](../../api/app.js); a full provider-neutral gateway lifecycle has not been extracted.

The customer staging test-call endpoint is owner-only and disabled unless its staging gates pass. It loads the latest saved agent revision by both agent ID and authenticated workspace, validates an allowlisted destination and idempotency key, reserves a workspace usage attempt with that revision ID, and passes server-derived ownership into the existing `placeOutboundCall()` path. That path persists the call with the trusted organization, agent, and version IDs before provider submission. It uses the configured Speko agent, not a customer-selected provider configuration. A real call, audio exchange, or customer transcript has not been verified in staging.

Existing call records, `call_transcripts`, call-state/runtime-state tables, and post-call processing store lifecycle and conversation data. Customer-visible history is limited to explicitly assigned records; no ownership backfill from phone number, Telegram ID, or prompt is performed. Recording access returns allowlisted metadata rather than a media URL.

## Tool execution and integrations

Operator call tools are generated through [`api/functions/DynamicFunctionEngine.js`](../../api/functions/DynamicFunctionEngine.js) and executed through [`api/functions/FunctionExecutionService.js`](../../api/functions/FunctionExecutionService.js). Persisted-call authorization now lives in [`api/core/callToolAuthorization.js`](../../api/core/callToolAuthorization.js); the Speko tool callback is in [`api/functions/spekoAgentToolService.js`](../../api/functions/spekoAgentToolService.js) and is registered through the webhook route module. Customer-owned calls fail closed and receive an empty tool/function system; provider-side customer tool execution is not enabled. See [`./TOOL_EXECUTION_SECURITY.md`](./TOOL_EXECUTION_SECURITY.md) for the current security boundary and remaining policy gaps.

The API also has SMS and email services, CRM/post-call automation, and Stripe, PayPal, and Square payment-link integrations under [`api/integrations/`](../../api/integrations). Payments are retained in an additional `integrations/payments/` support boundary because those implementations already exist; they are not evidence of Voicednut subscription billing or customer plan enforcement. Customer account emails reuse the existing queued `EmailService`; external delivery has not been tested in this implementation increment.

## Implemented directory boundaries

```text
api/
  agents/PersonaManager.js
  core/callToolAuthorization.js, voiceRuntimeControl.js
  providers/providerExclusivePolicy.js, providerFlowPolicy.js, providerPreflight.js,
           providerState.js, stt/, telephony/
  gateway/                 # voice/media runtime classes
  functions/                # dynamic tools, Dating.js, FlowMetadata.js, profiles,
                             # ConnectorRegistry.js, ConnectorPacks.js
  evaluation/postCallQaService.js
  observability/            # call canary/diagnostics and Speko readiness evidence
  integrations/{crm,email,payments,postCallAutomation,sms}/
  middleware/                # existing auth, rate-limit, signature middleware
  routes/                    # route registrars plus thin legacy re-exports
  db/, scripts/, utils/, config.js, app.js
  tests/{agents,connectors,database,integration,payments,providers,security,setup}/
```

The old `api/adapters/` and `api/services/` entry points, old voice-service paths under `api/routes/`, lowercase connector filenames, and `api/functions/PersonalityEngine.js` are compatibility re-exports only. Application and test imports use canonical paths. Telegram consumers of `api/functions/Dating.js` and `api/functions/FlowMetadata.js` remain unchanged. Remove a compatibility entry only after a repository-wide consumer check and a deprecation window show no external imports depend on it.

## Deployment and evidence

The final local API suite reports **466 passing tests**; the Bot suite passes; and `miniapp`'s `validate:prod` passes its three softphone checks, 10-command-page contract validation, lint, and production build. Vite retains the existing LiveKit chunk-size warning (575.28 kB). This directory migration made no database schema or startup-order changes and performed no live email, telephony call, deployment, or production database mutation. No staging preflight was rerun because no staging configuration change was made.

## Explicitly incomplete or unverified

- Live staging voice acceptance is unmet; it requires staging provider credentials, approved test destination, operator approval, and persisted audio/call/transcript evidence.
- Email queueing is implemented, but delivery, sender-domain configuration, inbox placement, and recovery support operations need environment-level verification.
- Usage records cover staging call attempts/status/duration; customer cost attribution and hard plan limits are not established.
- Customer tools remain deny-all. Tenant-owned knowledge, agent tool allowlists, and unified approval/risk policies are not implemented.
- Customer accounts are separate from operator auth, but the bearer session is stored in browser `sessionStorage`; an XSS in the Mini App could access it.
- Provider-neutral capabilities, provider deployment and version-aware evaluation, dedicated voice gateway, browser voice, and stable public versioned API remain incomplete.
- `api/app.js` remains very large and still defines most Mini App/admin, call-script, email, and SMS HTTP handlers alongside process composition and voice lifecycle code. Extracting those route families and their database use cases remains follow-up work; no route behavior was moved without a focused contract test.
- `api/agents/` contains runtime persona adaptation plus a narrow customer `AgentService` and `AgentVersionManager`. These services own the existing customer-agent config use cases and immutable customer revisions/publication-marker/rollback operations. They do not unify operator call templates or provide provider deployment. `PromptManager` and provider-independent AgentDeployment are absent. `api/core/` has persisted-call authorization, voice runtime controls, the Speko staging destination policy, and shared outbound call admission, but no `AgentRegistry`, `SessionManager`, `VoiceOrchestrator`, or `EventBus` module.
- No organization-owned knowledge ingestion/retrieval, simulation/test-suite engine, metrics/cost service, MCP server, WhatsApp, or calendar integration exists. Their target directories/modules were not created as placeholders.

## Agent-centric architecture audit (2026-12-10)

The detailed source inventory and field-by-field migration map are in [`EXISTING_FEATURE_INVENTORY.md`](./EXISTING_FEATURE_INVENTORY.md). The current product/runtime does **not** yet have one agent configuration used everywhere:

- Customer `customer_agents` are workspace-owned and deliberately limited to name, description, system prompt, and first message. Immutable customer revisions and workspace publication markers exist, but publishing does not deploy or switch the call runtime.
- Operator `call_templates` remain a separate global store with provider pins, profile/objective metadata, DTMF/OTP/payment settings, review lifecycle, snapshot history, rollback, and a render-variable simulation endpoint. The admin Script Studio and Telegram `/scripts` flows still consume them.
- New operator template version snapshots include a derived `agent_configuration` v1 projection alongside original flat fields; customer-agent and revision responses expose the same shape as read-only derived data. Operator outbound and gated customer staging paths now consume that normalized shape for configuration fallbacks. The contract and mapping are in [`AGENT_CONFIGURATION_CONTRACT.md`](./AGENT_CONFIGURATION_CONTRACT.md). This does not merge ownership or lifecycle models or expand customer write permissions.
- `api/agents/PersonaManager.js` is the runtime `PersonalityEngine`, not a persisted AgentService. Profile/prompt adaptation, workflow metadata, call-template config, and customer-agent config are separate owners.
- The provider/runtime boundary is partially centralized in `providerFlowPolicy`, provider adapters and gateway classes, but call dispatch, inbound config construction and media sessions still use shared mutable state and inline handlers in `api/app.js`. The current provider capabilities are not a universal Agent configuration contract.
- `/api/personas` returns built-ins and `custom: []`; current bot create/edit/delete code targets write endpoints that are not registered. Treat custom persona management as unimplemented, not a working subsystem to migrate verbatim.

Preserve the operator APIs, scripts, records, bot commands and Mini App contracts while the target Agent Management path is designed. No destructive schema consolidation, broad module move, or new agent/runtime placeholder is approved by this audit. The code-only outbound-admission extraction was completed in a later user-directed increment; Release 1 staging acceptance still gates every live call and customer rollout. No provider request or PSTN call was made in that increment.

### Implementation update after the audit

[`api/agents/AgentService.js`](../../api/agents/AgentService.js) owns the current customer-agent configuration use cases; [`api/agents/AgentVersionManager.js`](../../api/agents/AgentVersionManager.js) owns customer revision creation/listing, publication markers and rollback-as-new-revision. `customerAccountRoutes.js` delegates to these services, including version selection for the gated staging test-call path. The gated test-call reservation, replay, provider dispatch and result reconciliation now live in [`CustomerStagingCallService.js`](../../api/agents/CustomerStagingCallService.js), while the route retains authentication, owner checks, request validation and response serialization. Public route paths and response shapes are preserved, SQL remains workspace-scoped, and the existing startup schema/migration behavior is unchanged. This remains a narrow customer-only seam: it does not merge operator `call_templates`, enable general customer calls, deploy provider agents, or satisfy staging voice acceptance.

[`api/core/outboundCallAdmission.js`](../../api/core/outboundCallAdmission.js) now owns opaque actor/destination key construction, durable reservation/error normalization, and admission finalization. `placeOutboundCall()` still decides when admission is required and retains provider dispatch/idempotency semantics. This extraction changes no database schema and does not authorize a live call.

[`api/agents/agentConfiguration.js`](../../api/agents/agentConfiguration.js) maps both basic customer-agent revisions and operator template fields to the same versioned, provider-neutral `agent_configuration` shape. New operator template snapshots persist it; customer APIs expose it as a derived read-only field reconstructed from immutable revision columns. Outbound operator-template calls, configured inbound calls, and gated customer staging calls record the projection in their existing immutable `call_created` state. Historical operator calls select a saved `call_template_versions` row when its requested version exists; provider binding and lifecycle remain separate. No schema migration occurred, and legacy calls are not backfilled.

The v1 shape guard validates exact nested keys and value types before a stored operator snapshot is used as runtime configuration. Invalid or unknown-version projections fall back to a projection rebuilt from that selected snapshot's legacy fields. Focused validation and full API regression tests cover this guard; it does not expand customer writes or provide provider deployment.
