# Tool execution and customer-call security

**Status: PARTIAL.** Customer staging test-call initiation is behind a fail-closed staging gate, an owner check, exact destination allowlisting, durable database-backed IP and workspace attempt limits, stable idempotency, and pre-provider ownership persistence. Customer tools remain disabled by default. A separately gated staging-only `kb_search` path is now bound to the persisted workspace, customer agent, exact immutable agent revision, and an active knowledge-base assignment; legacy runtimes remain deny-all. No live staging call has been performed.

## Existing Speko callback path

`POST /webhook/speko/tools` is registered in [`api/routes/webhookRoutes.js`](../../api/routes/webhookRoutes.js) and handled by `createSpekoAgentToolHandler` in [`api/functions/spekoAgentToolService.js`](../../api/functions/spekoAgentToolService.js).

The handler requires Speko and agent tools to be enabled, verifies the raw-body provider signature, bounds payload size, validates the callback envelope/tool name/idempotency key/arguments, resolves the session to a persisted call through `getSpekoCallBySessionId` in [`api/db/db.js`](../../api/db/db.js), rejects missing/non-Speko/terminal calls, reserves provider event idempotency, and dispatches through `FunctionExecutionService`. Execution time and result size are bounded.

The current operator Speko manifest contains the read tools `kb_search`, `runbook_lookup`, `policy_lookup`, and `product_doc_lookup`. They use server-configured knowledge sources, not customer-owned knowledge bases or organization-level document permissions.

The current four-tool callback contract is captured in [`api/contracts/speko-initial-tool-manifest.json`](../../api/contracts/speko-initial-tool-manifest.json). [`api/tests/contracts/spekoToolManifest.test.js`](../../api/tests/contracts/spekoToolManifest.test.js) binds its input/output schemas, read-only class, risk class, timeout, result-size limit, per-call budget, and approval setting to the installed tool definitions and execution service. Operator calls use the assigned Speko agent's webhook allowlist. Customer calls can use only `kb_search`, only when `CUSTOMER_STAGING_KNOWLEDGE_TOOLS_ENABLED=true` is effective under the customer staging call gate, the configured provider agent exposes exactly that webhook tool, and the persisted immutable revision has an active knowledge-base assignment in the same organization. The callback fails closed before idempotency reservation when those checks fail. Named per-tool permission scopes and the rest of the connector catalog remain outside this manifest.

Read-tool audit events keep only action/status and bounded query/product lengths. Raw lookup arguments are not stored in connector action audit records. Tool results are still returned to the model after existing key/pattern redaction, which does not guarantee removal of names or all unstructured personal information; inputs and outputs remain classified as potentially containing PII.

## Customer staging test-call boundary

The owner-only endpoint `POST /api/customer/agents/:agentId/test-call` is implemented in [`api/routes/customerAccountRoutes.js`](../../api/routes/customerAccountRoutes.js) and mounted by [`api/app.js`](../../api/app.js). It is unavailable unless `config.customerAccounts.stagingCalls.enabled` is true. Configuration enables it only when `NODE_ENV=staging`, `CUSTOMER_STAGING_CALLS_ENABLED=true`, the exact E.164 allowlist and a 1–20 daily attempt cap are valid, `CALL_PROVIDER=speko`, Speko is enabled with API key/agent/webhook secret, a valid positive monthly spend limit is configured, and `SPEKO_MAX_DURATION_SECONDS` is 30–300. The default is disabled. Production never enables this feature.

Before any provider submission, the route:

1. Requires a current customer bearer session and owner membership (membership/status are reloaded from the database).
2. Loads an active agent with both the agent ID and authenticated organization ID in the query.
3. Accepts only a body with one `number` field; rejects client-supplied provider, prompt, tools, URLs, user IDs, and organization IDs.
4. Requires the destination to exactly match the server-side staging allowlist and applies an additional database-backed IP rate limit.
5. Calls `listAgentTools(..., { available: true })` for the configured Speko agent. With customer knowledge tools disabled, any available tool fails closed. With the explicit staging-only knowledge-tools flag enabled, exactly one available tool is accepted: `kb_search` from the exact Voicednut HTTPS webhook URL.
6. Atomically reserves a hashed idempotency key and request hash under the workspace's UTC-day cap in `customer_call_usage`.
7. Calls the existing `placeOutboundCall` function with only the saved customer prompt/first message, fixed Speko provider, a server-derived provider idempotency key, and trusted ownership context.

The existing outbound path creates the `calls` row with `organization_id`, `customer_agent_id`, and exact `customer_agent_version_id` before submitting to Speko. For calls with trusted customer ownership it uses an empty function/tool context instead of the adaptive operator function system. The Speko callback allows the gated knowledge path only when that exact revision belongs to the persisted organization/agent and has an active knowledge-base assignment; search results also filter to the same tenant, revision, and active bases. Call status and duration updates synchronize to the usage reservation through `updateCallStatus` in [`api/db/db.js`](../../api/db/db.js).

## Legacy call recovery and tool execution gate

Customer-owned rows recovered by `hydrateCallConfigFromDb` in [`api/app.js`](../../api/app.js) now retain their persisted organization/agent identifiers and receive an empty function system. `ensureCallSetup` and `configureCallTools` preserve that deny-all state and do not publish operator tools to the GPT runtime for these calls.

The shared [`FunctionExecutionService`](../../api/functions/FunctionExecutionService.js) accepts a persisted-call authorization hook. The legacy GPT/telephony path in [`api/app.js`](../../api/app.js) uses `createPersistedCallToolAuthorizer` from [`api/core/callToolAuthorization.js`](../../api/core/callToolAuthorization.js), which loads the call row and rejects customer-owned or missing calls before the handler runs. Ownership lookup errors fail closed with a stable authorization error. The Twilio Deepgram Voice Agent `functionCallRequest` callback uses the same authorizer before invoking its in-memory implementation. The Speko callback reuses the same organization/agent ownership predicate and continues to reject customer-owned calls before reservation.

This closes execution paths for customer-owned calls if they are ever restored onto a legacy runtime. Only the SPEKO callback can use the gated tenant knowledge path; legacy GPT and Twilio Deepgram Voice Agent paths continue to reject all customer-owned calls. Operator call behavior remains unchanged when a persisted call row exists and has no customer ownership. Tool handlers outside the model-originated call paths, and complete risk/approval policy unification for operator execution, remain separate work.

Definite failures consume the reserved attempt and require a new key. Unknown provider outcomes retain an `uncertain` state and require a retry with the same key. Replays of accepted requests return the existing workspace call without resubmitting. Legacy operator call rows remain unassigned (`organization_id = NULL`) and retain their prior tool rules.

## Spend, limits, and authorization boundaries

- The customer route permits only configured staging destinations, one globally configured Speko agent, and owner membership. Customer code cannot select provider, voice, language, tools, credentials, URL, organization, or user.
- Customer auth and staging-call IP limits use `outbound_rate_limits` via `checkAndConsumeOutboundRateLimit`; counters are durable and shared by app workers using the same SQLite database file. Deployments with separate per-instance databases still need a shared rate-limit store.
- The durable per-workspace limit counts attempts, including failed and uncertain attempts. It is abuse/acceptance protection, not commercial usage accounting.
- The existing Speko monthly threshold is checked before outbound submission. It is provider-global and best-effort under concurrent calls, not a reserved per-call budget or organization cost attribution.
- The installed Speko SDK (`@spekoai/sdk` 0.5.7) exposes aggregate `UsageSummary.totalCost`; its documented `CallDetail` and per-agent call-list entry include duration but no per-call cost. Customer cost attribution cannot safely be derived from those contracts without a verified provider field or pricing basis.
- Maximum call duration is bounded by the existing global Speko adapter setting (at most 300 seconds while this staging feature is enabled).
- Provider tool discovery is only a preflight. Even if provider configuration changes afterward, the Voicednut Speko tool callback rejects customer-owned calls.
- The customer knowledge tool is default-off and has no per-tool write capability. Search authorization is derived from the exact immutable agent revision's active knowledge-base links; provider-side preflight accepts only the exact `kb_search` webhook when the staged flag is enabled.

## Regression coverage and evidence

[`api/tests/security/callToolAuthorization.test.js`](../../api/tests/security/callToolAuthorization.test.js) verifies deny-all legacy hydration, rejection of customer-owned/missing rows, preservation of operator-owned rows, and failure-closed storage errors. [`api/tests/connectors/functionExecutionService.test.js`](../../api/tests/connectors/functionExecutionService.test.js) verifies authorization runs before a tool handler and customer-owned calls remain denied in legacy execution. [`api/tests/agents/spekoAgentToolService.test.js`](../../api/tests/agents/spekoAgentToolService.test.js) covers the default-off customer boundary, exact provider webhook preflight, and revision-access gate. [`api/tests/agents/customerKnowledgeRuntime.test.js`](../../api/tests/agents/customerKnowledgeRuntime.test.js) covers same-tenant exact-revision access, cross-tenant/agent/revision rejection, and archived-base exclusion. [`api/tests/integration/customerAccountRoutes.test.js`](../../api/tests/integration/customerAccountRoutes.test.js) covers disabled defaults, tool-preflight failure, exact destination restrictions, rejected extra fields, cross-tenant agent access, owner-only access, durable usage reservation, idempotent replay/conflict, daily caps, and uncertain outcome retry. [`api/tests/integration/spekoOutboundRecovery.test.js`](../../api/tests/integration/spekoOutboundRecovery.test.js) verifies trusted ownership persistence before adapter submission. Tests do not contact Speko or initiate a PSTN call.

Run focused suites from `api/`:

```bash
npx mocha tests/agents/spekoAgentToolService.test.js tests/integration/customerAccountRoutes.test.js tests/integration/spekoOutboundRecovery.test.js
```

**Staging/live acceptance remains unverified.** Do not mark the voice acceptance criterion passed until an operator approves an actual staging call and verifies the audio exchange plus persisted call record/transcript evidence.

## Remaining security work

- Complete an audit of non-model internal workflow tool dispatch and unify operator risk/approval policies; current customer-owned model-originated legacy and Speko call paths are deny-all and checked against persisted ownership.
- Verify the staging-only knowledge flag, exact provider webhook inventory, same-revision assignment, redacted result behavior, and operator-approved staging acceptance before enabling customer retrieval outside an isolated staging test.
- Add organization/agent/provider cost attribution and hard plan enforcement in the actual execution path before general customer calling or billing.
- Confirm staging credentials, staging provider-agent tool inventory, number ownership/consent, and operator approval; then run the documented acceptance procedure. No evidence of a real call is present yet.
- Customer auth/staging IP limiting is durable when application workers use the same SQLite file; a shared store is still needed when deployment instances have separate databases.
