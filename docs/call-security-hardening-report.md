# Outbound call security and integration test hardening

**Snapshot: 2026-12-03 — local regression PASS; staging acceptance NOT READY / NOT VERIFIED.** This work added automated coverage and one minimal bot fix. All provider behavior was mocked. No live call, provider request, staging configuration change, or production operation was performed.

## Call-path and middleware order

### Telegram `/call`

```mermaid
sequenceDiagram
    actor User as Telegram user
    participant Bot as bot/commands/call.js
    participant Guard as bot/db/db.js + callAttemptGuard
    participant Client as bot/utils/httpClient.js
    participant API as Express app /outbound-call
    participant Provider as configured call provider

    User->>Bot: /call
    Bot->>Bot: registerCallCommand checks access
    Bot->>Bot: enter call-conversation / callFlow
    Bot->>Guard: check existing uncertain attempt
    Bot->>API: read provider/config; collect and validate input
    Bot->>User: show summary and request explicit confirmation
    User->>Bot: confirm
    Bot->>API: re-check active provider
    Bot->>Guard: persist idempotency key before submit
    Bot->>Client: POST /outbound-call (no retry)
    Client->>API: Admin token and configured-origin HMAC
    API->>API: global HMAC middleware, rate limits, route authorization
    API->>API: validate destination and request
    API->>Provider: placeOutboundCall (only after authorization/validation)
    Provider-->>API: call result / provider error
    API-->>Bot: accepted result or structured failure
    Bot->>Guard: clear definite/confirmed attempt; retain uncertain outcome
```

The command handler is [registerCallCommand](../bot/commands/call.js), which checks `getAccessProfile` before entering `call-conversation`. [callFlow](../bot/commands/call.js) checks access again, blocks an unresolved attempt for non-admins, fetches/revalidates the active provider, validates E.164 input, requires an explicit confirmation, and posts only after that confirmation. [submitCallAfterAttemptGuard](../bot/utils/callAttemptGuard.js) durably saves the idempotency key before invoking the HTTP submit callback; the `/outbound-call` POST explicitly sets retries to zero. Confirmed or definite failures clear the guard. An ambiguous network/provider result remains blocked, and an administrator can query `/api/call-attempts/:idempotencyKey` before resolving it.

The bot's Axios HMAC interceptor is attached to API origins in [bot.js](../bot/bot.js) using [attachHmacAuth](../bot/utils/apiAuth.js); [httpClient](../bot/utils/httpClient.js) adds the admin token only for configured API origins. The API's installed app order is:

1. JSON/urlencoded body parsing (including raw-body capture), request ID, and route telemetry.
2. Global HMAC verification for non-bypassed paths. `/outbound-call` is not an HMAC-bypassed path.
3. API rate-limit middleware.
4. The mounted route registered by [registerCallRoutes](../api/routes/calls.js): `requireOutboundAuthorization`, then `createOutboundCallHandler`.
5. Request validation, then `placeOutboundCall`; provider execution is downstream of every preceding guard.

[verifyHmacSignature](../api/app.js) accepts the configured timestamp/signature HMAC. [requireOutboundAuthorization](../api/app.js) requires that global HMAC when an HMAC secret is configured; the shared admin-token fallback is used only when HMAC is not configured. A valid admin token by itself does not bypass an enabled HMAC requirement. The handler validates destination and script fields before calling `placeOutboundCall`.

The Speko execution adapter is [SpekoVoiceAdapter](../api/providers/telephony/spekoVoiceAdapter.js). These tests do not call it or any other provider. Existing provider recovery, webhook, idempotency, and adapter contract tests were rerun as part of the full API suite.

## Tests added

### Mounted HTTP authentication

[outboundCallAuth.integration.test.js](../api/tests/security/outboundCallAuth.integration.test.js) uses Supertest against the real exported Express `app`, with temporary in-process config and a provider adapter spy. Six tests cover:

- Missing and invalid HMAC credentials are rejected with 401 before the route handler.
- Valid HMAC passes the mounted middleware and reaches route validation (400 for the deliberately empty payload).
- Admin-token-only requests are rejected while HMAC is configured.
- Missing and invalid admin tokens are rejected when HMAC fallback is active.
- A valid admin token passes the auth chain and reaches request validation.
- Customer-supplied `organization_id` / agent claims do not authorize direct outbound call initiation; no provider adapter method is invoked.

Valid-auth cases intentionally use an empty invalid request, so the test proves authentication passage without presenting an executable destination/prompt or risking provider execution. The adapter spy remained unused in all six cases.

### Telegram workflow

[callCommand.test.js](../bot/tests/callCommand.test.js) uses an isolated, in-memory conversation/DB/API harness. It covers:

- Authorized `/call` enters the conversation, collects a valid request, confirms it, persists the attempt guard before POST, disables retries, and clears the guard on confirmed acceptance.
- Unauthorized command users are denied before conversation entry or provider/config requests.
- Invalid E.164 destinations are stopped before submission.
- Existing unresolved attempts block duplicate submission.
- Definite API rejection and a known provider preflight rejection clear the guard and report a safe error.
- An interrupted ambiguous submission persists its support reference; an administrator recovers by checking the API's existing idempotency result, with no second POST.

The mock accepts a synthetic call response and never opens a network connection. [bot/package.json](../bot/package.json) now runs this test after the existing operational checks.

## Bug discovered and corrected

The first full-flow test exposed a real defect in [callFlow](../bot/commands/call.js): `modelCatalogSummary` was declared inside the `provider === 'speko'` block, but the shared call-summary builder reads it for every provider. This caused the Telegram workflow to throw before submitting for non-Speko providers. The smallest correction moves the nullable declaration into the shared summary scope. No provider selection, request payload, API contract, or credential behavior changed.

## Security properties verified

- The mounted `/outbound-call` chain rejects unauthenticated/invalid requests before route execution and rejects customer workspace claims as authorization.
- HMAC signature verification is active when configured; the admin fallback does not override it.
- Admin-token fallback requires the configured token and is not granted to missing/invalid credentials.
- Bot access checks occur before entering the conversation; call submission requires a confirmed summary.
- Attempt persistence precedes API POST; API POST retries are disabled; duplicate attempts stay blocked.
- Definite failures release the guard while ambiguous outcomes stay blocked until API/admin reconciliation.
- Existing API negative tests continue to verify cross-tenant agent read/write/archive, cross-tenant call/transcript/recording/usage access, cross-tenant customer staging-agent rejection, owner authorization, and customer/operator privilege separation. These ran in the full API suite.
- Provider execution was not reached by the new API tests or bot harness; zero live provider requests/calls were made.

## Validation results

| Command (run from) | Result |
| --- | --- |
| `npm test -- --grep 'mounted /outbound-call authentication chain'` (`api/`) | **6 passing** |
| `node tests/callCommand.test.js` (`bot/`) | **7 scenarios passed** |
| `npm test` (`api/`) | **394 passing** |
| `npm test` (`bot/`) | **43 checks passed**: 36 existing operational checks + 7 new call-flow scenarios |
| `node --check commands/call.js && node --check tests/callCommand.test.js` (`bot/`) | **Passed** |
| `node --check tests/security/outboundCallAuth.integration.test.js` (`api/`) | **Passed** |
| `git diff --check` (repository root) | **Passed** |

The API and bot package manifests do not define lint or build scripts, so no package lint/build command applies to this backend/bot-only change. No test or report claims a successful live call.

## Staging prerequisites and remaining gaps

Staging acceptance is **not satisfied**. The prior zero-network staging preflight recorded in [staging-voice-acceptance.md](./staging-voice-acceptance.md) and [call-path-regression-report.md](./call-path-regression-report.md) found the staging workspace label, Speko API key and agent, admin/API credential, staging API origin, public HTTPS/WSS origins, and webhook secret missing. The current local API environment also reports `API_SECRET` absent; the tests set in-memory test credentials only. A staging agent and allowlisted staging caller/destination numbers, verified webhook delivery, and explicit operator approval for one PSTN call are still required.

This task does not verify real audio ingress/egress, speech recognition, LLM/TTS behavior, provider-side termination, or a persisted live call/transcript. Customer call initiation remains disabled unless its separate authorization, metering, and provider-execution gates are satisfied. Do not run the acceptance drill until the staging prerequisites are configured and operator-approved.

## Files changed in this hardening increment

- `.gitignore` — narrow exceptions so this report and the new bot test can be tracked while other ignored bot test files remain ignored.
- `api/tests/security/outboundCallAuth.integration.test.js` — mounted HTTP authentication tests.
- `bot/commands/call.js` — minimal provider-independent summary scope correction.
- `bot/package.json` — include the new call workflow test in `npm test`.
- `bot/tests/callCommand.test.js` — isolated Telegram command/conversation workflow tests.
- `docs/architecture/IMPLEMENTATION_ROADMAP.md` — test results, defect, and unchanged staging gate.
- `docs/call-security-hardening-report.md` — this report.

The other pre-existing modified/untracked files were preserved and not staged or committed.
