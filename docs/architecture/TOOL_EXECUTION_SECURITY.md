# Tool execution and customer-call security

**Status: PARTIAL.** Customer staging test-call initiation is behind a fail-closed staging gate, an owner check, exact destination allowlisting, durable database-backed IP and workspace attempt limits, stable idempotency, pre-provider ownership persistence, and deny-all customer tools. Legacy recovered calls now preserve persisted customer ownership and tool execution checks it before dispatch. No live staging call has been performed. This is not a claim that all operator tools use one authorization gateway or that customer tools are enabled.

## Existing Speko callback path

`POST /webhook/speko/tools` is registered in [`api/routes/webhookRoutes.js`](../../api/routes/webhookRoutes.js) and handled by `createSpekoAgentToolHandler` in [`api/functions/spekoAgentToolService.js`](../../api/functions/spekoAgentToolService.js).

The handler requires Speko and agent tools to be enabled, verifies the raw-body provider signature, bounds payload size, validates the callback envelope/tool name/idempotency key/arguments, resolves the session to a persisted call through `getSpekoCallBySessionId` in [`api/db/db.js`](../../api/db/db.js), rejects missing/non-Speko/terminal calls, reserves provider event idempotency, and dispatches through `FunctionExecutionService` plus `buildConnectorPackImplementations` in [`api/app.js`](../../api/app.js). Execution time and result size are bounded.

The current operator Speko manifest contains the read tools `kb_search`, `runbook_lookup`, `policy_lookup`, and `product_doc_lookup`. They use server-configured knowledge sources, not customer-owned knowledge bases or organization-level document permissions.

## Customer staging test-call boundary

The owner-only endpoint `POST /api/customer/agents/:agentId/test-call` is implemented in [`api/routes/customerAccountRoutes.js`](../../api/routes/customerAccountRoutes.js) and mounted by [`api/app.js`](../../api/app.js). It is unavailable unless `config.customerAccounts.stagingCalls.enabled` is true. Configuration enables it only when `NODE_ENV=staging`, `CUSTOMER_STAGING_CALLS_ENABLED=true`, the exact E.164 allowlist and a 1–20 daily attempt cap are valid, `CALL_PROVIDER=speko`, Speko is enabled with API key/agent/webhook secret, a valid positive monthly spend limit is configured, and `SPEKO_MAX_DURATION_SECONDS` is 30–300. The default is disabled. Production never enables this feature.

Before any provider submission, the route:

1. Requires a current customer bearer session and owner membership (membership/status are reloaded from the database).
2. Loads an active agent with both the agent ID and authenticated organization ID in the query.
3. Accepts only a body with one `number` field; rejects client-supplied provider, prompt, tools, URLs, user IDs, and organization IDs.
4. Requires the destination to exactly match the server-side staging allowlist and applies an additional database-backed IP rate limit.
5. Calls `listAgentTools(..., { available: true })` for the configured Speko agent. An unavailable/malformed response or any available tool fails closed.
6. Atomically reserves a hashed idempotency key and request hash under the workspace's UTC-day cap in `customer_call_usage`.
7. Calls the existing `placeOutboundCall` function with only the saved customer prompt/first message, fixed Speko provider, a server-derived provider idempotency key, and trusted ownership context.

The existing outbound path creates the `calls` row with `organization_id` and `customer_agent_id` before submitting to Speko. For calls with trusted customer ownership it uses an empty function/tool context instead of the adaptive operator function system. The Speko callback independently rejects any persisted call with a non-null organization or customer agent before idempotency reservation or tool dispatch. Call status and duration updates synchronize to the usage reservation through `updateCallStatus` in [`api/db/db.js`](../../api/db/db.js).

## Legacy call recovery and tool execution gate

Customer-owned rows recovered by `hydrateCallConfigFromDb` in [`api/app.js`](../../api/app.js) now retain their persisted organization/agent identifiers and receive an empty function system. `ensureCallSetup` and `configureCallTools` preserve that deny-all state and do not publish operator tools to the GPT runtime for these calls.

The shared [`FunctionExecutionService`](../../api/functions/FunctionExecutionService.js) accepts a persisted-call authorization hook. The legacy GPT/telephony path in [`api/app.js`](../../api/app.js) uses `createPersistedCallToolAuthorizer` from [`api/core/callToolAuthorization.js`](../../api/core/callToolAuthorization.js), which loads the call row and rejects customer-owned or missing calls before the handler runs. Ownership lookup errors fail closed with a stable authorization error. The Twilio Deepgram Voice Agent `functionCallRequest` callback uses the same authorizer before invoking its in-memory implementation. The Speko callback reuses the same organization/agent ownership predicate and continues to reject customer-owned calls before reservation.

This closes execution paths for customer-owned calls if they are ever restored onto a legacy runtime; it does not enable customer tools. Customer calls remain Speko-only and deny-all. Operator call behavior remains unchanged when a persisted call row exists and has no customer ownership. Tool handlers outside the model-originated call paths, and complete risk/approval policy unification for operator execution, remain separate work.

Definite failures consume the reserved attempt and require a new key. Unknown provider outcomes retain an `uncertain` state and require a retry with the same key. Replays of accepted requests return the existing workspace call without resubmitting. Legacy operator call rows remain unassigned (`organization_id = NULL`) and retain their prior tool rules.

## Spend, limits, and authorization boundaries

- The customer route permits only configured staging destinations, one globally configured Speko agent, and owner membership. Customer code cannot select provider, voice, language, tools, credentials, URL, organization, or user.
- Customer auth and staging-call IP limits use `outbound_rate_limits` via `checkAndConsumeOutboundRateLimit`; counters are durable and shared by app workers using the same SQLite database file. Deployments with separate per-instance databases still need a shared rate-limit store.
- The durable per-workspace limit counts attempts, including failed and uncertain attempts. It is abuse/acceptance protection, not commercial usage accounting.
- The existing Speko monthly threshold is checked before outbound submission. It is provider-global and best-effort under concurrent calls, not a reserved per-call budget or organization cost attribution.
- The installed Speko SDK (`@spekoai/sdk` 0.5.7) exposes aggregate `UsageSummary.totalCost`; its documented `CallDetail` and per-agent call-list entry include duration but no per-call cost. Customer cost attribution cannot safely be derived from those contracts without a verified provider field or pricing basis.
- Maximum call duration is bounded by the existing global Speko adapter setting (at most 300 seconds while this staging feature is enabled).
- Provider tool discovery is only a preflight. Even if provider configuration changes afterward, the Voicednut Speko tool callback rejects customer-owned calls.
- There is no customer tool allowlist or tenant-scoped knowledge source. Customer tools remain unavailable.

## Regression coverage and evidence

[`api/tests/security/callToolAuthorization.test.js`](../../api/tests/security/callToolAuthorization.test.js) verifies deny-all legacy hydration, rejection of customer-owned/missing rows, preservation of operator-owned rows, and failure-closed storage errors. [`api/tests/connectors/functionExecutionService.test.js`](../../api/tests/connectors/functionExecutionService.test.js) verifies authorization runs before a tool handler. [`api/tests/agents/spekoAgentToolService.test.js`](../../api/tests/agents/spekoAgentToolService.test.js) verifies that organization-owned and customer-agent-owned Speko calls are rejected before reservation or execution. [`api/tests/integration/customerAccountRoutes.test.js`](../../api/tests/integration/customerAccountRoutes.test.js) covers disabled defaults, tool-preflight failure, exact destination restrictions, rejected extra fields, cross-tenant agent access, owner-only access, durable usage reservation, idempotent replay/conflict, daily caps, and uncertain outcome retry. [`api/tests/integration/spekoOutboundRecovery.test.js`](../../api/tests/integration/spekoOutboundRecovery.test.js) verifies trusted ownership persistence before adapter submission and an empty customer tool set. Tests do not contact Speko or initiate a PSTN call.

Run focused suites from `api/`:

```bash
npx mocha tests/agents/spekoAgentToolService.test.js tests/integration/customerAccountRoutes.test.js tests/integration/spekoOutboundRecovery.test.js
```

**Staging/live acceptance remains unverified.** Do not mark the voice acceptance criterion passed until an operator approves an actual staging call and verifies the audio exchange plus persisted call record/transcript evidence.

## Remaining security work

- Complete an audit of non-model internal workflow tool dispatch and unify operator risk/approval policies; current customer-owned model-originated legacy and Speko call paths are deny-all and checked against persisted ownership.
- Add organization-scoped knowledge/document ownership and per-agent allowlists before any customer retrieval or tool use.
- Add organization/agent/provider cost attribution and hard plan enforcement in the actual execution path before general customer calling or billing.
- Confirm staging credentials, staging provider-agent tool inventory, number ownership/consent, and operator approval; then run the documented acceptance procedure. No evidence of a real call is present yet.
- Customer auth/staging IP limiting is durable when application workers use the same SQLite file; a shared store is still needed when deployment instances have separate databases.
