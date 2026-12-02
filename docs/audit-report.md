# Voicednut Launch Readiness Audit

**Audit date:** 2026-12-02
**Scope:** repository implementation and safe local baseline checks
**Mode:** audit only; no application source files changed.

> **Historical baseline:** This report records the pre-customer-platform audit and its findings describe the repository at that audit point. Customer accounts, workspace isolation, customer agent CRUD, and staging-call route scaffolding were implemented afterward; account email verification and recovery are now also implemented. For current implementation status and remaining gates, see [`architecture/IMPLEMENTATION_ROADMAP.md`](./architecture/IMPLEMENTATION_ROADMAP.md), [`customer-accounts.md`](./customer-accounts.md), and [`staging-voice-acceptance.md`](./staging-voice-acceptance.md). Subscription billing and real staging voice acceptance remain incomplete.

## 1. Executive summary

Voicednut contains a substantial operational voice platform: an Express API, Telegram bot, Telegram Mini App admin console, SQLite persistence, outbound call orchestration, provider adapters, speech pipelines, call history, tools/connectors, webhook processing, and merchant payment-link integrations. The repository also has a broad automated regression suite.

It is **not ready to launch as a self-service subscription SaaS**. The stated customer journey starts with customer registration and ends with plan enforcement. The current sign-in and authorization model is centered on approved Telegram identities and operator/admin credentials. There is no customer account/organization lifecycle, tenant-owned agent workspace, SaaS subscription catalog, recurring subscription checkout, entitlement state, or plan limit enforcement. The payment integrations handle merchant payment flows associated with voice calls; they do not provide Voicednut subscription billing.

The smallest credible launch is an **operator-assisted, single-tenant voice service** using one deliberately selected provider path (Speko or Twilio), managed through the existing Telegram bot/admin surfaces, with call records and transcripts, and manually provisioned provider/billing access. That is materially smaller than the requested customer-led journey. A seven-day launch is **not realistic for the requested self-service paid product**. A restricted pilot could be achievable in seven days if credentials, legal/telephony setup, and a real-call staging window already exist, and if scope stays to one provider and administrator-managed onboarding.

No confirmed P0 vulnerability was established from repository evidence. A launch decision still requires production configuration review and real staging verification; local tests cannot prove provider account setup, carrier routing, live audio quality, or payment settlement.

## 2. Existing architecture

- **API:** Express application centered in [api/app.js](../api/app.js), with route/service helpers, providers in [api/adapters/](../api/adapters), speech and GPT services in [api/routes/](../api/routes), and configuration in [api/config.js](../api/config.js). The main file is very large and owns much of the stream and call lifecycle, which raises change and incident-debugging cost.
- **Persistence:** SQLite is initialized by [api/db/db.js](../api/db/db.js). It creates and evolves tables at startup using `CREATE TABLE IF NOT EXISTS` and conditional `ALTER TABLE` operations rather than a standalone versioned migration history. A separate SQLite DB in [bot/db/db.js](../bot/db/db.js) stores Telegram users, script revisions, and pending call attempts.
- **Voice:** Provider selection/configuration supports Speko, Twilio, Plivo, and Vonage paths. Adapter and provider regression tests exist. Twilio/Vonage can connect a media stream to Deepgram Voice Agent or a legacy STT → OpenRouter → TTS runtime, according to configuration. AWS Connect has no implementation evidence in the inspected source; no AWS Connect adapter, SDK dependency, or route was found.
- **Agent configuration:** The API supports call templates, versions, profiles/personas, prompts, and Speko agent management. This is a mixture of operator-managed templates and provider-side agent configuration, not a customer-owned agent workspace with tenant scoping.
- **Bot and Mini App:** The bot is a Grammy Telegram application with capability-based commands. The Mini App is a Vite/React admin console; its contract validation names command/admin workspaces rather than a customer onboarding, agent-building, subscription, or billing flow.
- **Payments:** Stripe, PayPal, and Square services persist merchant checkout/payment sessions and verify webhook signatures. Their configuration is opt-in. No Voicednut plan catalog or recurring subscription entitlement implementation was found.
- **Delivery:** GitHub Actions runs Mini App validation, API tests, and bot tests before a production SSH deployment. The deploy workflow scopes deployed worktrees to API and bot; Mini App deploy is separately configured for Vercel.

## 3. Feature implementation matrix

“WORKING” below means local behavior is covered by implementation/tests. It does not mean a live provider was exercised during this audit.

| Feature | Status | Evidence / limitation |
|---|---|---|
| Twilio outbound calls | PARTIAL | Call routes, Twilio SDK usage, signature middleware and provider paths exist. Tests cover call route behavior and signature URL behavior. No real call was initiated. |
| Twilio media streaming | PARTIAL | WebSocket stream handling, stream state, auth and recovery logic are implemented in `api/app.js`; no carrier-to-public-host stream was verified. |
| AWS Connect | MISSING | No adapter, package dependency, route, or implementation was found. |
| Vonage voice | PARTIAL | `VonageVoiceAdapter`, callback/signature handling, and configuration exist; adapters are locally tested, but no real provider call or assigned application/number was verified. |
| Plivo voice | PARTIAL | Adapter and tests exist; no live call was made. |
| Speko voice | PARTIAL | Extensive adapter, lifecycle, idempotency, reconciliation, readiness and management code/tests exist. Readiness code itself distinguishes local setup from provider evidence. No live provider/account readiness was verified. |
| Deepgram Voice Agent | PARTIAL | Runtime bridge and failover/canary controls exist. Effective use depends on production env flags and supported provider route. No live voice-agent session was run. |
| Legacy STT/GPT/TTS pipeline | PARTIAL | Deepgram transcription, OpenRouter streamed completions, tool calls and TTS modules are implemented. No live API-key call or real audio conversation was run. |
| OpenRouter calls | PARTIAL | OpenAI-compatible client/configuration and streaming/error controls exist in `api/routes/gpt.js`; no network model request was sent. |
| Agent/persona configuration | PARTIAL | Templates, versioning, profile packs, governance and Speko agent lifecycle routes exist. No customer account ownership model or customer-facing CRUD journey was found. |
| Call history and transcripts | PARTIAL | Calls/transcripts/states/outcomes are persisted and admin/bot call-log views exist. Records can carry `user_chat_id`, but the inspected schema has no organization/tenant owner, and the customer self-service journey is absent. |
| Telegram bot | PARTIAL | Commands, capability gates, conversations, admin flows and one operational test script exist. The bot is an operator interface, not account registration for a web customer product. |
| Mini App | PARTIAL | Production build, lint and contract checks pass; implemented as Telegram admin/operations UI. No email/password/OAuth registration or subscription checkout journey exists. |
| API authentication | PARTIAL | HMAC middleware protects internal API requests; Mini App sessions validate Telegram init data and use signed short-lived tokens; admin routes use admin tokens. This does not constitute customer authentication/tenant isolation. |
| Tenant isolation | MISSING for SaaS journey | No organizations, memberships, customer-owned agents, or systematic tenant predicates in core call/template/payment persistence were found. Current access is operator/Telegram-oriented. |
| Webhook authentication | PARTIAL | Provider-specific validators and tests exist. Twilio/Vonage/Plivo default to strict validation in production if env does not override them; Speko and payment flows have signature verification tests. Actual deployment configuration remains unverified. |
| Tool/connector execution | PARTIAL | Legacy GPT tool schemas, connector capability routing, approval policy, timeouts and idempotency exist. Speko tools are independently signature-verified, correlated to active Speko calls and initially constrained to read-only lookup tools. Policy consistency across all enabled tools still depends on call/script configuration. |
| Usage tracking | PARTIAL | Call counters, provider metrics, and Speko provider usage/budget surfaces exist. No customer plan meter or tenant-scoped billable usage ledger/limits was found. |
| Merchant payment links | PARTIAL | Stripe/PayPal/Square link creation, webhook verification, event deduplication and persistence have tests. Connectors default disabled and live credentials/settlement were not verified. |
| Voicednut subscription billing | MISSING | No recurring subscription checkout, subscription webhook reconciliation, customer subscription status, or entitlement enforcement was found. |

## 4. P0/P1/P2/P3 issue register

Effort is a rough engineering estimate for a focused implementation and excludes provider/legal approval lead time.

### P0 — Critical launch blockers

No confirmed P0 defect established in this repository-only audit. This is not a production security certification: deployment secrets, provider consoles, access logs, backups, TLS/proxy settings, and real authorization configuration were not available for inspection.

### P1 — Required before a paid self-service customer launch

| Finding | Evidence and impact | Recommended fix | Effort |
|---|---|---|---|
| **No customer account and tenant ownership model** — [api/db/db.js](../api/db/db.js), `calls`/`call_templates`; [api/app.js](../api/app.js), Mini App session/capability handlers; [miniapp/src/components/App.tsx](../miniapp/src/components/App.tsx) | Sign-in validates Telegram init data and authorizes configured/bot-managed Telegram roles. Core call rows include `user_chat_id`, but no organization/member or tenant ownership columns/relations are defined. Operator authorization is not customer account authorization; exposing current global call/template surfaces to paying customers risks cross-customer data access. | Define a minimal account/org and membership model, assign every agent/template/call/transcript/payment/usage row to an owner, and require ownership predicates in every read/write route. Add two-account access tests before exposing customer routes. | 4–8 days |
| **No customer registration, agent builder, or customer-owned agent journey** — [miniapp/src/contracts/commandPageCatalog.ts](../miniapp/src/contracts/commandPageCatalog.ts), [api/services/callRoutes.js](../api/services/callRoutes.js) | The Mini App contract inventory is command/admin operations. Outbound call route accepts a prompt/template payload but is not an authenticated customer agent-management workflow. No registration/sign-in, tenant setup, customer-owned agent CRUD, or persisted customer behavior-settings journey was found. | Reuse existing templates/profile and call configuration code behind tenant-aware API resources; add minimal onboarding and a customer surface to create/edit/test an agent. Defer broader dashboard work. | 5–10 days |
| **No subscription payment or plan enforcement** — [api/services/stripePaymentService.js](../api/services/stripePaymentService.js), [api/services/paymentProviderSwitchboard.js](../api/services/paymentProviderSwitchboard.js), [api/config.js](../api/config.js) | Payment code creates/reconciles transaction links for merchant payment use cases. Provider flags default disabled. No subscription/plan records, recurring billing events, entitlement checks, or per-plan call/usage limits were found. Provider usage/budget is provider-side cost visibility, not customer billing. | Select one SaaS payment provider and implement checkout, verified subscription webhooks, persisted plan status, cancellation/past-due handling, and a server-side entitlement check before call submission. | 4–7 days |
| **Real-call and launch configuration are unverified** — [api/scripts/provider-preflight.js](../api/scripts/provider-preflight.js), [api/scripts/speko-staging-preflight.js](../api/scripts/speko-staging-preflight.js), [api/app.js](../api/app.js) | Tests are mocks/unit tests and CI-safe preflights. No actual provider credentials, callback reachability, assigned phone number, real audio stream, transcript retention behavior, or post-call reconciliation was verified. A local green suite alone cannot establish that customers can complete a call. | Make one provider the launch path; run an explicitly authorized staging checklist covering inbound/outbound setup, answered and failed calls, media, transcript, hangup, webhook replay, and reconciliation. Capture evidence and rollback steps. | 1–3 days plus provider setup |

### P2 — Important shortly after pilot readiness

| Finding | Evidence and impact | Recommended fix | Effort |
|---|---|---|---|
| **SQLite operations and schema lifecycle need a documented production discipline** — [api/db/db.js](../api/db/db.js), [bot/db/db.js](../bot/db/db.js), [.github/workflows/main.yml](../.github/workflows/main.yml) | Runtime state is SQLite with startup table creation/column additions. Deployment preserves DB files across release worktrees, but repository workflow does not show backup/restore or migration rollback validation. A single local file is appropriate for a constrained pilot, but backup/restore and write contention matter before scale. | Document and exercise backup/restore; make schema version checks explicit; alert on DB errors and disk/backup age. Keep SQLite for pilot until observed load or multi-instance needs justify change. | 1–2 days |
| **Tool policy needs one documented launch profile and parity tests** — [api/functions/connectorRegistry.js](../api/functions/connectorRegistry.js), [api/functions/FunctionExecutionService.js](../api/functions/FunctionExecutionService.js), [api/services/spekoAgentToolService.js](../api/services/spekoAgentToolService.js) | Legacy GPT tools use connector capability/approval policy derived from call configuration; the default approval mode in the policy helper is disabled. Speko's webhook path instead limits its initial tool set to read-only lookup tools, verifies request signatures, checks call correlation, and deduplicates calls. They therefore do not share an identical authorization mechanism. No confirmed bypass was demonstrated; enabled tool sets and call config must be reviewed before enabling side-effecting tools. | For MVP, expose only read-only tools or explicitly approved tools; configure a strict known-good script policy; add tests that prove unauthorized/high-risk tools are rejected on both runtimes. | 1–3 days |
| **Production webhook validation depends on deployment values** — [api/config.js](../api/config.js), [api/app.js](../api/app.js) | Twilio, Vonage and Plivo default to strict in production, while example advanced settings explicitly show some providers in `warn`. Provider readiness includes webhook constraints for Plivo/Vonage; this audit cannot see live env values. A deployment override to warn/off would weaken callback authenticity. | Confirm strict validation for every enabled provider, provision all required signature secrets/URLs, and verify rejected unsigned/stale requests in staging. | 0.5–1 day |

### P3 — Defer without delaying the narrow pilot

- Split the large [api/app.js](../api/app.js) call runtime into smaller modules only when a directly related change requires it (rough estimate: 3–7 days; avoid broad refactor now).
- Reduce Mini App bundle size: the production build warns that Telegram Connect and LiveKit chunks exceed 500 kB. This is not a launch blocker for a restricted operator pilot (0.5–2 days).
- Expand additional provider, analytics, CRM, and profile breadth only after the selected launch path is stable.

## 5. Customer journey readiness

| Step | Status | Current evidence / gap |
|---|---|---|
| 1. Customer registers and signs in | MISSING | Telegram signed init data and allowlisted operator roles support admin access, not customer registration. |
| 2. Customer creates/configures an AI agent | PARTIAL | Templates, profiles and Speko agent management exist, but are operator-managed and not customer-owned. |
| 3. Customer configures instructions and behavior | PARTIAL | Prompts, first message, profile/persona and script settings exist in call/template flows. Customer UX and tenant persistence are absent. |
| 4. Customer connects/uses a voice provider | PARTIAL | Several adapters exist. Credentials and numbers are deployment/operator settings; customer BYO-provider onboarding is absent. A single operator-provided provider can support a pilot. |
| 5. Customer completes a real voice conversation | UNVERIFIED | No live call or media stream was initiated in this audit. |
| 6. Customer views call history/transcripts | PARTIAL | Admin/bot call log and transcript capabilities are present; customer ownership and isolated views are absent. |
| 7. Customer sees usage | PARTIAL | Operational/provider usage exists, not customer billable usage. |
| 8. Customer selects plan and pays | MISSING | Merchant checkout/payment links exist; Voicednut subscriptions do not. |
| 9. Backend verifies subscription and enforces limits | MISSING | No subscription entitlement state or call gate based on plan was found. |

## 6. Security and reliability findings

- **Authentication:** internal API calls use shared HMAC signing in [bot/utils/apiAuth.js](../bot/utils/apiAuth.js) and API verification in [api/app.js](../api/app.js). Mini App sessions validate Telegram signatures and use short-lived signed tokens. Admin routes have shared/named admin token paths. These are useful operator protections but do not create customer identities.
- **Ownership/isolation:** call records and templates do not include a first-class tenant/org relationship. `user_chat_id` is a routing/user hint, not sufficient evidence of SaaS tenant isolation. Do not expose operator-wide query routes as customer endpoints.
- **Webhooks:** code includes provider-specific validation and idempotency, and payment services test raw-body signature validation. Production env overrides were not inspectable; strict mode and key provisioning must be confirmed for each active provider.
- **Tool permissions:** Speko's separate callback endpoint verifies its signature, checks a correlated active Speko call, reserves an idempotency key, and limits its initial tool manifest. Legacy GPT function execution uses the connector registry and call-config approval policy. The two paths are not equivalent; for the pilot, limit tools to read-only lookup and explicitly authorized side effects.
- **Shared mutable agent/business context:** the API holds global registries and maps keyed by `callSid` (`callConfigurations`, function systems, execution services, active calls). The reviewed design is call-keyed rather than a single mutable current-agent object, and I found no evidence in the inspected call lifecycle of concurrent calls overwriting one shared agent context. There is no customer tenant key in that isolation boundary, so tenant-safe ownership still needs implementation before multi-customer access.
- **Secrets/logging:** env examples contain blank placeholders; no secret values were intentionally surfaced. The deployment links server env files and DBs from persistent paths. Do a deployment-specific secret, log-redaction, and access review; this workspace cannot establish runtime practices.
- **Rate and phone authorization:** global and outbound rate limits exist, call payload validates E.164 input, and outbound route requires HMAC or an admin token. No customer-specific allowed-number policy or plan limit is present.
- **Persistence/recovery:** call idempotency, job recovery, webhook dedupe, and DLQ workflows have tests. Backup/restore and production database durability were not verified.

## 7. Test and build results

Commands run (all are repository scripts; no provider calls, messages, charges, or production writes were initiated):

| Command | Result |
|---|---|
| `npm test` in `api/` | **PASS** — 353 passing in about 10 seconds. It emitted expected missing-env warnings because provider/API credentials are not configured locally. |
| `npm test` in `bot/` | **PASS** — operational status tests passed. |
| `npm run validate:prod` in `miniapp/` | **PASS** — softphone protocol tests (3), command contract validation (10 pages), ESLint, TypeScript and Vite production build all passed. Vite reported large chunks over 500 kB. |

No live provider preflight or smoke script was run because live mode can make network requests or create external effects. No standalone API lint/build script is declared in [api/package.json](../api/package.json); API CI validation is its test suite. The bot has only its one `npm test` script. `api/scripts/*smoke.js` and provider preflight scripts require a deliberate staging config and should be scheduled separately.

## 8. Recommended MVP scope

For the fastest safe launch, choose a restricted operator-assisted pilot:

1. Pick **one** voice provider and one voice runtime configuration; do not market all adapters as equally production-ready.
2. Provide one operator-managed, versioned agent/template and a narrow prompt/profile configuration path.
3. Limit tool execution to read-only tools and explicitly approved actions.
4. Use existing call initiation, lifecycle/webhook persistence, call history and transcript surfaces.
5. Manually provision a small known set of pilot customers and numbers; keep customer access behind a supported operator workflow until tenant ownership is implemented.
6. Track and reconcile provider cost operationally; do not claim subscription plans, metered entitlements or self-service billing.
7. Complete real staging call checks and a documented support/rollback procedure before accepting customer traffic.

If self-service signup and payment are non-negotiable at launch, treat tenant/account management and subscription entitlements as launch scope and extend the schedule beyond seven days.

## 9. Seven-day implementation plan

This plan is feasible only for a restricted pilot, with provider account/number and deployment access already available.

| Day | Work | Exit evidence |
|---|---|---|
| 1 | Decide target customer, single provider, call direction, permitted geographies, approved agent behavior and operator support path. Confirm staging keys/number. | Scope and abuse/consent controls approved; staging secrets and callback URLs present. |
| 2 | Build and run the one-provider staging call checklist using existing preflight/reconciliation tools; fix only blockers found in that path. | Successful and failed call evidence, media and transcript evidence, signed webhook and duplicate-event behavior. |
| 3 | Lock down one versioned agent/template and tool allowlist; confirm operator authorization and call-number controls. | Negative tests for unauthorized calls/tools and a reviewable agent version. |
| 4 | Verify persistence, call history, transcript access, retries, ambiguous outcomes, and SQLite backup/restore. | Recovery drill and sample call records/transcripts with retention/access expectations. |
| 5 | Add monitoring and operator runbook for provider outage, failed calls, webhook gaps, and customer support. | Alert route, rollback/disable steps, on-call owner, and incident rehearsal. |
| 6 | Run pilot acceptance tests with authorized testers and inspect privacy, consent, recording, retention, and regional calling obligations. | Signed-off results and no open P0/P1 pilot findings. |
| 7 | Freeze the release, deploy through CI, verify readiness and smoke staging, then invite a capped pilot cohort. | Deployed SHA, green CI/readiness, staged traffic cap, rollback verified. |

For a **self-service paid launch**, add at least a focused tenant/account model and cross-tenant tests, customer agent onboarding, subscription checkout/webhooks, and entitlement enforcement. That scope is not realistically complete and production-validated in this seven-day window without parallel staffing and pre-existing product decisions.

## 10. Files likely to require changes

- [api/db/db.js](../api/db/db.js) — tenant, membership, customer agent ownership, subscriptions, and usage schema/migration path.
- [api/app.js](../api/app.js) and [api/services/callRoutes.js](../api/services/callRoutes.js) — tenant authentication/authorization and entitlement gates on call operations.
- [api/services/miniappAuth.js](../api/services/miniappAuth.js) or a new customer auth boundary — current implementation is Telegram Mini App session auth.
- [api/services/stripePaymentService.js](../api/services/stripePaymentService.js), [api/services/webhookRoutes.js](../api/services/webhookRoutes.js), and payment persistence — only if Stripe is selected for SaaS subscription lifecycle.
- [miniapp/src/](../miniapp/src) — current UI is Telegram admin/ops oriented; use only if Mini App remains the customer interface.
- [api/__tests__/](../api/__tests__) — add cross-tenant denial and subscription entitlement regression coverage before customer endpoints are exposed.
- [api/.env.example](../api/.env.example) and [api/.env.advanced.example](../api/.env.advanced.example) — document the selected pilot provider and strict webhook settings.

Do not refactor unrelated providers or rewrite the call runtime as part of this work.

## 11. Risks and dependencies

- Provider credentials, number provisioning, callbacks, regional permissions, provider account limits and pricing are external dependencies and were not verified.
- Public use of outbound calling requires customer consent/number controls and review of applicable telemarketing, recording-consent, privacy and retention requirements for target regions.
- Deepgram/OpenRouter/provider outages or model behavior cannot be assessed from mocked/local tests; live staging canary data is required.
- The repository does not state the production env values, backup policy, data retention policy, or incident ownership.
- A customer account/tenant model is a product and security prerequisite for self-service, not a UI-only addition.
- The build/test baseline is green but does not prove operational launch readiness.

## 12. Explicit launch acceptance criteria

### Restricted pilot

- One provider and one runtime path are selected, configured, and represented accurately in customer-facing statements.
- Authorized staging calls pass outbound (and inbound, if in scope), media, two-way conversation, transcript persistence, hangup, final status, and failure-path checks.
- Enabled webhook validators are strict and pass valid signatures while rejecting invalid/stale signatures; duplicate events do not duplicate call/payment effects.
- Outbound call access is limited to named pilot operators and approved destination policy; provider credentials remain server-side.
- Tool allowlist is documented and has negative authorization tests; read-only tools are used unless side effects are explicitly approved.
- Call and transcript access follows an approved retention policy; backups can be restored; support, rollback, and kill-switch steps are rehearsed.
- CI suites and production readiness checks pass for the exact deployed revision; an operator monitors the capped cohort.

### Self-service paid product (additional criteria)

- Customers can register, sign in, recover access, and belong to an organization with explicit roles.
- Every agent, call, transcript, usage row and payment/subscription record has an enforced owner; cross-tenant tests prove reads and writes are denied.
- Customer can create/edit an agent, place an authorized test call, and view only their calls/transcripts/usage.
- Checkout creates a Voicednut subscription; signed webhook events update persisted lifecycle state idempotently.
- API enforces active plan, payment status, call/usage limits and cancellation/past-due policy before provider submission.
- A live, low-risk staging subscription purchase/cancellation and entitlement test passes without charging an unapproved production payment method.

## Exact first implementation task for Day 2

**Run a single-provider staging call acceptance drill using the current implementation, and turn each failed gate into a narrowly scoped blocker.** Start with [api/scripts/provider-preflight.js](../api/scripts/provider-preflight.js) for the chosen provider; then verify one authorized outbound call through media streaming, two-way audio, transcript/call-history persistence, signed lifecycle callbacks, and final reconciliation. Use a staging number and explicitly authorized test recipient. Do not begin the customer billing build until this establishes which current call path is actually sellable.
