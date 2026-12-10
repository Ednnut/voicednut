# API and Bot Call-Path Regression Verification

**Date:** 2026-12-03
**Result:** **LOCAL REGRESSION PASS; STAGING DRILL NOT READY.**
**Scope:** read-only source inspection, package-defined automated tests, and zero-network configuration preflight. No application code, configuration, database schema, or dependencies were changed. No call, message, email, payment, provider mutation, staging operation, or production operation was performed.

## 1. Worktree preservation

The initial `git status --short` was captured before inspection. It showed existing modifications in API, database, tests, documentation, and Mini App files, plus untracked auth-preflight files, [`master.md`](./master.md), and [`master-alignment-audit.md`](./master-alignment-audit.md). Those changes were preserved: nothing was reset, cleaned, staged, or committed. This task adds this report, updates the roadmap, and adds a narrow ignore exception so the report is visible in Git status.

## 2. Outbound call lifecycle

The selected staging scenario remains the documented operator-controlled Speko outbound path. The API and bot are separate processes; customer staging calls use a distinct tenant-scoped route and do not make the operator `/outbound-call` endpoint a customer API.

```mermaid
flowchart LR
    A[Telegram /call] --> B[registerCallCommand access check]
    B --> C[callFlow collects configuration and confirmation]
    C --> D{Pending attempt for Telegram user?}
    D -- yes --> E[Block new call; lookup or admin reconciliation]
    D -- no --> F[Build payload with stable idempotency key]
    F --> G[Persist pending attempt in bot SQLite]
    G --> H[POST /outbound-call; bot HMAC request signing]
    H --> I[API HMAC middleware and outbound authorization]
    I --> J[Validate request; placeOutboundCall]
    J --> K[Reserve request-hash idempotency and attempt lease]
    K --> L[SpekoVoiceAdapter: Bearer credential + provider idempotency]
    L --> M[Speko phone session and hosted agent]
    M --> N[Signed lifecycle webhook with original raw body]
    N --> O[Durable inbox; event dedupe and sequence checks]
    O --> P[Status/report/analysis/recording handlers]
    P --> Q[Call state, history, transcripts, summary metadata]
    L --> R[Persist call row and initial state]
    R -. early webhook is retried until correlated row exists .-> O
```

### Files and functions inspected

| Lifecycle stage | Implementation evidence |
|---|---|
| Telegram entry and operator authorization | [`registerCallCommand`](../bot/commands/call.js:1574) checks the access profile and enters the `call-conversation`; [`callFlow`](../bot/commands/call.js:778) rechecks authorization and drives setup, confirmation, and submission. |
| Duplicate/uncertain-attempt guard | [`submitCallAfterAttemptGuard`](../bot/utils/callAttemptGuard.js:14) persists before submit and refuses submission if persistence fails. [`callFlow`](../bot/commands/call.js:779) blocks a user with a pending attempt; an admin must query the same idempotency key or record a reasoned reconciliation. [`savePendingCallAttempt`](../bot/db/db.js:202) stores one pending attempt per Telegram ID. |
| Bot request signing and retries | [`apiAuth.js`](../bot/utils/apiAuth.js) supplies the HMAC request interceptor; [`httpClient`](../bot/utils/httpClient.js) disables automatic retries for POST by default. The call submission supplies a support request ID, abort signal, and `retry: { retries: 0 }`. |
| API authorization and route | The [global HMAC middleware](../api/app.js:9492) and [`verifyHmacSignature`](../api/app.js:6897) validate timestamped requests and replay policy. [`requireOutboundAuthorization`](../api/app.js:13275) relies on global HMAC when configured, otherwise requires the admin token. [`registerCallRoutes`](../api/services/callRoutes.js:2201) mounts `POST /outbound-call` with that middleware and [`createOutboundCallHandler`](../api/services/callRoutes.js:3). The handler requires E.164 plus prompt/greeting or a script and bounds prompt lengths before dispatch. |
| Provider selection and durable request idempotency | [`placeOutboundCall`](../api/app.js:27245) validates trusted customer ownership when supplied, provider choice/readiness, and Speko requirements. [`reserveOutboundCallIdempotency`](../api/app.js:27077) binds the idempotency key to a canonical request hash/provider; conflicts and in-progress requests are rejected, completed attempts are replayed, and pending Speko attempts reconcile. Database reservation/leases are in [`db.js`](../api/db/db.js:4640). |
| Speko submission | [`SpekoVoiceAdapter`](../api/adapters/spekoVoiceAdapter.js:167) validates configuration and dial fields, uses the server-side provider credential and stable idempotency key, and attempts metadata reconciliation before another dial after uncertain outcomes. `SPEKO_EXCLUSIVE_MODE` is required by the staging checklist to prevent carrier fallback. |
| Recovery and scheduling | [`reconcileSpekoCall`](../api/app.js:33031), the durable webhook inbox worker (`processSpekoWebhookInbox` in [`app.js`](../api/app.js:14549)), adapter recovery, and the scheduled reconciler recover uncertain provider results and delayed events. The user-facing failure path retains uncertain attempts and tells operators not to dial again with a new key. |
| Webhook authentication and duplicate processing | [`verifySpekoWebhook`](../api/adapters/spekoWebhookSecurity.js:25) signs the webhook ID, timestamp, and exact raw body, enforces timestamp tolerance, and uses timing-safe comparison. [`createSpekoWebhookHandler`](../api/services/webhookRoutes.js:2975) verifies before parsing, writes events to the durable inbox, and uses event IDs plus call sequence claims to deduplicate/stale-filter. [`enqueueSpekoWebhookInbox`](../api/db/db.js:4151) inserts idempotently. |
| History and transcript persistence | `placeOutboundCall` creates the call and `call_created` state with provider/session metadata. [`updateCallStatus`](../api/db/db.js:1685) applies ranked status transitions; [`updateCallState`](../api/db/db.js:1786) appends state history. [`handleSpekoCallReport`](../api/app.js:32831) maps provider transcript entries to user/AI speakers, avoids duplicate entries, stores final status, summary/outcome/duration and recording availability (not a raw recording URL), then triggers post-call work. [`addTranscript`](../api/db/db.js:2786) keeps both transcript table names compatible. |
| Customer tenant boundary | [`customerAccountRoutes.js`](../api/services/customerAccountRoutes.js:1207) exposes only an owner-authorized, staging-gated test-call route with an allowlisted destination, per-workspace attempt quota, and idempotency. Tenant-scoped call/transcript/recording reads are tested in [`customerAccountRoutes.test.js`](../api/__tests__/customerAccountRoutes.test.js:690). General customer calling is not available. |

The Speko call’s phone media, speech recognition, hosted LLM response, and speech synthesis run in the Speko agent. This local path has no Voicednut PCM/WebSocket relay. Actual two-way audio requires a human staging call and cannot be established by these tests.

## 3. Tests and exact results

No root `package.json` is present. The tests below use each package’s existing `test` script.

| Command and working directory | Result | Relevant evidence |
|---|---|---|
| `npm test` from `api/` (`mocha "__tests__/**/*.test.js"`) | **PASS — 388 passing (12s), exit 0.** | Includes [`callRoutes.test.js`](../api/__tests__/callRoutes.test.js), [`customerAccountRoutes.test.js`](../api/__tests__/customerAccountRoutes.test.js), [`spekoOutboundRecovery.test.js`](../api/__tests__/spekoOutboundRecovery.test.js), [`spekoPersistence.test.js`](../api/__tests__/spekoPersistence.test.js), [`spekoVoiceAdapter.test.js`](../api/__tests__/spekoVoiceAdapter.test.js), and [`spekoBotApiContract.test.js`](../api/__tests__/spekoBotApiContract.test.js), along with the rest of the API suite. Coverage includes route payload validation, repeated-key conflicts/replay/concurrency, uncertain outcome reconciliation, customer call and transcript isolation, provider signature rejection, event dedupe/sequence ordering, and persistence. |
| `npm test` from `bot/` (`node tests/operationalStatus.test.js`) | **PASS — 36 checks printed successful, exit 0.** | Includes outbound payload/provider fields, no automatic POST retry, uncertain-outcome guidance, guard persistence-before-submit, guard failure prevents submission, and exact stale-agent recovery limits. |
| `npm run preflight:speko-staging` from `api/` | **BLOCKED as expected — exit 1; `network_requests: 0`; no live actions/provider mutations/PSTN calls.** | `read_only_config_prerequisites_met: false`. Missing: staging workspace label, Speko key and agent ID, admin/API credential, Voicednut staging API origin, public HTTPS/WSS origins, and Speko webhook secret. Destination check skipped. |

The test process logged that `API_SECRET` (or legacy HMAC secret) is absent and API HMAC is disabled in this local development environment. That is configuration evidence, not an endpoint bypass result: with HMAC absent, `/outbound-call` falls back to requiring the admin token. The preflight also found that admin/API credential missing. No live endpoint was contacted to test either credential path.

### Failed or missing test coverage

- No dedicated test drives the registered Telegram [`/call` command](../bot/commands/call.js:1575) through access check, interactive conversation, confirmation/cancellation, HTTP submission, and uncertain recovery. The bot package test is a standalone helper/status script, not a bot-command integration suite.
- No API test was found that mounts the real app and asserts unauthenticated or invalid-HMAC `/outbound-call` requests are rejected by the global middleware plus route authorization. `callRoutes.test.js` exercises handler behavior directly; it does not establish the mounted auth chain. The implementation has the guards described above, but runtime credential enforcement is not proven by this suite.
- Real provider authentication/reachability, provider webhook-console delivery, PSTN duplicate behavior, and the full audio/report exchange were not—and under this task’s restrictions could not be—tested live.

These are coverage gaps, not failures in the suites that ran. No application defect requiring a code change was established; no application code was modified.

## 4. Security findings

- **Authorization:** Telegram `/call` checks operator access. The operator API endpoint is HMAC-protected when the shared API secret is configured and otherwise requires the admin token. The local test environment lacked both; staging cannot use this configuration. Keep both processes’ credentials aligned and verify the non-production deployment’s actual settings before the drill.
- **Tenant isolation:** customer call reads (call, transcript, recording metadata, usage) and staging call owner/agent checks have negative cross-workspace coverage. `/outbound-call` remains an operator endpoint, not a customer API. Do not expose it directly to customer clients.
- **Duplicate creation:** the bot persists a pending attempt before POST and blocks uncertain attempts; API fingerprinted idempotency rejects changed payload/provider reuse; Speko uses a stable provider key and a DB attempt lease. Retries after uncertainty must reuse the same key and reconcile first.
- **Webhook integrity/replay:** invalid/missing/stale signatures are rejected before event processing. Raw-body capture, durable event IDs, idempotent insert, event dedupe, and sequence claims are covered by the API suite. A provider-side delivery was not observed.
- **Credentials/errors:** missing Speko/API/admin/webhook credentials fail the offline preflight. Provider calls are server-side, timeout/ambiguous outcomes remain uncertain rather than triggering a new call, and error responses are bounded/sanitized in the tested paths. Current runtime config is absent, so this does not prove deployed secret storage.
- **State consistency:** tests cover uncertain provider acceptance, idempotency persistence recovery, callback ordering, duplicate reports, and status monotonicity. They do not simulate all deployment/database outages or prove a live call record/report after provider delivery.

No confirmed cross-workspace authorization bypass or duplicate-call defect was observed in the inspected implementation/tests. The primary security blocker is configuration and lack of HTTP auth-chain integration coverage, not a reason to weaken existing controls.

## 5. Remaining staging prerequisites and recommendation

The offline preflight currently blocks staging readiness. Before a staging attempt, the operator must provide/configure and verify, in a non-production environment only:

1. Dedicated non-production Speko workspace, `SPEKO_API_KEY`, reviewed existing `SPEKO_AGENT_ID`/version, and owned staging caller number if required.
2. `SPEKO_WORKSPACE_ENV=staging`, `CALL_PROVIDER=speko`, Speko enabled/exclusive mode and release gate, with the agent’s side-effect tools disabled.
3. Matched server-side `API_SECRET`/bot HMAC configuration and the admin token required for guarded preflight routes.
4. `SPEKO_WEBHOOK_SECRET` configured identically at provider and staging API; reachable HTTPS callback and WSS origin plus `SPEKO_STAGING_API_BASE_URL`.
5. Staging API/database isolation, operator monitoring, a tester-controlled allowlisted destination, conservative max duration and cost cap.
6. Explicit operator approval for one PSTN call naming the environment, destination, approximate duration, and cost cap.

**Recommendation: do not attempt the staging voice acceptance drill yet.** Local API and bot regression checks pass, but the zero-network preflight confirms essential credentials/origins are absent and no operator approval is available. Once those gates are satisfied, repeat the offline and approved read-only preflight first, then follow the single-call procedure in [`staging-voice-acceptance.md`](./staging-voice-acceptance.md). This report does not claim live voice success.
