# Administrator credential migration inventory

**Snapshot: 2026-12-27.** This is a SPEKO and Bot-focused inventory from the current worktree. It is an implementation map, not staging evidence or approval to enable scope enforcement globally.

## API route coverage

| Route group / operation | Current authorization | Remaining work |
| --- | --- | --- |
| Call-control operations | `speko:call-control:operate` when enforcement is enabled | Covers dial, in-call commands, call transfers, presence registration/heartbeat/status, presence-token issuance, and call joining. Identify and provision named actors for each operator caller; provider presence-token, heartbeat, and join methods do not persist admin actor metadata. The Mini App uses separate session-authenticated presence routes. |
| Global provider selection | `admin:provider:manage` when enforcement is enabled | Bot `/provider` now passes the Telegram actor ID and selects that user's named token when configured. Shared fallback remains for compatibility while enforcement is disabled; changing a provider still runs the existing activation preflight. |
| Caller-flag writes | `admin:caller-flags:manage` when enforcement is enabled | Bot `commands/callerFlags.js` now selects the mapped Telegram actor token; the API records the authenticated named actor as `updated_by`. Shared fallback remains while scope enforcement is disabled. |
| Non-SPEKO provider webhook inbox replay | `provider:webhook-inbox:replay` when enforcement is enabled | Operator replay is limited to dead-letter rows and uses the durable event payload; provision the named actor scope before enforcement. |
| Runtime persona CRUD | `admin:personas:manage` when enforcement is enabled | Existing Bot Persona Studio selects the mapped Telegram actor token for writes; API create/update actor fields derive from authenticated token identity. Provision intended actor scopes before enabling enforcement. |
| Inbound default-script changes | `admin:inbound:script-manage` when enforcement is enabled | Bot Scripts flow passes the Telegram actor ID through the scripts API helper, which selects the mapped named token when present. Shared fallback remains while enforcement is disabled. |
| Call-script CRUD/clone | `admin:call-scripts:manage` when enforcement is enabled | Bot Scripts passes its Telegram actor ID for create, update, delete, and clone. The API records the authenticated named actor in version history for create/update/clone operations. |
| Call-script rollback | `admin:call-scripts:rollback` when enforcement is enabled | The Bot passes its Telegram actor ID through the confirmed rollback flow and selects the mapped named token when configured. |
| Call-script release evidence | `admin:call-scripts:evidence` when enforcement is enabled | Bot Scripts flow passes the current Telegram actor ID; evidence writes are separately scoped from script editing and approval. |
| Call-script review submission/decision | `admin:call-scripts:review` when enforcement is enabled | Bot Scripts flow passes the current Telegram actor ID for submission and approve/reject requests. |
| Call-script promotion | `admin:call-scripts:promote` when enforcement is enabled | Bot Scripts flow passes the current Telegram actor ID after its existing explicit promotion confirmation. |
| Call-script simulation | `admin:call-scripts:simulate` when enforcement is enabled | Bot Scripts flow passes the current Telegram actor ID for the non-provider script simulation endpoint. |
| SMS-script CRUD/clone | `admin:sms-scripts:manage` when enforcement is enabled | Bot Scripts passes the Telegram actor ID and mapped named token; when a named token is used, the API records its authenticated actor for create, clone, update, and version history instead of caller-supplied attribution. |
| SMS-script rollback | `admin:sms-scripts:rollback` when enforcement is enabled | Bot Scripts flow passes the current Telegram actor ID for rollback. |
| SMS-script review | `admin:sms-scripts:review` when enforcement is enabled | Bot Scripts passes the current Telegram actor ID; the API records the authenticated named actor for review decisions. |
| SMS-script promotion | `admin:sms-scripts:promote` when enforcement is enabled | Bot Scripts passes the current Telegram actor ID; the API records the authenticated named actor for live promotion. |
| SMS-script simulation | `admin:sms-scripts:simulate` when enforcement is enabled | Bot Scripts flow passes the current Telegram actor ID to the non-provider simulation endpoint. |
| SMS-script preview send | `admin:sms-scripts:preview-send` when enforcement is enabled | Bot Scripts flow passes the current Telegram actor ID to the endpoint that sends a preview SMS; this scope is separate from local simulation. |
| Voice-runtime controls | `admin:runtime:manage` when enforcement is enabled | Mini App actions pass the authenticated session Telegram ID through the internal bridge, which selects that API actor's named token when configured. |
| Keypad provider override clearing | `admin:provider:keypad-manage` when enforcement is enabled | No Bot/Mini App action caller was found. Identify the external operator client and provision its named actor before enabling enforcement. |
| Mini App user-role changes | `admin:miniapp:role-manage` when enforcement is enabled | Mini App session actor ID is passed through the bridge for named-token selection; external operator mapping and scope grant remain. |
| Payment feature settings | `admin:payment:feature-manage` when enforcement is enabled | No in-repo mutation caller was found. Identify the external operator client and provision its named actor before enabling enforcement. |
| Mini App cross-owner call timeline reads | `admin:calls:timeline:read` when enforcement is enabled | The authenticated Mini App session actor selects its mapped named API token through the bridge. Provision this scope to intended actors before enabling scope enforcement; the Bot timeline remains owner-checked. |
| Call-job DLQ replay | `admin:call-jobs:replay` when enforcement is enabled | No in-repo replay caller was found. This can enqueue a call job; identify the operator client and provision a dedicated actor before enabling enforcement. |
| Email DLQ replay | `admin:email:dlq-replay` when enforcement is enabled | No in-repo replay caller was found. Identify the operator client and provision its named actor before enabling enforcement. |
| SMS status reconciliation | `admin:sms:reconcile` when enforcement is enabled | Mini App runbook actions pass the authenticated session actor through the bridge; external actor scope grants remain. |
| Payment reconciliation | `admin:payment:reconcile` when enforcement is enabled | Mini App runbook actions pass the authenticated session actor through the bridge; external actor scope grants remain. |
| Call-event reconciliation | `speko:call-control:reconcile` when enforcement is enabled | Identify and provision named actors for each reconciliation caller. |
| Broker ownership changes | `speko:call-control:broker-admin`, named actor required | Verify actor ownership and rotation in non-production. |
| Release approval | `speko:release:approve`, named actor required | Bot approval maps Telegram IDs to the corresponding API named-token identities. |
| Agent creation | `speko:agent:create` when enforcement is enabled | Bot scripts now send the mapped Telegram actor token when present; shared fallback remains until enforcement is enabled. |
| Release creation/revalidation | `speko:agent:release-manage` when enforcement is enabled | Bot Agent Flows passes the Telegram actor ID for named-token selection; no-socket Express registration confirms route wiring. Mounted request tests remain blocked by sandbox socket restrictions. |
| Draft write/delete | `speko:agent:draft-write` when enforcement is enabled | Agent Flows draft edits now pass the Telegram actor ID for named-token selection; route wiring is verified, while staging actor grants remain. |
| Agent deploy/rollback | `speko:agent:deploy` when enforcement is enabled | Bot Agent Flows now passes the Telegram actor ID and selects its mapped named token; route wiring is verified, while staging actor grants remain. |
| Release operation reconciliation | `speko:agent:release-reconcile` when enforcement is enabled | Agent Flows passes the Telegram actor ID; route wiring is verified. |
| Operator evaluation reports | `speko:agent:evaluation-report` when enforcement is enabled | Agent Flows passes the Telegram actor ID for named-token selection; route wiring is verified. |
| CLI evaluation evidence import | `speko:agent:evaluation-evidence` when enforcement is enabled | API docs describe a Speko CLI workflow, but no in-repo caller is present. Provision the CLI operator's named token/scope and confirm its credential contract before enabling enforcement. |
| Readiness acknowledgements | `speko:agent:readiness-ack` when enforcement is enabled | Agent Flows passes the Telegram actor ID; route wiring is verified. |
| User-initiated lifecycle reconciliation | `speko:agent:lifecycle-reconcile` when enforcement is enabled | Agent Flows passes the Telegram actor ID for named-token selection; no-socket route registration is verified. |
| User-initiated agent knowledge-tool sync | `speko:agent:knowledge-sync` when enforcement is enabled | Route wiring is verified; Bot `scripts.js` sends the mapped Telegram actor token when present and retains shared-token compatibility when absent. |
| Webhook inbox replay | `speko:webhook-inbox:replay` when enforcement is enabled | Route wiring and middleware behavior are tested; staging proof remains. |
| Callback cancel/dispatch | `speko:callbacks:manage` when enforcement is enabled | Route wiring is verified; no in-repo Bot/Mini App caller found; operator mapping remains. |
| Webhook delivery redelivery | `speko:webhooks:redeliver` when enforcement is enabled | Route wiring is verified; no in-repo Bot/Mini App caller found; operator mapping remains. |
| Knowledge-base create/delete | `speko:knowledge-base:manage` when enforcement is enabled | No in-repo Bot/Mini App mutation caller found; consuming operator client mapping remains unknown. |
| SPEKO call-job DLQ reconciliation | `speko:call-jobs:reconcile` when enforcement is enabled | Bot callback has the Telegram actor ID and now selects its mapped named token when available; shared fallback remains compatible until enforcement is enabled. API audit metadata records the actor when named authentication is used. |

The scope flag is opt-in. With enforcement disabled, scoped routes retain the existing shared-token compatibility path; with enforcement enabled, the routes listed above require a mapped named actor with the relevant scope.

## Other generic-authenticated write routes

Express route registration inspection found **0** non-SPEKO write routes that still use generic `requireAdminToken`. All identified non-SPEKO write routes now have named-scope middleware. Caller mapping is based on repository search; it cannot identify external clients, so several scope grants remain unprovisioned and enforcement must remain disabled until those owners are resolved.

| Route group | Generic-authenticated write paths | In-repository caller and remaining work |
| --- | --- | --- |
| Runtime/provider settings (0) | Both writes now use named scopes. | Voice-runtime writes select the Mini App session actor's token through the bridge. Keypad override clearing has no in-repo caller; external operator ownership remains unknown. |
| Mini App role and payment feature (0) | Both writes now use named scopes. | Role changes select the session actor's named token through the bridge. Payment feature mutation has no in-repo caller; external operator ownership remains unknown. |
| Dead-letter replay (0) | Both writes now use named scopes. | No in-repo replay caller found. These routes can enqueue work, so external operator ownership and dedicated grants remain unresolved. |
| Call-script lifecycle (0) | No generic-authenticated call-script write remains. | Evidence, review submission/decision, promotion, and simulation now have separate scopes and actor-token selection in the Bot Scripts flow. |
| Caller flags (0) | No generic-authenticated write remains in this route family. | Bot `commands/callerFlags.js` selects the mapped Telegram token, and the API uses the authenticated actor for `updated_by`. |
| Inbound default (0) | No generic-authenticated write remains in this route family. | The Bot Scripts flow passes the actor through the API helper for both setting and clearing the default. |
| SMS scripts (0) | No generic-authenticated SMS-script write remains. | Create/clone, update, delete, rollback, review, promotion, simulation, and preview-send routes have separate named scopes where risk differs. Bot `commands/scripts.js` passes the Telegram actor ID for each write and selects the mapped named token when configured. |
| SMS/payment reconciliation (0) | Both writes now use named scopes. | Mini App runbook actions select the session actor's named token through the bridge; external actor scope grants remain. |

The Bot's provider-setting, caller-flags, inbound-default, call-script, and SMS-script write flows select mapped named tokens when configured. The Mini App action bridge also selects the API named token mapped to its authenticated session's Telegram ID. Caller-flags writes use the authenticated actor identity for `updated_by`. With no actor mapping, the bridge falls back to the shared token, which the scope middleware denies after enforcement is enabled.

## Bot callers

- `bot/utils/httpClient.js` attaches the shared `config.admin.apiToken` to requests targeting configured API origins unless a caller supplies an explicit header. Many admin callers pass `null` as the context, so the HTTP client cannot infer a Telegram actor safely.
- Direct shared-token callers include `bot/commands/provider.js`, `sms.js`, `email.js`, `scripts.js`, and API/status workflows in `bot/commands/api.js`; there are also direct headers in `bot/bot.js` and `bot/utils/voiceModels.js`.
- `bot/utils/releaseApprovalApi.js` is the current actor-specific path. It requires a Telegram-ID-to-named-token mapping and fails closed when the mapping is missing.
- Do not globally substitute named tokens in `httpClient`: approval-only actors may lack the scopes needed by unrelated commands. Each command/API operation needs an explicit actor and scope mapping; background or system requests need a separately defined service identity.

## Next migration sequence

1. Resolve the CLI credential contract and provision the evaluation-evidence scope for its operator; identify any external heartbeat caller and confirm expected actor audit semantics, then identify external operators for scoped routes without in-repo callers.
2. Resolve the external owners and migration contracts for scoped routes without in-repository callers; distinguish human actions from background/status calls before provisioning actor identities or service credentials.
3. Provision least-privilege scopes and Telegram/API actor mappings in the intended non-production environment. Migrate remaining human command families with explicit actor identity and fail-closed behavior for scoped mutations.
4. Keep the rollout flag disabled until route and Bot checks pass with non-production credentials, including denial cases for shared, missing, and under-scoped tokens. Exercise coordinated rotation/revocation and record recovery evidence.
5. Remove the shared credential only after every supported client has migrated and the non-production checks establish coverage and recovery behavior.

## Named-token rotation and revocation procedure

Named API tokens are configured by actor ID in `ADMIN_API_USER_TOKENS`; the Bot maps Telegram IDs to the same token values with `TELEGRAM_ADMIN_API_USER_TOKENS`. There is no token-specific revoke endpoint or expiration field in the current implementation, so rotation/revocation takes effect after the API and Bot reload their environment.

1. Generate a fresh random token with at least 32 characters. Do not reuse the shared admin token or another actor's token.
2. In the intended non-production environment, replace the actor's API token and the matching Bot Telegram-ID mapping in the same change window. Update `ADMIN_API_USER_SCOPES` for the API actor before enabling any route that requires those scopes.
3. Restart the API and Bot processes so both load the matching maps. Verify the actor can perform only the expected scoped operations and that another actor, a shared token, and a missing token are denied on those routes.
4. To revoke an actor, remove its entry from the API map and Bot map, restart both processes, and verify the old token is rejected before granting replacement access.
5. Record the change owner, affected actor ID, environment, reload time, and verification result without recording token values.

This procedure is documented only; it has not been exercised against staging. Environment replacement is effectively a single-token-per-actor rotation, so zero-downtime overlap and emergency revocation latency are not yet proven.

## Evidence limits

The inventory is based on route declarations and caller source inspection. It does not prove every runtime path or deployed environment. Mounted API tests currently fail to start in this sandbox with `listen EPERM`; the offline SPEKO preflight reports missing staging configuration and makes zero network requests. No provider operation, PSTN call, deployment, or production migration was performed.
