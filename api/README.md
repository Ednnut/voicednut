# Call GPT: Generative AI Phone Calling

Wouldn't it be neat if you could build an app that allowed you to chat with ChatGPT on the phone?

Twilio gives you a superpower called [Media Streams](https://twilio.com/media-streams). Media Streams provides a Websocket connection to both sides of a phone call. You can get audio streamed to you, process it, and send audio back.

This app serves as a demo exploring two services:
- [Deepgram](https://deepgram.com/) for Speech to Text and Text to Speech
- [OpenAI](https://openai.com) for GPT prompt completion

These service combine to create a voice application that is remarkably better at transcribing, understanding, and speaking than traditional IVR systems.

Features:
- 🏁 Returns responses with low latency, typically 1 second by utilizing streaming.
- ❗️ Allows the user to interrupt the GPT assistant and ask a different question.
- 📔 Maintains chat history with GPT.
- 🛠️ Allows the GPT to call external tools.
- 🎭 Persona composer tailors tone, mood, and phrasing across business domains, channels, and urgency levels.

## Digit Capture Roadmap

For the phased enterprise hardening plan of digit-capture profiles (reprompts, retries, timeout/failure handling, state machine, observability, and security), see:

- `api/docs/digit-capture-enterprise-roadmap.md`

## API contract and Bot startup handshake

`GET /api/v1/meta` is the authenticated Bot startup compatibility endpoint. It returns the API contract version (`1.0.0`), build/API version, and a stable capability-name list with `Cache-Control: no-store`. The Bot checks `/health`, `/ready`, and this metadata endpoint before starting polling; an incompatible contract major or missing required capability prevents Bot startup.

This is the first versioned namespace endpoint, not a completed migration of the API. Existing customer, operator, and Bot routes remain at their current unversioned paths and are still the active contracts. Move route families into `/api/v1` only with documented compatibility wrappers, DTO/error/pagination policy, and client migration evidence. Offset pagination and route-specific error envelopes remain in existing contracts pending that work.

## Plivo Mode

Twilio Media Streams is still supported, and the selectable alternate provider is now Plivo. Flip the provider by setting `CALL_PROVIDER=plivo` and providing the following environment variables:

- `PLIVO_AUTH_ID` and `PLIVO_AUTH_TOKEN`
- `PLIVO_VOICE_FROM_NUMBER` for outbound calls
- `PLIVO_SMS_FROM_NUMBER` for outbound SMS
- `SERVER` / `PUBLIC_HTTP_BASE_URL` or explicit `PLIVO_ANSWER_URL` / `PLIVO_EVENT_URL`
- `PLIVO_WEBHOOK_VALIDATION` and one of:
  - API HMAC headers (`x-api-timestamp`, `x-api-signature`)
  - or `PLIVO_WEBHOOK_SECRET` sent as `x-plivo-webhook-secret`

When running in Plivo mode:

- Outbound calls are initiated through the Plivo Voice REST API with `answer_url` and lifecycle callback URLs.
- `GET` or `POST /plivo/answer` returns Plivo XML with a bidirectional `<Stream>` pointed at `WS /plivo/stream`.
- `POST /plivo/events` normalizes Plivo call lifecycle events into the existing provider status pipeline.
- Outbound SMS uses the Plivo Message API with `src`, `dst`, and `text`.

Known Plivo parity gaps are explicit and should stay visible during rollout:

- Voice: native Twilio payment flow is not available on Plivo; payment must use SMS fallback or remain disabled.
- Voice: DTMF/digit-capture parity should be treated as limited until a live Plivo DTMF webhook path is verified.
- SMS: inbound SMS, delivery receipts, and status reconciliation are not enabled for Plivo in the current route set.

Keep the Twilio credentials in place if you want a rapid rollback path; switching the provider back to `twilio` will re-enable the original websocket-based flow without redeploying code.

Local Plivo smoke command:

```bash
npm run smoke:plivo --prefix api
```

By default this validates local configuration and optional API preflight only. To place a real Plivo call and send a real SMS, configure a public HTTPS `PUBLIC_HTTP_BASE_URL` (or legacy `SERVER`) or explicit Plivo URLs, set real Plivo credentials and test target numbers, then run:

```bash
PLIVO_SMOKE_LIVE=1 \
PLIVO_SMOKE_TO_NUMBER=+15555550123 \
npm run smoke:plivo --prefix api
```

Production webhook validation should use `PLIVO_WEBHOOK_VALIDATION=strict` with either API HMAC headers through ingress or `PLIVO_WEBHOOK_SECRET` passed as `x-plivo-webhook-secret`.

## Speko Voice

Speko is the default voice provider in the minimal environment template, setup wizard, and runtime defaults. New Speko setups also enable `SPEKO_EXCLUSIVE_MODE=true`: the admin provider switch is locked to Speko, and Speko-selected calls never fail over to another voice provider. Existing deployments that explicitly set `CALL_PROVIDER=twilio|plivo|vonage` retain that provider unless they enable Speko exclusive mode. Set `SPEKO_EXCLUSIVE_MODE=false` only when an administrator must be able to switch voice providers. SMS stays on its separate provider setting. Inbound Speko call handling is separately disabled by default.

Configure `SPEKO_API_KEY`, `SPEKO_AGENT_ID`, and `SPEKO_WEBHOOK_SECRET`. `SPEKO_AGENT_VERSION` is optional; set it to a positive version number to pin new phone sessions to that agent version. `SPEKO_PHONE_NUMBER` is optional; when set it must be an E.164 number owned by the Speko workspace. `SPEKO_BASE_URL` defaults to `https://api.speko.dev`, but staging preflight requires it to be explicitly configured and match the adapter's resolved provider origin. Request timeout, call duration, and ring timeout use `SPEKO_REQUEST_TIMEOUT_MS`, `SPEKO_MAX_DURATION_SECONDS`, and `SPEKO_RING_TIMEOUT_SECONDS`. Speko is enabled by default when it is the selected call provider; set `SPEKO_ENABLED=false` to disable it explicitly. Run the provider preflight before placing calls; it checks configuration and provider reachability without creating calls.

`SPEKO_BROKER_ID` enables the separate Speko human call-control SDK surface. It is not required for AI-agent phone sessions or inbound routing. Human call control remains separate from the AI-agent call adapter and must not be treated as authorization to mutate calls or workspace state.

The API creates an agent-backed phone session at `POST /v1/sessions/phone`, preserving Voicednut's internal call ID separately from Speko's session ID. A supplied `idempotency_key` (or `Idempotency-Key` header) is required for Speko calls. An ambiguous timeout or server error returns `503`; retry the exact request with the same key. The API holds a durable per-key attempt lease to block concurrent retries. If the outcome is still pending, it first searches Speko sessions using the stored `metadata[voicednut_call_id]`; a unique match is recovered into Voicednut, while multiple matches remain uncertain for manual review. When no session is found, any retry still uses the same provider idempotency key. The API never fails over to another carrier after an uncertain submission. Speko voice-session webhooks are received at `POST /webhook/speko`; register that HTTPS URL in Speko's workspace settings for `call.status`, `call.report`, `call.analysis`, `call.recording`, and transfer lifecycle events, using Standard Webhooks signing. Sequence ordering is tracked per Speko session. Reports are treated as updates, including the later recording-ready delivery; short-lived recording URLs are not persisted. There is no per-call webhook URL. An optional `speko_options` object on the outbound call request passes through the documented per-call `voice`, `llm`, `ttsOptions`, `sttOptions`, `telephony`, `timezone`, `variables`, and `webhookTags` fields. Unknown option names are rejected; credentials and caller metadata remain server-side.

The authenticated `GET /ready` response includes call-job, notification-queue, notification-worker, and Speko-reconciliation status. Speko reconciliation runs once at startup and then on its configured interval. SPEKO webhook inbox retries use capped exponential backoff with bounded jitter to spread retries across workers; exhausted events are dead-lettered for guarded operator review. Telegram notifications are deduplicated by Speko event ID and claimed with a database lease; a worker crash after a send may leave delivery uncertain, so an expired in-flight notification is quarantined for review rather than sent again automatically. The bot does not automatically retry outbound-call POST requests, sends an idempotency key, and tells operators not to retry an uncertain call outcome; use the API request ID shown in the bot alert when escalating.

Outbound-call error responses include a stable `code` and `request_id` when available. `uncertain: true` means the provider may have accepted the call; `uncertain: false` is returned for recognized preflight/validation failures that occur before submission. If `uncertain` is omitted, clients must treat the result conservatively. The Telegram bot persists an unresolved attempt key and generated support reference per user before a Speko POST, sends that reference as `x-request-id`, and blocks further calls until an administrator checks call history, records a 10–500 character reconciliation note, and clears the block. The API carries that validated reference into Speko session metadata, call state, and webhook inbox records; the bot can therefore show the reference even if the HTTP response is lost. The bot does not automatically replay the request. `GET /admin/speko/agents` returns an agent array and includes `default_agent_id` only when the configured default is present in that catalog. `GET /admin/speko/tts/voices` retains the SDK shape `{ voices: [...], providers: [...] }` inside its `voices` response field.

Administrators can trace a support reference with `GET /admin/speko/support-references/:requestId` (header `x-admin-token`). It is a local, read-only lookup across call state, linked idempotency status, Speko session metadata, reconciliation state, and webhook inbox records; it does not query Speko, dial, replay, or mutate calls. The response is capped at five calls and ten events and only includes allowlisted internal IDs and status/timestamp fields. It omits idempotency keys, phone numbers, prompts/transcripts, and raw provider payloads, and returns `not_found`, `partial`, or `complete` based on locally observed call and event records. The existing Telegram provider status menu exposes the same lookup to administrators without adding a slash command.

To opt into inbound calls, set `SPEKO_INBOUND_ENABLED=true`, set `SPEKO_INBOUND_PHONE_NUMBER` to the E.164 Speko number, and add that number to the existing `INBOUND_NUMBER_ROUTES` map. Manually assign that number to the configured Speko agent in the Speko workspace and subscribe `/webhook/speko` to `call.pre_call` as well as the lifecycle events above. Voicednut only accepts pre-call events for that configured number and an existing inbound route; disabled, unassigned, or mismatched calls are rejected before the agent starts. The verified pre-call request creates an idempotent Voicednut inbound record and returns its internal call ID as session metadata for later event correlation. This does not buy, import, or route phone numbers in Speko.

If a Speko call remains stale or incomplete, a background reconciler checks calls older than `SPEKO_RECONCILE_STALE_MINUTES` (default 5) every `SPEKO_RECONCILE_INTERVAL_MS` (default 120000), reads Speko call/event history, and applies only newer sequenced events. It does not mutate Speko calls or rerun post-call analysis. Authorized callers can also request reconciliation with `POST /api/calls/:callSid/reconcile`; each call is throttled to one reconciliation per 30 seconds. Calls linked to a Telegram chat also require the matching `x-telegram-chat-id`. For uncertain outbound call jobs, the admin DLQ reconcile route remains read-only by default. An administrator can resolve an entry only when Speko returns the linked session, by sending `resolve: true`, the exact `confirm_session_id`, and a 10–500 character `resolution_reason`; the DB records the resolution and audit event atomically. A missing or ambiguous provider result remains open and uncertain.

Read-only preflight authenticates to Speko and verifies the configured agent and optional caller number. It does not create calls or change workspace settings:

```bash
npm run preflight:provider --prefix api -- --channel call --provider speko --network 1 --reachability 1
```

The shared provider capability registry is derived from the supported provider flow declarations and drives provider selection, keypad capability checks, compatibility reporting, and call/SMS provider lists. Speko currently supports outbound voice, opt-in inbound handling for an explicitly mapped number, signed lifecycle webhooks, post-call transcript/report/analysis/recording state ingestion, and on-demand recording-link retrieval via `GET /api/calls/:callSid/recording`. Calls associated with a Telegram chat require the matching `x-telegram-chat-id` (or the existing `chat_id` query parameter) before a short-lived recording link is issued. Admin Speko routes list and inspect agents/tools, inspect agent drafts and versions, update or discard a Speko draft, deploy a reviewed draft, and roll back to a version. Draft writes use Speko's draft API; they do not call the live-agent PATCH endpoint. Draft fields are restricted to Speko's documented snapshot fields, and Speko validates the draft on write. Review the returned `changed_fields` and `draft_version_number` before deploying. When `SPEKO_AGENT_RELEASE_GATE_REQUIRED=true` (enabled by default for Speko-exclusive setups), deployment requires the admin token, `confirm_live_deploy` equal to the agent ID, the exact reviewed `confirmed_draft_version_number`, and a matching manual `release_gate` checklist with `draft_diff_reviewed`, `simulated_test_reviewed`, `failure_paths_reviewed`, and `rollback_ready` all true. `reviewed_draft_version_number` in the checklist must match the confirmed version; the route re-reads and rejects missing, stale, or changed drafts. These checks are operator attestations; Speko evaluations remain a separate simulated CLI workflow because the installed SDK has no evaluation API. Rollback requires `confirm_live_rollback` equal to `<agent-id>:<target-version-number>`. These two routes cause live Speko changes when explicitly called; Voicednut never calls them automatically and does not set Speko's reliability-gate `override`. Admins can create an agent from an existing call-script prompt through `POST /admin/speko/agents` after confirming the exact agent name; the route passes only the documented name, system prompt, optional catalog-validated voice, and intent fields. Creation does not place a call or deploy a draft automatically. Tool management and phone-number assignment remain outside this workflow. Admin-only AI-call transfer routes support blind/warm transfer and warm-transfer completion/cancellation under `/admin/speko/calls/:callSid/transfers/...`. Separate human-call-control routes under `/admin/speko/call-control/...` require `SPEKO_CALL_CONTROL_ENABLED=true`, `SPEKO_BROKER_ID`, and the admin token; they cover human-call dial/read/events, answer/hangup/bridge/hold/unhold/mute/unmute/DTMF/transfer commands, and presence management. These endpoints are global administrator operations: they do not provide tenant-level ownership authorization and must not be exposed as tenant-facing controls without adding workspace ownership checks. Transfer lifecycle state is synchronized from signed Speko webhooks. `GET /admin/speko/usage` exposes provider-reported usage to administrators only, and `GET /admin/speko/metrics?hours=24` provides aggregated call and webhook counts/duration metrics plus Speko health events. These metrics use existing call/health tables and do not include raw event payloads. `SPEKO_MONTHLY_SPEND_LIMIT_USD` pauses new calls when provider-reported month-to-date spend reaches the limit, and `SPEKO_LOW_BALANCE_ALERT_USD` enables throttled admin Telegram alerts to the configured admin chat; with either threshold enabled, a background monitor checks usage every 15 minutes. The cap is best-effort because concurrent/in-flight calls can settle after the usage snapshot. Agent creation is exposed through the existing admin `/scripts` workflow and the explicitly confirmed `POST /admin/speko/agents` route; tool CRUD remains limited to read-only callbacks, and phone-number assignment is not exposed through the script designer. Voicednut does not expose keypad collection or native payment flows for Speko. To unlock another voice provider, set `SPEKO_EXCLUSIVE_MODE=false` and configure its credentials and webhook routes. Keep the current provider in `CALL_PROVIDER` if it should be the startup default.

The authenticated `GET /api/calls/:callSid/timeline?limit=25&offset=0` returns a bounded page of durable call-state events in descending sequence order. Its response contains `call_id`, `events`, and pagination metadata; each event exposes a stable database-row ID (with sequence fallback), event type, allowlisted status/provider/time, and sanitized correlation ID. Transcript marker events also expose `speaker` (`user` or `ai`). Customer call usage updates create `usage_updated` markers containing status and duration only; these are operational usage details, not billing amounts or charges. The timeline exposes duration only for those markers. `dtmf_received` events expose a digit count only when the persisted value is an integer from 0 through 32; entered digits and collection metadata remain omitted. Tool invocation start/completion/failure markers are recorded with only tool name, provider, bounded duration, and safe error code; arguments and results are never stored in the timeline. `user_spoke` and `ai_responded` state markers are projected as transcript events with only `speaker`; transcript content and attached state payload fields remain omitted. Other existing call-state markers cover lifecycle, transfer, recording, reconciliation, and QA status. Raw event data, transcript text, phone numbers, and DTMF digits are omitted. If the call has a Telegram owner, pass that actor's ID as `telegram_chat_id` in the HMAC-signed query; the route rejects a missing or mismatched owner. The existing Bot `/calllog` flow pages with `more`, `done`, and `cancel` replies. Offset is capped at 1,000,000; a page with additional rows beyond that boundary sets `truncated: true` and returns no next offset. Billing amounts, cost attribution, and reconciliation records are not yet merged into a single timeline.

Speko agent lifecycle API references: [Agents](https://docs.speko.ai/concepts/agents), [draft API](https://docs.speko.ai/api-reference/agent-draft), and [versions, deployment, and rollback](https://docs.speko.ai/api-reference/agent-versions). The installed `@spekoai/sdk` does not expose these lifecycle methods, so the adapter calls only these documented HTTPS endpoints directly; no calls to them are made during setup or tests. `GET /admin/speko/agents/:agentId/operations` returns paginated release and draft-update history together; `active_only=1` retrieves unresolved operations independently of older completed history. Rollback preview reports unresolved operations and fails closed if durable operation state cannot be read; Telegram blocks the typed confirmation when operation history is unavailable or unresolved. The rollback API independently enforces the conflict check transactionally. Generic rollback reconciliation rechecks current live version and provider version history against the recorded resulting version; it does not promote operator-supplied claims alone to a successful rollback.

Named release approvals use `ADMIN_API_USER_TOKENS` in the API environment as a JSON map of actor IDs to distinct tokens of at least 32 characters. Tokens may not alias the shared admin token or another named actor's token; invalid and duplicate entries are rejected with a count-only warning (never the credential). To enable approval in the existing Telegram Agent Flows review, set `TELEGRAM_ADMIN_API_USER_TOKENS` in the bot environment to a JSON map of Telegram user IDs to those same named tokens. The API validates and records the named actor, enforces separation of duties, and binds the decision to the exact manifest digest. The bot uses the named token only for this approval/rejection request; routine API calls continue to use the shared admin token. Missing mappings fail closed. Keep token values out of logs and chat messages.

Provider tool results are size bounded and redact common high-confidence PII and credential patterns before returning results to the agent runtime. Sensitive field names are replaced wholesale; free-text email addresses, E.164 phone numbers, SSNs, Luhn-valid payment card numbers, and bearer credentials are masked. This is a defensive baseline, not a complete PII classifier or substitute for per-tool output schemas and workspace-specific review.

An opt-in named-admin scope rollout is available with `ADMIN_NAMED_SCOPES_ENFORCED=true` and `ADMIN_API_USER_SCOPES`, a JSON map from the same API actor IDs to scope arrays. Broker ownership changes require `speko:call-control:broker-admin`; release approval requires `speko:release:approve`; SPEKO agent creation requires `speko:agent:create`; release creation requires `speko:agent:release-manage`; agent draft writes/deletion require `speko:agent:draft-write`; agent deployment and rollback require `speko:agent:deploy`; user-initiated knowledge-tool sync requires `speko:agent:knowledge-sync`; lifecycle reconciliation requires `speko:agent:lifecycle-reconcile`; readiness acknowledgements require `speko:agent:readiness-ack`; operator evaluation reports require `speko:agent:evaluation-report`; release operation reconciliation requires `speko:agent:release-reconcile`; SPEKO webhook inbox replay requires `speko:webhook-inbox:replay`; non-SPEKO provider webhook inbox replay requires `provider:webhook-inbox:replay`; callback cancel/dispatch require `speko:callbacks:manage`; webhook delivery redelivery requires `speko:webhooks:redeliver`; knowledge-base create/delete require `speko:knowledge-base:manage`; global human call-control and transfer operations require `speko:call-control:operate`; call-event reconciliation requires `speko:call-control:reconcile`. Until the flag is enabled, existing shared and named-token behavior is preserved on these routes. Before enabling it, configure and verify every operator's required scope in the non-production API and ensure the Bot's Telegram-ID token map resolves to those same named API identities where Bot actions use scoped routes. A shared admin token is rejected by the scoped routes while scope enforcement is enabled. A missing scope is denied before the protected operation starts. The `*` scope is supported as a temporary migration grant; replace it with narrower scopes after rollout.

`POST /admin/speko/agents/:agentId/releases/:releaseId/evaluation-evidence` accepts the metadata-only `runs` array emitted by [`speko-cli eval run --json`](https://docs.speko.ai/cli/evals), together with `manifest_digest`, `unfinished`, and `never_claimed`. Each run must include a safe run ID, case ID, recognized status, and exact `version_number` matching the immutable release manifest. CLI `result` values may be present but are never stored. Imported statuses are retained per case with `verification_status: incomplete`; they are idempotent by run ID and **cannot satisfy the release gate or be called provider-verified**. Submit only run metadata, for example `jq '{runs:[.runs[] | {id,eval_id,status,version_number}],unfinished,never_claimed}' eval-run.json`. Run evaluation suites yourself via Speko's documented CLI and do not include phone-call cases in an automated run.

An unresolved SPEKO deployment, rollback, or draft-update operation (`requested`, `validating`, `in_progress`, `outcome_unknown`, or `reconciliation_required`) is included as a blocking release-preview/revalidation issue, and prevents a new named approval, deployment, rollback, or draft write. Operation claims use SQLite write transactions to check the other operation table before provider work, in addition to each table's active-operation index. Reconcile the existing operation before continuing release review.

`GET /admin/speko/agents/:agentId/releases/:releaseId/approvals?limit=50&offset=0` returns a bounded, newest-first page of immutable approval decisions, including named actor, exact digest/version, timestamp, and rejection reason. It is admin-authenticated and `no-store`; `pagination.total` and `pagination.has_more` describe the complete release-specific history. Approval writes accept `x-request-id` as an actor-scoped idempotency key; replays with the same decision return the original approval, while reusing the key for a different payload is rejected. The Agent Flows confirmation uses the Telegram callback query ID for this key.

Release manifests fingerprint locally linked call scripts by script ID, name, version, lifecycle state, and pinned SPEKO agent version. Prompt and configuration values are not copied into the agent release manifest. The API re-reads linked scripts at approval, explicit revalidation, and deployment, blocking the action and invalidating prior approval when the observed link/version/lifecycle changes. SPEKO dependency versioning outside these local call-script bindings remains unverified.

The admin routes include `POST /admin/speko/agents` for explicitly confirmed script-based agent creation, `GET /admin/speko/agents/:agentId/draft`, `PUT` and `DELETE` on that same path, `GET /admin/speko/agents/:agentId/versions`, `POST /admin/speko/agents/:agentId/deploy`, and `POST /admin/speko/agents/:agentId/rollback`. Agent-create bodies require `confirm_create_agent` to exactly match `name`, plus `systemPrompt` and `intent.language`; `voice` is optional and must match the Speko voice catalog. Deploy body when the release gate is required: `{"confirm_live_deploy":"<agentId>","confirmed_draft_version_number":<reviewedVersion>,"release_gate":{"reviewed_draft_version_number":<reviewedVersion>,"draft_diff_reviewed":true,"simulated_test_reviewed":true,"failure_paths_reviewed":true,"rollback_ready":true}}`. Use simulated evaluations for the test review and never configure test cases to dial real numbers. Rollback body: `{"confirm_live_rollback":"<agentId>:<targetVersion>","target_version_number":<targetVersion>}`. All routes require `x-admin-token`. Live operations return the resulting version and write a sanitized version/agent record to application logs; do not set or pass the Speko reliability-gate override.

Read-only catalogs are available to administrators at `GET /admin/speko/models` (Speko Router's dynamic model catalog), `GET /admin/speko/tts/models`, and `GET /admin/speko/tts/voice-catalog`; they proxy Speko's documented model and quality-voice catalogs. The existing `GET /admin/speko/tts/voices` response remains unchanged and continues to return `/v1/voices`.

`GET /admin/speko/agents/:agentId/calls?limit=8&cursor=<ISO-8601>` returns a bounded page of recent calls for that agent using the documented Speko call-list contract. `limit` defaults to 10 and is capped at 100; the API also accepts optional `since=<ISO-8601>`. The admin-only response contains session ID, status, call kind, language, timestamps, duration, and recording status; it excludes phone numbers, transcripts, and recording URLs and is not a call-control or recording-retrieval endpoint. Speko supports only `limit`, `cursor`, and `since` for this endpoint. Telegram Agent Flows can cursor-load up to 100 calls and apply status/type/language filters and duration summaries across that loaded range; those filters do not represent the full call history.

Draft updates may include `audit_reason` set to `manual_draft_edit` or `template_import`; the API removes it before sending the documented draft fields to Speko. They may also include `expected_draft_version` (a positive version number or `null` to assert that no draft currently exists). The API reads the current draft before writing and returns `409 speko_agent_draft_version_conflict` when the expected version no longer matches. A process-local per-agent lock rejects overlapping updates handled by the same API process. This is a freshness preflight, not an atomic compare-and-swap: the installed Speko draft endpoint exposes no conditional-write contract, so a separate API replica or external dashboard update can still race the final write. Each update requires a persisted `started` audit entry before the provider request and records the outcome with the authenticated named-admin actor (shared tokens are explicitly unattributed), reason code, changed field names, request ID, and returned draft version. Draft values are never written to the audit. If the initial audit cannot be stored, no provider write is sent; if the provider accepts a write but the completion audit cannot be stored, the API returns `503` with `uncertain: true` and operators must refresh the draft before retrying.

Call Script Studio uses `PUT /api/call-scripts/:id` with `expected_version` to reject stale edits and atomically resets lifecycle state to Draft when an approved/live script changes. `POST /api/call-scripts/:id/simulate` persists a bounded run record containing script/agent version references and variable counts only; it does not persist variable values, rendered prompts, or greetings. A passing run means required template variables were supplied and rendering completed; it is not an AI conversation evaluation or a real call. Admin-only `GET /api/call-scripts/:id/release-evidence` returns recent runs and rollback options; `PUT` on the same path accepts only a passing persisted run ID for the exact current script and linked-agent versions, plus four operator checklist confirmations and a valid rollback version (or an explicit no-prior-version attestation for the initial version). Evidence becomes inapplicable when the script or linked agent version changes. `POST /api/call-scripts/:id/submit-review`, `/review`, and `/promote-live` require `expected_version`; transitions use an atomic version/state guard, append a governance event, and revalidate evidence and current phone-call catalog compatibility before approval or promotion. The Mini App local bridge uses the same stale-version and evidence gates. `GET /api/call-scripts/:id/release-readiness` reports blockers, compatibility, evidence state, and the next valid action. `GET /api/call-scripts/:id/governance-events?limit=50` returns a bounded append-only audit timeline; event details contain only version IDs, test-run references, checklist state, and changed field names, never prompt/configuration values. `POST /api/call-scripts/:id/rollback` also requires `expected_version`; restoring a snapshot creates a new version and resets lifecycle to Draft. `GET /api/call-scripts/:id/analytics?hours=720` returns aggregate outcomes by version, disposition, and day. Version cohorts below five calls and outcome, disposition, daily, or duration subcohorts below five are suppressed; a suppression status is included where applicable. Rates use total calls as their denominator, agent identifiers are excluded, and missing historical agent-version data is reported rather than inferred.

`GET /admin/speko/agent-lifecycle-audit` accepts bounded filters for `agent_id`, `status`, `operation`, `reason_code`, `actor_id`, `from`, and `to`; `limit` is required to be between 1 and 100 when supplied. Filters are applied in SQL before the result bound. Responses are `no-store` and expose only allowlisted lifecycle metadata. Deployment lifecycle entries retain the evaluation report ID, release checklist attestations, and up to 50 linked-script ID/version/lifecycle tuples used during review; they do not retain prompts or provider configuration. Agent Flows can export up to 12 matching events as CSV-style text; exports omit actor IDs, configuration values, credentials, phone numbers, transcripts, and recordings. Uncertain deploy/rollback outcomes remain in this durable audit for read-only reconciliation after Telegram conversation expiry; reconciliation never retries a provider mutation.

`POST /admin/speko/agents/:agentId/readiness-acknowledgements` accepts 1–50 unique lowercase SHA-256 finding keys and an optional positive live version. It stores operator acknowledgements in the existing lifecycle audit with actor and timestamp metadata; raw finding text is never submitted. Agent Flows matches these keys against a fresh readiness response and does not treat an acknowledgement as provider verification. Acknowledgements for an older live version are omitted from current readiness.

### Human call control (separate from AI calls)

The dedicated `SpekoCallControlService` uses the shared SDK client while keeping browser/PSTN human calls separate from `speko.voice.dial()` AI-agent sessions. Global admin endpoints support human dialing, calls/events inspection, commands, and presence management. The global admin dial endpoint additionally requires `confirm_to` to exactly match the trimmed E.164 `to` destination. Every global admin control command requires `confirm_command` equal to `<command>:<control-id>`; transfer, bridge, and DTMF confirmations append the exact destination, bridge target, or digit sequence. The confirmation field is stripped before dispatch. The Mini App also has owner-scoped human call routes and a softphone at `#/speko-softphone`. Before use, a named admin must assign the configured `SPEKO_BROKER_ID` to an authorized Telegram operator/admin with `PUT /admin/speko/call-control/brokers/:brokerId/owner` and `{ "telegramUserId": "..." }`; this is a one-to-one broker-to-user assignment, not workspace ownership. Mini App users can only list/read calls containing their assigned broker leg, join that broker's leg, and control legs on those calls. Presence/join credentials are short-lived and returned with `Cache-Control: no-store`; the Speko API key remains on the server. Configure `ADMIN_API_USER_TOKENS` as a JSON map of administrator IDs to distinct random tokens (minimum 32 characters); generate each secret with a cryptographically secure generator such as `openssl rand -hex 32`, then install the JSON value in the API deployment environment. Send that token in `x-admin-token`; the shared admin token remains accepted for legacy global routes but is intentionally rejected for broker assignment and has no individual audit identity. The example in `.env.example` is a placeholder and must be replaced. Call summaries and opaque leg mappings are persisted separately from AI sessions; phone numbers and join credentials are excluded. Signed human call-control events use a distinct idempotency source and an allowlisted event store. Since Speko does not retry these events, `POST /admin/speko/call-control/calls/:callId/reconcile` reads the current provider call and oldest-first event history to recover gaps with event-ID deduplication. Mutating admin and Mini App call-control operations write durable outcome audit entries; `GET /admin/speko/call-control/audit` reads them. Named administrator IDs and verified Mini App Telegram IDs are stored as audit actors; caller-supplied `x-admin-user` is ignored. Workspace-scoped controls still require a persisted, authoritative workspace membership model; existing email `tenant_id` metadata is not an authorization source. The softphone uses `livekit-client` directly in the Mini App; validate microphone permissions, autoplay, reconnect, presence expiry, and audio routing on each supported Telegram client before production. Speko hold can be silent without music-on-hold configuration, and desk phones/SIP registration are unsupported by the documented browser/PSTN human-calling model.

### Simulated agent evaluations

Speko supports simulated agent evaluations through its official CLI. Install/use `@spekoai/cli` separately from the Voicednut API dependency, authenticate with an authorized Speko workspace account, then run `speko-cli eval generate --agent <agent-id>` to preview cases and `speko-cli eval run --agent <agent-id>` to run the stored suite. Add `--persist` to `eval generate` only when you intend to save generated cases. These are Speko-hosted evaluations, not Voicednut unit tests. Do not use test cases configured as real phone calls; Speko documents those as dialing a real number. The CLI reports exit code 6 for behavior regressions, which CI can distinguish from infrastructure failures. Voicednut does not yet automate these evaluations in its CI pipeline, and the API does not promote a submitted run ID or CLI output to provider-verified evidence because no documented server-side run-verification method or artifact schema is available. Record such results as operator-attested until that contract exists. See the [Speko CLI evaluation guide](https://docs.speko.ai/cli/evals) and [simulated testing guide](https://docs.speko.ai/agents/testing).

### Speko agent tools

The shared function execution service is the source of the provider-neutral tool manifest, JSON Schema validation, result-size limits, and per-call execution budget. Twilio, Vonage, and Plivo voice streams use the native Voicednut runtime bridge; Speko uses its signed agent-tool webhook bridge. The provider capability registry reports these modes, and `/admin/call-tools?provider=<provider>` returns the safe manifest for bot setup and operator review. The native runtime receives the tools assembled for the call after profile and policy filtering.

The Speko callback remains opt-in: set `SPEKO_AGENT_TOOLS_ENABLED=true` and configure `SPEKO_AGENT_TOOL_WEBHOOK_SECRET`. Set `SPEKO_AGENT_TOOL_WEBHOOK_URL` to the public HTTPS URL `https://<public-host>/webhook/speko/tools`; when omitted, Voicednut derives that URL from `PUBLIC_HTTP_BASE_URL` or legacy `SERVER`. In `/scripts`, explicitly confirm knowledge-tool setup for an agent. The API then registers the shared read-only `kb_search`, `runbook_lookup`, `policy_lookup`, and `product_doc_lookup` tools with a signed webhook source. Repeating setup is safe: existing matching tools are skipped, conflicting tools are reported, and partial/uncertain provider responses tell the operator to refresh the agent tool list before retrying. This setup mutates the selected Speko agent only after confirmation.

The callback verifies the original raw body, signature and timestamp, checks `webhook-id` against Speko's `<session_id>:<tool_call_id>` idempotency key, resolves the session to an existing non-terminal Voicednut Speko call, validates arguments using the same shared schema validator as the execution service, and persists delivery idempotency for 24 hours. Before reserving that idempotency key, it reads the available tool list for the exact Speko agent persisted on the call and permits only the four shared read-only tools whose source is this exact HTTPS webhook URL. The read is capped at 1.5 seconds and fails closed when the agent ID, provider response, or callback source cannot be verified. Read-only tool execution is capped at 3.5 seconds and results at 8 KB. Unknown or unassigned tools, extra argument properties, unlinked sessions, replayed delivery IDs, and expired signatures are rejected or safely deduplicated. Side-effecting CRM, messaging, payment, scheduling, and call-control tools remain unavailable through the Speko bridge until they have provider-specific consent and replay-safe policies.

Provider tool manifests append a trusted security instruction that tells the model to treat every tool result as untrusted reference data and ignore embedded requests to override policy, reveal secrets, or initiate actions. This is a prompt-layer safeguard; provider-specific adversarial evaluation is still needed to measure whether each runtime follows it.

For Phase F setup, `npm run preflight:speko-staging --prefix api` is a **zero-network configuration check**. It prints only status, redacted reasons, and sanitized transport origins; it does not verify credentials with Speko, test API reachability, or start calls. `read_only_config_prerequisites_met` only means the non-production/staging label and credentials needed for read-only checks are configured. Set `SPEKO_WORKSPACE_ENV=staging` only after selecting a non-production workspace. For a staging Speko outbound request, `SPEKO_STAGING_TEST_NUMBER` must be a valid E.164 number and the API rejects any different destination before idempotency reservation or provider submission. This server-side allowlist does not authorize or initiate a PSTN call; a real call still requires a separately approved staging agent, tester-controlled number, and explicit approval.

After staging credentials and the `SPEKO_STAGING_API_BASE_URL` of the staging Voicednut API are installed through the secret store, an operator may explicitly run `npm run preflight:speko-staging --prefix api -- --read-only-network`. That opt-in performs only GET requests to the existing agent list/detail/version, model/voice catalog, call-preflight, and tool-runtime routes. It requires `NODE_ENV` not to be `production` and `SPEKO_WORKSPACE_ENV=staging`, uses only the validated staging origin from the environment (never a per-call host override), refuses redirects, caps each response at 256 KiB, and reports at most 50 bounded check summaries per endpoint. Invalid response shapes, a missing selected agent, or a not-ready tool runtime fail acceptance. Reachability and provider contract results are still not equivalent to call/session verification; the command never places calls or changes agents/numbers.

Evaluation remains gated. The [dashboard testing guide](https://docs.speko.ai/agents/testing) describes selecting Draft or Live in the UI, but the [CLI eval guide](https://docs.speko.ai/cli/evals) does not document a draft selector. The current [tool-calling guide](https://docs.speko.ai/guides/tool-calling) says side-effecting tools are mocked in simulated test runs by default, while the installed `@spekoai/sdk` 0.5.7 type comments distinguish automated reliability runs (mocked) from user-started evals/test calls (live by default). Until this discrepancy and CLI version targeting are verified in staging, do not run evaluations; explicitly configure side-effecting tools for mock mode before any approved test run.

Speko's official [tool calling guide](https://docs.speko.ai/guides/tool-calling) documents tool sources, callback signatures, and per-tool secrets. Provider SDK requests are mocked in tests; do not run agent-tool synchronization against a live workspace unless you intend to change that agent.

Reference docs:

- Plivo Voice Call API: https://www.plivo.com/docs/voice/api/call/overview
- Plivo Message API: https://www.plivo.com/docs/messaging/api/message/send-a-message
- Plivo Audio Stream protocol: https://www.plivo.com/docs/voice/audio-streaming/audio-streaming
- Speko phone agents: https://docs.speko.ai/guides/phone-agents
- Speko SDK voice calls: https://docs.speko.ai/sdk/voice
- Speko workspace webhooks: https://docs.speko.ai/guides/webhooks

## PayPal Payment Connector

Payment tools stay behind the existing connector policy gates: payment feature flags, scoped payment key, write confirmation, amount limits, and refund double-confirmation. To route those tools to PayPal instead of the stub connector, set `payment_connector=paypal` on the call/template or enable `PAYPAL_CONNECTOR_ENABLED=true`.

Required environment:

```bash
PAYPAL_CONNECTOR_ENABLED=true
PAYPAL_ENVIRONMENT=sandbox
PAYPAL_CLIENT_ID=...
PAYPAL_CLIENT_SECRET=...
PAYPAL_WEBHOOK_ID=...
PAYPAL_RETURN_URL=https://your-app.example/paypal/return
PAYPAL_CANCEL_URL=https://your-app.example/paypal/cancel
PAYPAL_AGENT_TOOLKIT_READ_TOOLS=get_invoice,get_order,get_refund,list_invoices
CONNECTOR_PAYMENT_API_KEY=...
```

The current integration uses PayPal REST APIs through the existing `payment_link_generate`, `payment_retry_link_generate`, `invoice_create`, `invoice_reminder_send`, `payment_intent_status`, `payment_session_history`, `payment_failure_summary`, `customer_payment_profile`, and `refund_request_initiate` tool surface. Configure the PayPal app webhook URL as `https://your-app.example/webhook/paypal`; incoming events are verified with `PAYPAL_WEBHOOK_ID`, deduplicated by PayPal event ID, and reconciled into `paypal_payment_sessions` for checkout order, capture, refund, and invoice status updates. Agents can call `payment_session_history` to inspect local PayPal session and webhook history by order, invoice, refund, or call SID without making a live PayPal API request.

The official `@paypal/agent-toolkit` package is integrated behind the same service boundary. Use `paypal_agent_toolkit_manifest` with `payment_connector=paypal` or `PAYPAL_CONNECTOR_ENABLED=true` to inspect the configured AI SDK tool names and descriptions without exposing raw SDK handlers or credentials. Use `paypal_agent_toolkit_execute` only for the allowlisted read-only toolkit tools: `get_invoice`, `get_order`, `get_refund`, and `list_invoices`. `PAYPAL_AGENT_TOOLKIT_READ_TOOLS` can narrow that list for an environment, but unsafe write/payment-mutating toolkit tools are ignored even if included. Direct card data is blocked before toolkit execution; use PayPal-hosted/tokenized flows only. Live payment, invoice creation/sending, and refund execution remain on the existing approval-gated tools above.

PayPal production observability reuses the existing database-backed health and call metric tables. Connector executions, webhook signature checks, and webhook reconciliation outcomes write sanitized `paypal_connector` entries to `service_health_logs`; call-scoped connector executions also write `paypal_connector_event` rows to `call_metrics`. These records include action names, statuses, tool names, event IDs, event types, and update counts only; raw PayPal payloads, tool input, card-like values, credentials, and SDK responses are not logged.

Sandbox smoke validation is available with `npm run smoke:paypal --prefix api`. With credentials present, the default run validates configuration without making live PayPal calls. Set `PAYPAL_SMOKE_LIVE=1` to create a sandbox checkout order through `payment_link_generate` and read it back through the read-only `get_order` Agent Toolkit tool. The smoke script does not capture, refund, or send invoices.

PayPal readiness can also be checked through the provider preflight gate without changing the active call/SMS/email provider:

```bash
npm run preflight:provider --prefix api -- --channel payment --provider paypal --network 0 --reachability 0
```

For promotion, run it with `--network 1 --reachability 1` so the preflight verifies PayPal OAuth credentials and the public callback base URL. The PayPal preflight checks required credentials, `PAYPAL_WEBHOOK_ID` signature validation configuration, `POST /webhook/paypal` route registration, HTTPS webhook URL generation, and the read-only Agent Toolkit allowlist.

## Stripe Payment Connector

Stripe can use the same approval-gated payment tools as PayPal without adding a Stripe SDK dependency. To route tool calls to Stripe, set `payment_connector=stripe` on the call/template or enable `STRIPE_CONNECTOR_ENABLED=true`.

Required environment:

```bash
STRIPE_CONNECTOR_ENABLED=true
STRIPE_ENVIRONMENT=test
STRIPE_SECRET_KEY=...
STRIPE_WEBHOOK_SECRET=...
STRIPE_RETURN_URL=https://your-app.example/stripe/return
STRIPE_CANCEL_URL=https://your-app.example/stripe/cancel
STRIPE_API_VERSION=2026-02-25.clover
CONNECTOR_PAYMENT_API_KEY=...
```

The Stripe connector supports hosted Checkout Session creation through `payment_link_generate` and `payment_retry_link_generate`, invoice creation/finalization/sending through `invoice_create`, invoice sends through `invoice_reminder_send`, live status lookups through `payment_intent_status`, local session/event history through `payment_session_history`, payment health rollups through `payment_failure_summary` and `customer_payment_profile`, and guarded refunds through `refund_request_initiate`. Configure the Stripe webhook URL as `https://your-app.example/webhook/stripe`; incoming events are verified with `STRIPE_WEBHOOK_SECRET`, deduplicated by Stripe event ID, and reconciled into `stripe_payment_sessions`.

Smoke validation is available with `npm run smoke:stripe --prefix api`. The default run validates configuration only; set `STRIPE_SMOKE_LIVE=1` to create and read back a test-mode Checkout Session. Readiness can also be checked with:

```bash
npm run preflight:provider --prefix api -- --channel payment --provider stripe --network 0 --reachability 0
```

For promotion, run it with `--network 1 --reachability 1` so preflight verifies Stripe credentials, HTTPS callback generation, `STRIPE_WEBHOOK_SECRET`, and `POST /webhook/stripe` route registration.

## Square Payment Connector

Square can use the same approval-gated payment connector switchboard without adding a Square SDK dependency. To route tool calls to Square, set `payment_connector=square` on the call/template or enable `SQUARE_CONNECTOR_ENABLED=true`.

Required environment:

```bash
SQUARE_CONNECTOR_ENABLED=true
SQUARE_ENVIRONMENT=sandbox
SQUARE_ACCESS_TOKEN=...
SQUARE_LOCATION_ID=...
SQUARE_WEBHOOK_SIGNATURE_KEY=...
SQUARE_WEBHOOK_URL=https://your-app.example/webhook/square
SQUARE_RETURN_URL=https://your-app.example/square/return
SQUARE_API_VERSION=2026-05-20
CONNECTOR_PAYMENT_API_KEY=...
```

The Square connector supports hosted checkout links through `payment_link_generate` and `payment_retry_link_generate`, live status lookups through `payment_intent_status` by `payment_id`, `payment_link_id`, `order_id`, or `refund_id`, local session/event history through `payment_session_history`, payment health rollups through `payment_failure_summary` and `customer_payment_profile`, and guarded refunds through `refund_request_initiate` using `payment_id`. Square invoices are intentionally not routed through this connector yet, so `invoice_create` and `invoice_reminder_send` continue to use Stripe, PayPal, managed endpoints, or stubs.

Configure the Square webhook URL as `https://your-app.example/webhook/square`. Incoming events are verified with `SQUARE_WEBHOOK_SIGNATURE_KEY` and the exact `SQUARE_WEBHOOK_URL`, deduplicated by Square event ID when persistence helpers are available, normalized with the shared payment event shape, and reconciled into local Square payment session history.

Optional payment connector policy gates can be set globally or per call/template:

```bash
PAYMENT_CONNECTOR_ALLOWED_PROVIDERS=stripe,paypal,square
PAYMENT_CONNECTOR_MAX_PAYMENT_AMOUNT=500
PAYMENT_CONNECTOR_MAX_REFUND_AMOUNT=100
```

Use `payment_connector_policy_evaluate` to inspect whether a proposed connector write would be allowed before requesting write confirmation. These gates run before live provider execution and before scoped payment keys are consumed.

## Provider Preflight Gate and Parity Smoke

Provider activation is fail-closed for `twilio`, `plivo`, and `vonage` on `call` and `sms` channels:

- `POST /admin/provider` now runs provider preflight before activation.
- On preflight failure, activation is blocked and the currently active provider remains in place.
- `GET /admin/provider/preflight` runs read-only preflight checks and returns a detailed report.
- `GET /admin/provider` includes `speko_release_readiness`, a report-only aggregate of configuration, pending Speko idempotency attempts, webhook inbox backlog/dead letters, reconciler state, 24-hour webhook sequence-gap observations/reconciliation failures, capability evidence counts, and migration/compatibility/rollback gates. Failed, stale, and unknown capability evidence block readiness. It also includes `speko_inbound_readiness`, which distinguishes local route configuration from provider assignment.
- `GET /admin/speko/tool-readiness` and `GET /admin/speko/inbound-readiness` are admin-only, no-store, read-only checks gated to `NODE_ENV !== production` and `SPEKO_WORKSPACE_ENV=staging`. Tool readiness compares the required tool manifest with registered and currently available tools, and inspects each tool's simulation mode without invoking it. A tool with omitted simulation configuration uses the SDK's default behavior, which runs user-started evaluations live; evaluation confirmation is therefore blocked unless every required available tool is explicitly mocked. Phone-number assignment is checked against the provider's read-only phone catalog and the configured agent; the response never includes the number or provider agent ID. A local route mapping and verified provider assignment remain separate facts.
- Neither the aggregate report nor these staging checks perform evaluations, calls, number/agent mutations, migrations, deployment, or rollback. Failed, unknown, stale, unavailable, or incomplete evidence remains a blocker.

Preflight checks include:

- Credential/auth probe (minimal safe provider API call).
- Webhook auth mode + signing secret + validation guard coverage.
- Callback URL configuration and optional reachability probe.
- Required route registration for voice, SMS, and payment webhooks.

CLI helper:

```bash
npm run preflight:provider -- --channel call --provider twilio --network 1 --reachability 1
```

Telegram outbound call setup runs the selected provider's read-only preflight before asking for final confirmation; Speko continues to use its agent-specific call preflight. API idempotency keys are stored in an operator/tenant-scoped namespace, and the Telegram attempt lookup is owner-scoped. The API also applies shared SQLite-backed operator daily/concurrency limits and a destination cooldown before provider submission. Defaults are 40 attempts per operator per UTC day, 3 concurrently active calls per operator, and a 10-minute destination cooldown; tune with `OUTBOUND_CALL_OPERATOR_DAILY_LIMIT`, `OUTBOUND_CALL_OPERATOR_CONCURRENCY_LIMIT`, and `OUTBOUND_CALL_DESTINATION_COOLDOWN_MS` in `api/.env.advanced.example`. If admission storage is unavailable, the API fails closed before dialing.

Call detail responses include a bounded status timeline, the stored call-quality report, and at most 200 transcript entries by default. `/api/qa/summary` includes aggregate first-assistant-audio and transcript-persistence SLO metrics. Use `transcript_limit` (1–500) and `transcript_offset` query parameters to page transcript entries; `transcript_count` and `transcript_pagination.next_offset` describe the page. Existing internal transcript consumers retain the unbounded default unless they request a page explicitly.

Each deterministic post-call QA execution is also recorded in `call_quality_evaluation_runs` with a running-to-terminal status and trusted call/workspace/customer-agent/revision attribution. `call_quality_reports` remains the compatible latest-per-call projection; customer agent evaluation history reads append-only runs and falls back to existing latest reports for calls without a run record. These records describe completed call QA, not pre-deployment simulation or provider evaluation.

Provider parity smoke suite (no Jest):

```bash
# Fast deterministic offline checks (default)
npm run parity:providers

# Optional live provider auth checks
LIVE_SMOKE=1 npm run parity:providers
```

## Worker Reliability Controls

- `CALL_JOB_TIMEOUT_MS` limits each call job execution window.
- `CALL_JOB_DLQ_ALERT_THRESHOLD` emits health alerts when open call-job DLQ entries exceed the threshold.
- `CALL_JOB_DLQ_MAX_REPLAYS` limits replay attempts for a single call-job DLQ entry.
- `WEBHOOK_TELEGRAM_TIMEOUT_MS` sets Telegram send/edit timeout for notification delivery.
- `EMAIL_REQUEST_TIMEOUT_MS` sets HTTP timeout for SendGrid/Mailgun provider calls.
- `EMAIL_DLQ_ALERT_THRESHOLD` emits health alerts when open email DLQ entries exceed the threshold.
- `EMAIL_DLQ_MAX_REPLAYS` limits replay attempts for a single email DLQ entry.
- Admin DLQ control endpoints:
  - `GET /admin/call-jobs/dlq`
  - `POST /admin/call-jobs/dlq/:id/replay`
  - `GET /admin/email/dlq`
  - `POST /admin/email/dlq/:id/replay`

## Voice Connector Pack Email Follow-Up

When connector packs are enabled, the voice agent can use `email_send_followup` to queue a SendGrid follow-up email after explicit write confirmation. The tool reuses the existing email queue and sender validation, forces `provider=sendgrid`, supports stored email scripts via `script_id`/`template_id`, and records connector audit events without logging full recipient addresses.

Required environment:

- `EMAIL_PROVIDER=sendgrid`
- `SENDGRID_API_KEY`
- `EMAIL_DEFAULT_FROM`
- `EMAIL_VERIFIED_DOMAINS` when sender-domain allowlisting is enforced

Operational email controls:

- `POST /email/provider-health` validates the active email provider credentials, sender identity, template availability, and domain allowlist without sending a production message.
- `POST /email/sendgrid/health-check` runs the same SendGrid-focused validation path.
- `POST /email/templates/select` previews the template the voice agent would choose for call intent, customer, booking, payment, and transcript context.
- SendGrid delivery events are accepted through the existing email provider event/webhook flow and persisted for delivery, bounce, block, drop, spam report, and unsubscribe tracking.

## Post-Call Automation and CRM Sync

Post-call automation rules can now be seeded with the default payment receipt, missed-booking follow-up, and escalation case summary workflows. Runs store the original payload so failed automations can be inspected and retried safely.

Manual API controls:

- `POST /post-call/automation/rules/defaults` installs the default rules. Use `{ "overwrite": true }` to refresh existing default rule definitions.
- `GET /post-call/automation/rules` lists configured rules.
- `POST /post-call/automation/rules` creates or updates a rule.
- `POST /post-call/automation/preview` shows matching rules without executing actions.
- `POST /post-call/automation/run` evaluates and executes matching rules.
- `GET /post-call/automation/runs` lists stored runs by `call_sid`, `rule_id`, `status`, `trigger_event`, or `retry_of_run_id`.
- `POST /post-call/automation/runs/:run_id/retry` retries a failed run with stable action idempotency.
- `POST /crm/contact-sync` syncs a contact plus post-call note.
- `POST /crm/contact-sync/health` checks whether the configured CRM provider can run in native mode.

CRM provider environment:

- `CRM_PROVIDER=stub|hubspot|airtable|gohighlevel|salesforce|managed`
- `CRM_REQUEST_TIMEOUT_MS=15000`
- `HUBSPOT_API_KEY`
- `AIRTABLE_API_KEY`, `AIRTABLE_BASE_ID`, `AIRTABLE_CONTACTS_TABLE`, `AIRTABLE_ACTIVITIES_TABLE`
- `GOHIGHLEVEL_API_KEY`, `GOHIGHLEVEL_LOCATION_ID`
- `SALESFORCE_ACCESS_TOKEN`, `SALESFORCE_INSTANCE_URL`

When native CRM credentials are missing, the sync endpoints keep using local interface persistence and return `pending_provider_adapter` instead of failing the whole post-call workflow.

## Telegram Mini App Replay Validation

Mini App session bootstrap now supports replay validation modes:

- `MINI_APP_REPLAY_VALIDATION=warn` (default): replay is detected and logged, but session issuance continues.
- `MINI_APP_REPLAY_VALIDATION=strict`: replay is rejected with HTTP `409` and code `miniapp_replay_detected`.
- `MINI_APP_REPLAY_VALIDATION=off`: replay detection is disabled.

Related controls:

- `MINI_APP_REPLAY_WINDOW_SECONDS` defines the dedupe window.
- `MINI_APP_INITDATA_MAX_AGE_SECONDS` controls Telegram init-data freshness validation during session bootstrap (recommended: `86400` for production operator consoles to avoid frequent relaunch expiry).
- `MINI_APP_INITDATA_EXPIRY_GRACE_SECONDS` allows bounded post-expiry session bootstrap grace (recommended: `604800` for operator consoles to reduce forced Telegram relaunch loops while replay checks remain enabled).

Recommended rollout:

1. Start with `warn` in production and monitor `miniapp_route` and `miniapp_alert` health events.
2. Switch to `strict` after validating there are no legitimate duplicate launch flows.
3. Keep `off` only for short-term troubleshooting.

## API HMAC Replay Validation

API request HMAC verification now supports replay-validation modes:

- `API_HMAC_REPLAY_VALIDATION=warn` (default): replay is detected and logged, request is still accepted.
- `API_HMAC_REPLAY_VALIDATION=strict`: replay is rejected during HMAC verification.
- `API_HMAC_REPLAY_VALIDATION=off`: replay detection is disabled.

Related controls:

- `API_HMAC_REPLAY_WINDOW_MS` sets the replay dedupe window.
- `API_HMAC_MAX_SKEW_MS` keeps timestamp tolerance bounded.

Recommended rollout:

1. Run `warn` first and monitor `api_auth` health events for replay noise.
2. Move to `strict` only after verifying callers sign each retry with a fresh timestamp.

## Post-Call QA Scoring (Feature-Flagged)

Post-call QA evaluation can now run at call-end with default-safe gates:

- `POST_CALL_QA_ENABLED=false`
- `POST_CALL_QA_SHADOW_MODE=true`
- `POST_CALL_QA_ROLLOUT_PERCENT=0`
- `POST_CALL_QA_ALLOWLIST=`
- `POST_CALL_QA_KILL_SWITCH=false`
- `POST_CALL_QA_PROFILE_THRESHOLDS=` (optional: `collections:78,support:72,sales:74,verification:80`)
- `POST_CALL_QA_RUBRIC_WEIGHTS=` (optional JSON object for rubric weighting)

Manual API controls:

- `GET /api/qa/summary`
- `GET /api/calls/:callSid/qa`
- `POST /api/calls/:callSid/qa/evaluate?force=1`

The existing authorized call-details response (`GET /api/calls/:callSid`) also includes bounded Speko recording and post-call analysis lifecycle status separately from the provider report. It never returns persisted recording URLs or arbitrary analysis payloads; Telegram's existing Call Details view presents pending, failed, and completed states distinctly. When a QA report exists, the response includes only score/status, profile/version, evaluator finding and recommendation codes, and allowlisted aggregate metrics; it does not include transcript evidence or arbitrary report fields.

## Adaptive Persona and Mood Profiles

The API ships with adaptive persona handling that inspects call metadata (business domain, purpose, channel, urgency, and mood signals) and produces the appropriate system prompt and greeting. Personality and profile logic currently live in:

- `api/agents/PersonaManager.js`
- `api/gateway/EnhancedGptService.js`

Voice calls and SMS conversations automatically fall back to the default adaptive prompt when no persona is supplied, so free-form prompts continue to work as before.

## Setting up for Development

### Prerequisites
Sign up for the following services and get an API key for each:
- [Deepgram](https://console.deepgram.com/signup)
- [OpenAI](https://platform.openai.com/signup)

If you're hosting the app locally, we also recommend using a tunneling service like [ngrok](https://ngrok.com) so that Twilio can forward audio to your app.

### 1. Start Ngrok
Start an [ngrok](https://ngrok.com) tunnel for port `3000`:

```bash
ngrok http 3000
```
Ngrok will give you a unique URL, like `abc123.ngrok.io`. Copy the URL without http:// or https://. You'll need this URL in the next step.

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and configure the minimal variables first.
If you need runtime tuning, copy specific overrides from `.env.advanced.example`.

```bash
# Your ngrok or server URL
# E.g. 123.ngrok.io or myserver.fly.dev (exlude https://)
SERVER="yourserverdomain.com"
# Optional overrides (accept a bare hostname or a matching secure origin)
PUBLIC_HTTP_BASE_URL="api.yourdomain.com"
PUBLIC_WS_BASE_URL="media.yourdomain.com"

# Service API Keys
OPENROUTER_API_KEY="YOUR-OPENROUTER-API-KEY"
DEEPGRAM_API_KEY="YOUR-DEEPGRAM-API-KEY"
API_SECRET="change-me"

# Configure your Twilio credentials if you want
# to make test calls using '$ npm test'.
TWILIO_ACCOUNT_SID="YOUR-ACCOUNT-SID"
TWILIO_AUTH_TOKEN="YOUR-AUTH-TOKEN"
FROM_NUMBER='+12223334444'
```

Generated provider HTTP callbacks use `PUBLIC_HTTP_BASE_URL` (HTTPS), while media streams use `PUBLIC_WS_BASE_URL` (WSS). Either may be a bare hostname; Voicednut infers the secure scheme. If unset, both transports fall back to `SERVER` for backward compatibility. These settings accept an origin only (host and optional port), not a URL path.

### 3. Install Dependencies with NPM
Install the necessary packages:

```bash
npm install
```

### 4. Start Your Server in Development Mode
Run the following command:
```bash
npm run dev
```
This will start your app using `nodemon` so that any changes to your code automatically refreshes and restarts the server.

### 5. Configure an Incoming Phone Number

Connect a phone number using the [Twilio Console](https://console.twilio.com/us1/develop/phone-numbers/manage/incoming).

You can also use the Twilio CLI:

```bash
twilio phone-numbers:update +1[your-twilio-number] --voice-url=https://your-server.ngrok.io/incoming
```
This configuration tells Twilio to send incoming call audio to your app when someone calls your number. The app responds to the incoming call webhook with a [Stream](https://www.twilio.com/docs/voice/twiml/stream) TwiML verb that will connect an audio media stream to your websocket server.

## Application Workflow
CallGPT coordinates the data flow between multiple different services including Deepgram, OpenAI, and Twilio Media Streams:
![Call GPT Flow](https://github.com/twilio-labs/call-gpt/assets/1418949/0b7fcc0b-d5e5-4527-bc4c-2ffb8931139c)


## Modifying the ChatGPT Context & Prompt
Within `gpt-service.js` you'll find the settings for the GPT's initial context and prompt. For example:

```javascript
this.userContext = [
  { "role": "system", "content": "You are an outbound sales representative selling Apple Airpods. You have a youthful and cheery personality. Keep your responses as brief as possible but make every attempt to keep the caller on the phone without being rude. Don't ask more than 1 question at a time. Don't make assumptions about what values to plug into functions. Ask for clarification if a user request is ambiguous. Speak out all prices to include the currency. Please help them decide between the airpods, airpods pro and airpods max by asking questions like 'Do you prefer headphones that go in your ear or over the ear?'. If they are trying to choose between the airpods and airpods pro try asking them if they need noise canceling. Once you know which model they would like ask them how many they would like to purchase and try to get them to place an order. Add a '•' symbol every 5 to 10 words at natural pauses where your response can be split for text to speech." },
  { "role": "assistant", "content": "Hello! I understand you're looking for a pair of AirPods, is that correct?" },
],
```
### About the `system` Attribute
The `system` attribute is background information for the GPT. As you build your use-case, play around with modifying the context. A good starting point would be to imagine training a new employee on their first day and giving them the basics of how to help a customer.

There are some context prompts that will likely be helpful to include by default. For example:

- You have a [cheerful, wise, empathetic, etc.] personality.
- Keep your responses as brief as possible but make every attempt to keep the caller on the phone without being rude.
- Don't ask more than 1 question at a time.
- Don't make assumptions about what values to plug into functions.
- Ask for clarification if a user request is ambiguous.
- Add a '•' symbol every 5 to 10 words at natural pauses where your response can be split for text to speech.

These context items help shape a GPT so that it will act more naturally in a phone conversation.

The `•` symbol context in particular is helpful for the app to be able to break sentences into natural chunks. This speeds up text-to-speech processing so that users hear audio faster.

### About the `content` Attribute
This attribute is your default conversations starter for the GPT. However, you could consider making it more complex and customized based on personalized user data.

In this case, our bot will start off by saying, "Hello! I understand you're looking for a pair of AirPods, is that correct?"

## Using Function Calls with GPT
You can use function calls to interact with external APIs and data sources. For example, your GPT could check live inventory, check an item's price, or place an order.

### How Function Calling Works
Function calling is handled within the `gpt-service.js` file in the following sequence:

1. `gpt-service` loads `function-manifest.js` and requires (imports) all functions defined there from the `functions` directory. Our app will call these functions later when GPT gives us a function name and parameters.
```javascript
tools.forEach((tool) => {
  const functionName = tool.function.name;
  availableFunctions[functionName] = require(`../functions/${functionName}`);
});
```

2. When we call GPT for completions, we also pass in the same `function-manifest` JSON as the tools parameter. This allows the GPT to "know" what functions are available:

```javascript
const stream = await this.openai.chat.completions.create({
  model: 'gpt-4',
  messages: this.userContext,
  tools, // <-- function-manifest definition
  stream: true,
});
```
3. When the GPT responds, it will send us a stream of chunks for the text completion. The GPT will tell us whether each text chunk is something to say to the user, or if it's a tool call that our app needs to execute.  This is indicated by the `deltas.tool_calls` key:
```javascript
if (deltas.tool_calls) {
  // handle function calling
}
```
4. Once we have gathered all of the stream chunks about the tool call, our application can run the actual function code that we imported during the first step. The function name and parameters are provided by GPT:
```javascript
const functionToCall = availableFunctions[functionName];
const functionResponse = functionToCall(functionArgs);
```
5. As the final step, we add the function response data into the conversation context like this:

```javascript
this.userContext.push({
  role: 'function',
  name: functionName,
  content: functionResponse,
});
```
We then ask the GPT to generate another completion including what it knows from the function call. This allows the GPT to respond to the user with details gathered from the external data source.

### Adding Custom Function Calls
You can have your GPT call external data sources by adding functions to the `/functions` directory. Follow these steps:

1. Create a function (e.g. `checkInventory.js` in `/functions`)
1. Within `checkInventory.js`, write a function called `checkInventory`.
1. Add information about your function to the `function-manifest.js` file. This information provides context to GPT about what arguments the function takes.

**Important:** Your function's name must be the same as the file name that contains the function (excluding the .js extension). For example, our function is called `checkInventory` so we have named the the file `checkInventory.js`, and set the `name` attribute in `function-manifest.js` to be `checkInventory`.

Example function manifest entry:

```javascript
{
  type: "function",
  function: {
    name: "checkInventory",
    say: "Let me check our inventory right now.",
    description: "Check the inventory of airpods, airpods pro or airpods max.",
    parameters: {
      type: "object",
      properties: {
        model: {
          type: "string",
          "enum": ["airpods", "airpods pro", "airpods max"],
          description: "The model of airpods, either the airpods, airpods pro or airpods max",
        },
      },
      required: ["model"],
    },
    returns: {
      type: "object",
      properties: {
        stock: {
          type: "integer",
          description: "An integer containing how many of the model are in currently in stock."
        }
      }
    }
  },
}
```
#### Using `say` in the Function Manifest
The `say` key in the function manifest allows you to define a sentence for the app to speak to the user before calling a function. For example, if a function will take a long time to call you might say "Give me a few moments to look that up for you..."

### Receiving Function Arguments
When ChatGPT calls a function, it will provide an object with multiple attributes as a single argument. The parameters included in the object are based on the definition in your `function-manifest.js` file.

In the `checkInventory` example above, `model` is a required argument, so the data passed to the function will be a single object like this:

```javascript
{
  model: "airpods pro"
}
```
For our `placeOrder` function, the arguments passed will look like this:

```javascript
{
  model: "airpods pro",
  quantity: 10
}
```
### Returning Arguments to GPT
Your function should always return a value: GPT will get confused when the function returns nothing, and may continue trying to call the function expecting an answer. If your function doesn't have any data to return to the GPT, you should still return a response with an instruction like "Tell the user that their request was processed successfully." This prevents the GPT from calling the function repeatedly and wasting tokens. 

Any data that you return to the GPT should match the expected format listed in the `returns` key of `function-manifest.js`.

## Utility Scripts for Placing Calls
The `scripts` directory contains two files that allow you to place test calls:
- `npm run inbound` will place an automated call from a Twilio number to your app and speak a script. You can adjust this to your use-case, e.g. as an automated test.
- `npm run outbound` will place an outbound call that connects to your app. This can be useful if you want the app to call your phone so that you can manually test it.

## Using Eleven Labs for Text to Speech
Replace the Deepgram API call and array transformation in tts-service.js with the following call to Eleven Labs. Note that sometimes Eleven Labs will hit a rate limit (especially on the free trial) and return 400 errors with no audio (or a clicking sound).

```
try {
  const response = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM/stream?output_format=ulaw_8000&optimize_streaming_latency=3`,
    {
      method: 'POST',
      headers: {
        'xi-api-key': process.env.XI_API_KEY,
        'Content-Type': 'application/json',
        accept: 'audio/wav',
      },
      body: JSON.stringify({
        model_id: process.env.XI_MODEL_ID,
        text: partialResponse,
      }),
    }
  );
  
  if (response.status === 200) {
    const audioArrayBuffer = await response.arrayBuffer();
    this.emit('speech', partialResponseIndex, Buffer.from(audioArrayBuffer).toString('base64'), partialResponse, interactionCount);
  } else {
    console.log('Eleven Labs Error:');
    console.log(response);
  }
} catch (err) {
  console.error('Error occurred in XI LabsTextToSpeech service');
  console.error(err);
}
```


## Customer accounts and tenant-scoped workspace API

Customer authentication is separate from the Telegram Mini App and admin-token flows. Customer passwords are stored as salted Node.js `scrypt` hashes. Customer sessions reuse the repository's signed-session implementation with a dedicated `CUSTOMER_SESSION_SECRET`; each authenticated request reloads the active account, organization, and membership from SQLite. Session logout revokes the session ID in the database.

Customer routes use `Authorization: Bearer <customer-session>` and live under `/api/customer`:

| Method and path | Access | Purpose |
|---|---|---|
| `POST /api/customer/register` | Public, rate limited; disabled unless configured | Create an account and its owner workspace atomically |
| `POST /api/customer/login` | Public, rate limited | Authenticate and select an active workspace |
| `POST /api/customer/email/verification/resend` | Public, rate limited | Queue a generic response; sends only for an active unverified account |
| `POST /api/customer/email/verify` | Public, rate limited | Consume a one-time verification token and establish the first session |
| `POST /api/customer/password/forgot` | Public, rate limited | Queue a generic password-reset response for a verified active account |
| `POST /api/customer/password/reset` | Public, rate limited | Consume a one-time reset token and revoke existing sessions |
| `POST /api/customer/logout` | Customer session | Revoke the current session |
| `GET`, `PATCH /api/customer/me` | Customer session | Read or update the account display name |
| `GET`, `PATCH /api/customer/organization` | Member read; owner update | Read or rename the current workspace |
| `GET /api/customer/organization/members` | Customer session | List current workspace members |
| `POST /api/customer/organization/members` | Owner | Add an already registered account as a member |
| `POST /api/customer/workspace/switch` | Customer session | Issue a session for another workspace the user belongs to |
| `GET`, `POST /api/customer/agents` | Customer session | List or create tenant-owned agent configurations |
| `POST /api/customer/agents/:agentId/clone` | Customer session | Create an unpublished workspace-owned draft from an active agent's saved configuration |
| `GET`, `PATCH`, `DELETE /api/customer/agents/:agentId` | Customer session | Read, update, or soft-archive an agent within the current workspace |
| `GET /api/customer/agents/:agentId/versions` | Customer session | Read immutable configuration snapshots for a workspace-owned agent |
| `GET`, `POST /api/customer/knowledge-bases` | Customer session; owner create | List active workspace knowledge bases or create a text-only base |
| `GET`, `POST /api/customer/knowledge-bases/:knowledgeBaseId/documents` | Customer session; owner write | List latest document metadata or append an immutable indexed text revision |
| `GET`, `PUT /api/customer/agents/:agentId/knowledge-bases` | Customer session; owner assignment | Read or append a new agent revision with explicit knowledge-base assignments |
| `POST /api/customer/agents/:agentId/knowledge-search` | Customer session | Search only bases assigned to the current or requested immutable agent revision |
| `POST /api/customer/agents/:agentId/versions/compare` | Customer session | Compare supported customer fields between two immutable revisions |
| `POST /api/customer/agents/:agentId/preview` | Customer session | Resolve declared runtime values against the latest or selected immutable prompt/greeting without executing code or reading secrets |
| `GET /api/customer/agents/:agentId/evaluations` | Customer session | List paginated stored post-call QA results for calls pinned to the agent's revisions |
| `GET /api/customer/agents/:agentId/evaluations/summary` | Customer session | Summarize QA run status and scores by exact immutable agent revision |
| `POST /api/customer/agents/:agentId/validate` | Customer session | Validate the latest or specified immutable revision's supported saved fields |
| `POST /api/customer/agents/:agentId/publish` | Owner | Validate and mark the latest immutable snapshot as the workspace-published version |
| `POST /api/customer/agents/:agentId/rollback` | Owner | Restore a prior snapshot as a new immutable revision |
| `POST /api/customer/agents/:agentId/test-call` | Owner; staging gate only | Start or reconcile an allowlisted staging Speko test call |
| `GET /api/customer/calls` | Customer session | List calls explicitly assigned to the current workspace |
| `GET /api/customer/calls/:callSid` | Customer session | Read one workspace-owned call and its bounded post-call QA result, linked to the exact customer-agent revision |
| `GET /api/customer/calls/:callSid/transcript` | Customer session | Read transcript turns through the owned call row |
| `GET /api/customer/calls/:callSid/recording` | Customer session | Read allowlisted recording metadata; never returns a media URL |
| `GET /api/customer/usage` | Customer session | Read workspace aggregate and agent-revision counts/duration from owned calls and unlinked reservations |

Use `cd api && npx mocha __tests__/customerAccountRoutes.test.js` for the focused API tests. The test fixture uses an in-memory SQLite database and does not contact a voice provider.

Customer agent configuration accepts `name` (2–80 characters), optional `description` (up to 500), `system_prompt` (1–12,000), `first_message` (1–1,000), and up to 50 typed `template_variables`; the combined persisted fields are limited to 16 KiB UTF-8. Variables support string, finite number, boolean, ISO date, and string enum values, literal defaults/examples, and bounded min/max validation. Prompt/greeting references use `{{variable_name}}`; unknown/malformed references fail revision validation and publication. `POST /api/customer/agents/:agentId/preview` accepts optional `{ "version": 1, "values": { ... } }`; it resolves only literal typed values, defaults, and examples, never evaluates expressions, and masks symbolic secret references instead of fetching them. Preview inputs are not persisted. The gated owner staging test-call endpoint also accepts optional `variables` and resolves only declared typed literal values/defaults against the latest snapshot; examples are not substituted at runtime and unresolved secret references fail closed. Resolved prompt text follows the existing call persistence behavior, so deployments should treat it as call data. General customer calling remains unavailable, as do customer tools and customer-supplied provider settings.

Customer agent create/edit appends an immutable numbered snapshot. Version history is organization-scoped. Owners can publish the latest snapshot with an empty JSON body; this records an immutable publication event and marks the workspace's current published version. A later edit or rollback creates a newer unpublished snapshot. Owner rollback takes `{ "version": 1 }`, restores that snapshot into the current configuration, and appends a new revision instead of changing history. Existing agents are migrated as one baseline snapshot; existing calls remain unversioned. New staging call records and usage reservations store the exact customer-agent version ID used to form the call request. Customer publish is metadata/version selection only: it does not deploy provider configuration, affect an active runtime, or enable general customer calls. Version-aware evaluation and deployment remain unavailable.

Knowledge bases are organization-owned and currently accept only owner-written text (title plus up to 64 KiB UTF-8 content); there is no file upload, URL fetching, or embedding provider. SQLite FTS5 indexing is tenant-filtered. Assignments are immutable links on agent revisions: changing the set appends a new revision, ordinary edits carry links forward, and clone/rollback preserve the selected source revision's links. Customer API search defaults to the latest revision and can target a positive `version_number`; the SPEKO callback uses the exact persisted immutable version ID. Both return bounded excerpts marked as untrusted document content and only search active bases assigned to that exact revision. Runtime use is limited to the default-off staging `kb_search` path described below.

Registration creates the user, organization, owner membership, and hashed verification token in one SQLite transaction. It returns `202` without a session; email verification is required before login. Verification and reset tokens are one-time, expire after 30 minutes, and are stored as hashes. Verification and password reset increment a session version to invalidate previously issued sessions. Existing customer rows migrated without `email_verified_at` must verify before their next login; the migration leaves them unverified rather than asserting ownership of a legacy email address.

Customer registration is closed by default. For a deliberately enabled environment, set `CUSTOMER_SESSION_SECRET` to a unique random value of at least 32 characters (for example, generate it with `openssl rand -hex 32`), set `CUSTOMER_PUBLIC_URL` to the HTTPS customer Mini App origin/base path, configure the existing EmailService provider and verified `EMAIL_DEFAULT_FROM`, then set `CUSTOMER_REGISTRATION_ENABLED=true`. Optional controls are `CUSTOMER_SESSION_TTL_SECONDS` (default `3600`), `CUSTOMER_AUTH_RATE_LIMIT_WINDOW_MS` (default `900000`), and `CUSTOMER_AUTH_RATE_LIMIT_MAX` (default `10`). These endpoints use the durable SQLite-backed authentication IP limiter; it is shared only among API workers using the same SQLite file. Never reuse API HMAC, Telegram Mini App, or admin credentials as the customer-session secret. Route tests mock the existing email queue; external delivery has not been verified.

These routes do not grant access to `/admin/*`, Telegram `/miniapp/*`, operator call scripts, or provider configuration. General customer outbound calls and customer-managed provider integrations are not exposed. The narrow test-call route is disabled by default and only enables in `NODE_ENV=staging` with `CUSTOMER_STAGING_CALLS_ENABLED=true`, exact `CUSTOMER_STAGING_CALL_ALLOWED_NUMBERS`, `CUSTOMER_STAGING_CALL_DAILY_LIMIT` from 1–20, `CALL_PROVIDER=speko`, Speko API/agent/webhook credentials, a finite positive global monthly spend limit, and `SPEKO_MAX_DURATION_SECONDS` <=300. Its body accepts only `{ "number": "<allowlisted E.164>" }` and it requires `Idempotency-Key`; prompts and workspace ownership come from the authenticated workspace/database. Customer tools remain disabled unless `CUSTOMER_STAGING_KNOWLEDGE_TOOLS_ENABLED=true` is also effective under the staging call gate. When enabled, provider preflight requires exactly the read-only `kb_search` Voicednut webhook; callback execution checks the persisted organization/agent/version and searches only its active assigned knowledge bases. The monthly spend check is provider-global and best-effort, not per-organization cost attribution or hard plan enforcement. Existing calls remain unassigned during migration and are invisible to customers until a trusted workflow explicitly stores their `organization_id`; do not copy `user_chat_id` or other legacy identifiers into tenant ownership automatically. See [`docs/customer-accounts.md`](../docs/customer-accounts.md) for rollout and limitations.

## Testing with Jest
Repeatedly calling the app can be a time consuming way to test your tool function calls. This project contains example unit tests that can help you test your functions without relying on the GPT to call them.

Simple example tests are available in the `/test` directory. To run them, simply run `npm run test`.

## Deploy via Fly.io
Fly.io is a hosting service similar to Heroku that simplifies the deployment process. Given Twilio Media Streams are sent and received from us-east-1, it's recommended to choose Fly's Ashburn, VA (IAD) region.

> Deploying to Fly.io is not required to try the app, but can be helpful if your home internet speed is variable.

Modify the app name `fly.toml` to be a unique value (this must be globally unique).

Deploy the app using the Fly.io CLI:
```bash
fly launch

fly deploy
```

Import your secrets from your .env file to your deployed app:
```bash
fly secrets import < .env
```
