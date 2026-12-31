# Day 2 — Staging Voice Acceptance Drill

**Date:** 2026-12-02
**Status: PARTIAL — code and local regression checks are ready; the required real staging call was not performed or verified.**
**Latest staging readiness (2026-12-31T18:04:24Z): NOT READY — required SPEKO staging settings are unavailable to this process. The zero-network preflight exited 1 (4 pass / 6 fail / 4 skip). No provider read, call, or provider operation was performed.**
**External actions:** no provider network requests, PSTN calls, messages, agent changes, or charges were made.

**Current local check (2026-12-31T18:04:24Z): NOT READY.** `npm run preflight:speko-staging` exited 1 with `network_requests: 0`, `live_actions_started: false`, `provider_mutations_started: false`, `pstn_calls_started: false`, and `read_only_config_prerequisites_met: false`. `process_environment`, `admin_api_token`, `http_callback_origin`, and `websocket_origin` passed. `workspace_environment`, `api_key`, `agent_id`, `api_base_url`, `voicednut_staging_api_origin`, and `webhook_secret` failed. Inbound, agent tools, API reachability, and staging destination checks were skipped. The destination remains unexamined because workspace staging is not attested. This process-level check does not verify account-level credentials or a deployed staging environment.

**Previous local check (2026-12-26T06:19:53Z): NOT READY.** The zero-network offline preflight exited 1 with 2 passes, 8 failures, and 4 skips. It reported `network_requests: 0`, `live_actions_started: false`, `provider_mutations_started: false`, `pstn_calls_started: false`, and `read_only_config_prerequisites_met: false`. Missing configuration includes the staging workspace attestation, SPEKO API key and agent ID, admin/API credential, non-production Voicednut API origin, public HTTPS/WSS origins, and webhook secret. This configuration-only check does not establish whether account-level secrets or a separately deployed staging environment exist.

**Previous local check (2026-12-26T06:37:30Z): NOT READY.** Re-running `npm run preflight:speko-staging` produced the same 2 pass / 8 fail / 4 skip result with `network_requests: 0`, `live_actions_started: false`, `provider_mutations_started: false`, and `pstn_calls_started: false`. Workspace attestation, provider key/agent, admin credential, staging API origin, public HTTPS/WSS origins, and webhook secret were absent from that process. Account-level secrets and any deployed staging environment remain unverified.

The current preflight includes the explicit `SPEKO_BASE_URL` gate: it must be configured as the provider-approved HTTPS origin used by the adapter. The origin gate's fixture-only test passed for implicit, matching, and mismatched configuration. This process-level check still does not establish deployment readiness.

The customer-auth offline preflight at the same time also exited 1: one check passed, four failed, and registration remained disabled. It reported `network_requests: 0`, `emails_sent: 0`, and `secrets_printed: false`. The unique customer session secret, HTTPS customer URL, SendGrid credential, and verified sender configuration remain missing.

## 1. Selected provider: Speko

Use **Speko outbound voice sessions** for the first staging drill.

Reasons:

- Speko is the selected provider in the checked-in minimal config (`CALL_PROVIDER=speko`) and documented as the default in [api/README.md](../api/README.md).
- The adapter has the broadest call lifecycle/recovery coverage among the inspected paths: agent and number preflight, E.164 validation, stable provider idempotency keys, ambiguous-result reconciliation, a durable application attempt lease, sequence-aware webhook processing, and a background reconciler.
- Speko runs its phone media and configured agent runtime in its service. Voicednut does not need its own WSS media bridge, Deepgram stream, and OpenRouter stream to complete this specific provider path. This reduces staging variables and keeps the existing Twilio/Plivo/Vonage audio pipeline untouched.
- The webhook endpoint validates the raw body with Standard Webhooks headers, a configured secret, timestamp tolerance, and timing-safe signature comparison. Tests cover invalid/stale signatures, durable inbox processing, deduplication, ordering, and recovery.
- The offline staging preflight is explicitly zero-network, and an optional read-only staging check has fixed endpoint allowlists, staging guards, redirect refusal, and response bounds.
- **Trade-off:** the conversation’s audio/model execution is hosted by Speko. This drill verifies the end-to-end customer call through the configured Speko agent; it does not validate the local Deepgram/OpenRouter pipeline.

Twilio is a reasonable second choice where the team needs direct control of media. Its path requires a public Twilio callback plus WSS stream, local media bridge, Deepgram and OpenRouter configuration, and strict Twilio signature validation. That is more to configure and observe in a one-call staging window. Vonage and Plivo have adapters/tests but more explicit parity caveats in the provider guide. AWS Connect is not implemented.

The chosen scenario is **outbound only**. Speko inbound is disabled by default and requires separate number assignment/routing setup. Do not enable it as part of this drill.

## 2. Call lifecycle in this repository

| Stage | Actual path | Notes |
|---|---|---|
| 1. Initiation | Telegram bot `/call` flow → `POST /outbound-call` → `createOutboundCallHandler` in [api/routes/calls.js](../api/routes/calls.js) → `placeOutboundCall` in [api/app.js](../api/app.js) | Route validates E.164 destination, prompt/first message or script, and payload length. Bot sends an idempotency key. Use the existing bot operator flow for the staging call. |
| 2. Voicednut request auth | Bot signs internal API requests through [bot/utils/apiAuth.js](../bot/utils/apiAuth.js); API HMAC middleware validates them in [api/app.js](../api/app.js). `requireOutboundAuthorization` also guards `/outbound-call`. | In production, keep HMAC/admin auth configured. Do not make the API public or bypass auth to simplify testing. |
| 3. Provider authentication and request | `placeOutboundCall` selects `speko`, creates a stable Voicednut call ID from the idempotency key, reserves local idempotency/attempt state, then calls `SpekoVoiceAdapter.createOrRecoverCall` in [api/providers/telephony/spekoVoiceAdapter.js](../api/providers/telephony/spekoVoiceAdapter.js). | The adapter submits `POST /v1/sessions/phone` with server-side Bearer API key, validated request fields, `Idempotency-Key`, and configured agent/caller settings. Network timeout is treated as uncertain; retry only the exact same request/key after checking status. |
| 4. Provider webhook validation | Speko sends lifecycle events to `POST /webhook/speko`, registered in [api/routes/webhookRoutes.js](../api/routes/webhookRoutes.js). Express captures raw request bytes in [api/app.js](../api/app.js); `createSpekoWebhookHandler` verifies them using `verifySpekoWebhook` from [api/providers/telephony/spekoWebhookSecurity.js](../api/providers/telephony/spekoWebhookSecurity.js). | A missing/invalid signature, missing raw body, or stale timestamp is rejected. Normal lifecycle events are enqueued durably before acknowledgement. `call.pre_call` is for inbound and is out of scope. |
| 5. Media establishment | Speko connects the phone call to the selected hosted Speko agent. | This path has **no Voicednut audio WebSocket or local PCM relay**. In this drill, the provider transcript and what the human tester hears are the evidence that inbound and return audio worked. |
| 6. Speech recognition | Performed inside Speko’s configured phone agent. | The local Deepgram transcription services are not in this Speko call path. |
| 7. LLM response | The selected Speko agent uses its configured think/model settings and the call’s configured prompt/first message. | The call path passes the prompt, greeting, agent selection and supported `speko_options`; it does not invoke `api/gateway/EnhancedGptService.js` or OpenRouter for the hosted Speko conversation. |
| 8. Speech synthesis | Performed by the configured Speko agent voice/runtime. | The caller verifies response audibility. The provider’s audio generation is not observable through local Twilio TTS code. |
| 9. Interruption | No app-side Speko barge-in controller is present in the reviewed path. | Try speaking over the agent once and record what happens. Treat interruption support/quality as provider behavior and **unverified** until observed; do not claim local parity with Twilio’s streaming bridge. |
| 10. Call termination and status | Caller/provider ends the call; signed status events are normalized and applied by the Speko webhook processor. Administrative cleanup can call `SpekoVoiceAdapter.endCall(sessionId)` through existing call-control code. | The acceptance run should terminate by caller hangup after a natural goodbye. Verify a final status event/state. Do not use human call-control APIs for this AI call. |
| 11. Transcript, summary, and history | `handleSpekoCallReport` in [api/app.js](../api/app.js) maps report transcript entries into `db.addTranscript`, stores summary/outcome/duration/report metadata in call state, and calls status persistence. `handleSpekoCallAnalysis` and `handleSpekoCallRecording` store separate lifecycle states. | Call rows and transcript rows are persisted by [api/db/db.js](../api/db/db.js). The system retains report/analysis lifecycle data and transcript text; temporary provider recording URLs are not persisted. |
| 12. Error and timeout recovery | `SpekoVoiceAdapter.createOrRecoverCall`, outbound idempotency handlers, webhook inbox worker, `reconcileSpekoCall`, and the scheduled Speko reconciler in [api/app.js](../api/app.js) | Definite preflight errors are returned before submission; ambiguous outcomes are marked uncertain and are not failed over to a different carrier. A retry must reuse the same key; an uncertain call must be reconciled before another dial. |

## 3. Staging configuration checklist

Set values only in the staging secret store/runtime environment. Do not paste secret values or phone numbers into this report, tickets, or logs.

See [speko-staging-setup.md](./speko-staging-setup.md) for the full variable-by-variable setup, safe verification, persistence, and rollback checklist. For a confirmed staging workspace, the offline preflight requires `SPEKO_STAGING_TEST_NUMBER` to be E.164 and the API enforces it as an exact outbound destination allowlist. This control does not authorize a real PSTN call; the approved staging agent, tester-controlled destination, and explicit call approval remain separate gates.

### Required for the selected outbound call

- [ ] A dedicated **non-production Speko workspace/account** and staging API credential. Confirm this workspace is non-production before setting `SPEKO_WORKSPACE_ENV=staging`; the flag is self-attested by the offline preflight, not remotely verified.
- [ ] `CALL_PROVIDER=speko`, `SPEKO_ENABLED=true`, `SPEKO_EXCLUSIVE_MODE=true`, `SPEKO_AGENT_RELEASE_GATE_REQUIRED=true`.
- [ ] `SPEKO_API_KEY`, `SPEKO_AGENT_ID`, and a reviewed, already-existing staging agent. Pin `SPEKO_AGENT_VERSION` if a stable version is available. Do not deploy a draft or mutate a live agent during this drill.
- [ ] `SPEKO_BASE_URL` set to the documented HTTPS API origin for that non-production workspace. The repository default is `https://api.speko.dev`; confirm with the provider that the credential and workspace are staging before use.
- [ ] `SPEKO_PHONE_NUMBER` set to an owned staging caller number where the provider workspace requires/selects a caller ID. Confirm the number belongs to the staging workspace.
- [ ] `SPEKO_WEBHOOK_SECRET` configured in Voicednut and matched to the webhook signing configuration. Preserve the `whsec_` format expected by [spekoWebhookSecurity.js](../api/providers/telephony/spekoWebhookSecurity.js).
- [ ] `PUBLIC_HTTP_BASE_URL=https://<staging-api-origin>` and `PUBLIC_WS_BASE_URL=wss://<staging-ws-origin>`; configure `SERVER` only if needed for existing fallback URL generation. The current zero-network staging preflight requires valid HTTPS and WSS origins, even though Speko owns media for this provider path.
- [ ] Public provider webhook target `https://<staging-api-origin>/webhook/speko`, subscribed to call status, report, analysis, and recording lifecycle events. Configure the signature secret at the provider. Inbound `call.pre_call` is unnecessary for this outbound-only run.
- [ ] `SPEKO_STAGING_API_BASE_URL=https://<staging-api-origin>` and `ADMIN_API_TOKEN` (or the existing `API_SECRET` path) for the guarded read-only preflight endpoints. Configure `API_SECRET` for bot-to-API HMAC.
- [ ] A staging destination number under tester control, set as `SPEKO_STAGING_TEST_NUMBER` in the staging secret store. The API restricts staging Speko outbound requests to this exact E.164 number; the value is never printed by preflight. This is an allowlist, not authorization to place a call.
- [ ] A conservative `SPEKO_MAX_DURATION_SECONDS` and a positive `SPEKO_MONTHLY_SPEND_LIMIT_USD` appropriate to the single test. Provider budget monitoring is best-effort, so it is not a substitute for operator monitoring.
- [ ] Agent has no write-capable tool integrations for this test. Keep `SPEKO_AGENT_TOOLS_ENABLED=false`, `SPEKO_CALL_CONTROL_ENABLED=false`, and inbound disabled unless those features are independently in scope.
- [ ] API staging runtime is non-production, backed by a staging database, publicly reachable over HTTPS, and has an operator watching API/readiness logs. Confirm it is not sharing production DBs or provider routing.

### Current workspace result

The current Codespaces process has `api/.env` and `bot/.env`. The preflight confirms an admin token and public HTTPS/WSS origins are configured, but the SPEKO API key, agent ID, webhook secret, explicit provider API origin, and dedicated Voicednut staging API origin are unavailable to this process. The Bot token and canonical API URL are configured, but the current API/ngrok tunnel is not evidence of a non-production staging deployment. Account-level Codespaces secrets, provider workspace identity, and any separately deployed staging environment were not queried and remain **UNVERIFIED**. See [speko-staging-setup.md](./speko-staging-setup.md) for setup steps. Do not paste secret values into chat.

## 4. Repeatable acceptance procedure

### A. No-call preflight and authorization

1. Confirm the staging app and provider workspace from the checklists above. Review the selected agent/version, greeting, model/voice settings, max duration, approved destination, and call recording/retention settings. Use synthetic content only.
2. Once the staging credentials and non-secret staging settings are configured and available to the process, run only the offline check from the staging API working directory or repo root:

   ```bash
   npm run preflight:speko-staging --prefix api
   ```

   It must report `read_only_config_prerequisites_met: true`; confirm `workspace_environment` is only marked staging-attested after a human has verified the account. The command makes zero network requests and never dials.

3. **Deferred until staging configuration is present:** the current assessment cannot run the opt-in read-only network check because the required staging credentials and origins are missing. Once configured and pointed at the verified staging API origin, run the already-requested GET-only check:

   ```bash
   npm run preflight:speko-staging --prefix api -- --read-only-network
   ```

   This contacts only the configured staging API’s fixed admin endpoints. It does not dial, mutate agent/number state, or run provider evaluations, and does not require PSTN-call approval. Confirm agent presence, API call preflight, and runtime readiness if the agent-tool callback is intentionally enabled.

4. Verify the signed Speko webhook is configured to the staging endpoint and the deployed API uses the matching secret. Existing regression tests prove local signature behavior but do not verify a provider-console webhook delivery. Do not send a hand-crafted webhook to production or disable signature validation.
5. **Before the call, obtain explicit operator approval for one PSTN staging call** to the named test number. Approval should specify the staging workspace, caller ID, destination, approximate duration, and cost cap. No approval was available during this audit, so this procedure stopped before dialing.

### B. One approved outbound conversation

1. An authorized staging operator starts the existing Telegram bot `/call` flow. Select/confirm Speko and enter only the approved staging destination. Use a short, test-only agent instruction such as: “This is a staging acceptance test. Greet the caller, answer one simple question, remember the word ORCHID for this conversation, and say goodbye when asked.” Avoid real customer data, credentials, payment information, OTPs, or sensitive data.
2. Answer the call on the staging test handset. Confirm the greeting is audible and understandable.
3. Ask one question. Confirm the agent responds on-topic. Then ask it to repeat the test word and confirm it retains the conversation context. This verifies user audio reached the provider and conversation state was maintained.
4. While the agent is speaking, briefly interrupt with a simple phrase. Record whether the agent stops/listens/responds. This is an observation only; interruption behavior is not guaranteed by the local Speko adapter.
5. Ask the agent to say goodbye, then hang up from the test handset. Do not use a second call to test error handling.
6. Wait for the provider lifecycle/report webhooks and worker processing. If report delivery is delayed, wait for the configured reconciliation interval; use only the authorized read-only call detail/reconcile route if required. If the create request returns `uncertain: true`, do **not** submit a new key or start another call. Check the same idempotency attempt and support reference first.

### C. Verify and record evidence

7. From the existing authorized bot call details/`/calllog` experience or protected API detail route, verify the same call contains:
   - Voicednut call ID and linked Speko session ID.
   - `outbound` direction and the selected Speko agent/version.
   - initiated/ringing/answered/in-progress and final completed/failed/no-answer status as appropriate.
   - A user transcript entry containing the caller’s question and an agent entry containing the response/test word.
   - A post-call report with summary, outcome and duration when the provider supplies it; otherwise report/analysis state must clearly show pending/unavailable rather than a fabricated summary.
   - Recording lifecycle status if configured. Do not copy an expiring recording URL into the report.
8. Confirm transcript and report state persisted after refreshing/restarting the read-only view. Compare with webhook inbox/reconciliation state if a lifecycle event was delayed.
9. Record only sanitized evidence: timestamp, deployed commit, provider, anonymized call/session/support IDs, agent version, final state, transcript entry count, summary present/absent, and the tester’s audio observations. Keep the actual number, raw webhook body/signature, API keys, full transcript and recording out of the audit document.
10. For graceful error coverage, rely on the existing negative/ambiguous-outcome regression tests and use only naturally occurring provider failure statuses if this single staging call produces one. Do not deliberately dial an invalid/unowned destination or create a second charged call just to force an error. A malformed E.164 destination is rejected locally by the route before provider submission and can be tested in the automated route tests.

### Acceptance evidence form

| Evidence | Record |
|---|---|
| Staging API commit / environment | Not provided |
| Speko workspace | Not provided (do not record secret/account identifiers here) |
| Approval reference and cost cap | Not provided |
| Voicednut call ID / Speko session ID / support reference | Not applicable; no live call |
| Audio heard both directions | Not verified |
| Agent response / consistency check | Not verified |
| Interruption behavior | Not verified |
| Final call status / callback sequence | Not verified |
| Transcript persisted | Not verified |
| Summary/report persisted | Not verified |
| Provider failure behavior observed live | Not verified |

## 5. Security and ownership review

- **Outbound API auth:** `/outbound-call` is guarded by the existing HMAC/admin authorization path. The Telegram bot signs requests. Do not call it with unauthenticated `curl` or weaken the HMAC middleware.
- **Provider credentials:** Speko Bearer API key and webhook secret are read server-side; the adapter sends the key only to the configured API origin. Keep them in the staging secret store and redact values from screenshots/logs.
- **Webhook integrity:** Speko signature binds `webhook-id`, timestamp, and the original raw body; the validator rejects stale timestamps and uses `timingSafeEqual`. Preserve raw-body capture and strict signature checking.
- **Call validation and retries:** API validates E.164 and call prompt bounds; Speko rejects invalid provider fields and unknown phone-session options. Durable idempotency and support-reference handling prevent duplicate dials after ambiguous requests. Never retry with a new key until the original outcome is reconciled.
- **Tool authorization:** This run should not require tool execution. The Speko callback is separately signed, call/session-correlated, idempotent, and constrained to read-only lookup tools when enabled. A staging agent can also have provider-side integrations; inspect those independently and disable side-effecting actions for this test.
- **Tenant/user ownership:** Existing call records are operator/Telegram oriented, not SaaS tenant records. Call detail/recording routes have Telegram owner checks where a call is associated with a chat, but that is not a general organization/tenant isolation model. Keep the drill inside an operator-controlled staging account and do not make this endpoint customer-facing.
- **Sensitive data and logs:** Use synthetic content and a tester-controlled number. Existing call-create logging masks phone numbers; API errors use stable codes and sanitized details in the route. Avoid logging request bodies, full transcripts, signatures, or provider URLs.
- **Interruption/audio boundary:** Since media is hosted by Speko for this path, Voicednut cannot inspect the raw audio stream or prove audio quality from API logs alone. Human endpoint observation plus provider report/transcript evidence is required.

No clear local code defect was found that blocks this single-provider staging attempt, so **no source fix or new regression test was necessary**. The missing items are staging credentials, a configured non-production agent/number/webhook/API deployment, and explicit call approval.

## 6. Test results and supporting evidence

### Focused mocked/local regression suite

Ran the existing tests from `api/`:

```bash
./node_modules/.bin/mocha "__tests__/spekoVoiceAdapter.test.js" "__tests__/spekoStagingPreflight.test.js" "__tests__/spekoOutboundRecovery.test.js" "__tests__/spekoPersistence.test.js" "__tests__/callRoutes.test.js"
```

**Result: PASS — 100 passing.** Coverage includes Speko adapter field and idempotency behavior, signed and stale webhook handling, sequenced lifecycle/inbox processing, error/uncertain-outcome recovery, call persistence/authorization, and the zero-network staging preflight guard. These are local tests using mocks/temporary storage, not evidence of a live call.

### Offline staging preflight

Ran `npm run preflight:speko-staging` from `api/`.

**Result: BLOCKED as expected — exit 1, `network_requests: 0`, `pstn_calls_started: false`.** `process_environment` passed as non-production, but these checks failed: staging workspace label, `SPEKO_API_KEY`, `SPEKO_AGENT_ID`, `ADMIN_API_TOKEN`/`API_SECRET`, `SPEKO_STAGING_API_BASE_URL`, public HTTPS and WSS origins, and `SPEKO_WEBHOOK_SECRET`. The destination-number check was skipped. The default API URL passed syntax validation; this does not verify a staging account or live reachability.

The offline check did not print secret values and made no network request. No read-only remote preflight was attempted because staging configuration and credentials are absent.

## 7. Files changed

- Added this report: [docs/staging-voice-acceptance.md](./staging-voice-acceptance.md).
- Added a narrow [`.gitignore`](../.gitignore) exception so this requested report is visible to Git despite the repository's existing `docs/*` ignore rule. The `.cline`, `.aws`, and `.agents` ignore entries were already present when checked and were left unchanged.
- No application source, environment, test, database, or deployment files changed.

## 8. Remaining blockers and release decision

### Current offline preflight (2026-12-26T18:39:58.105Z)

`npm run preflight:speko-staging` exited **1** with **1 pass, 9 failures, and 4 skips**. It reported `network_requests: 0`, `live_actions_started: false`, `provider_mutations_started: false`, and `pstn_calls_started: false`. The workspace environment, Speko key/agent, admin token, explicit Speko HTTPS origin, Voicednut staging API origin, public HTTPS/WSS origins, and webhook secret are absent from the current process. Inbound, agent tools, process reachability, and test-number checks were skipped. GitHub secret settings, remote accounts, and deployment state were not checked.

### Prior offline preflight result (2026-12-03T03:38:52.949Z)

The exact offline `npm run preflight:speko-staging` run at `2026-12-03T03:38:52.949Z` exited **1**: 2 checks passed, 8 failed, and 4 were skipped. Passed checks were `process_environment` (non-production) and `api_base_url` (HTTPS syntax only, using the code default). Failed checks were `workspace_environment`, `api_key`, `agent_id`, `admin_api_token`, `voicednut_staging_api_origin`, `http_callback_origin`, `websocket_origin`, and `webhook_secret`. Skipped checks were `inbound_number_config`, `agent_tools`, `api_process_reachability`, and `staging_test_number`. It reported `network_requests: 0`, `live_actions_started: false`, `provider_mutations_started: false`, and `pstn_calls_started: false`.

The local configuration did not verify an authorized operator or the deployed staging database, webhook registration/delivery, inbox worker, or reconciler. The app has code for durable webhook inbox processing and recovery, but runtime readiness is unverified. See [speko-staging-setup.md](./speko-staging-setup.md) for exact configuration names and safe setup steps.

### Current Codespaces configuration check (2026-12-03T03:52:32Z)

The Codespaces process was detected, but current process-level presence checks found the required staging provider/API credentials, non-secret staging origins/markers, and Telegram bot/operator configuration absent. The Codespaces account/repository secret settings were not queried; absence from the process does not prove whether a secret is saved in GitHub but not injected. The offline preflight was **SKIP** in this turn because the user-specified prerequisite—secrets configured in the active environment—was not met. `api/.env` and `bot/.env` were absent. The current assessment therefore distinguishes local settings as **FAIL (absent)** from account/deployment state as **UNVERIFIED**. No secret values were output.

Effective local config defaults select and enable Speko, but exclusive mode and the release gate are false, and no positive spend cap is configured. Inbound, call-control, agent tools, and customer staging calls are disabled by default. These effective values are local development defaults, not a verified staging deployment.

The repository has no staging deployment job. Its main GitHub Actions workflow deploys to production EC2 and runs PM2 in production mode; do not add staging credentials to or alter that production scope. Configure Codespaces secrets using the instructions in [speko-staging-setup.md](./speko-staging-setup.md), and configure the actual staging API/bot only in a separately identified staging deployment environment.

**Staging call readiness: NOT READY.** The acceptance result remains **PARTIAL**, not PASS: there is no live audio exchange or persisted live call/transcript evidence.

### Blockers to the final acceptance criterion

1. A verified non-production Speko workspace and `SPEKO_API_KEY`.
2. Existing staging agent ID/version reviewed for voice, prompt and absence of side-effect tools.
3. Staging caller number and a tester-controlled staging destination.
4. Reachable non-production Voicednut API deployment with `SPEKO_STAGING_API_BASE_URL`, public HTTPS/WSS origins, and staging database.
5. Matching Speko lifecycle webhook configuration and `SPEKO_WEBHOOK_SECRET`.
6. API/admin and bot HMAC credentials in the staging secret store.
7. Explicit operator approval for the one PSTN call, including destination and duration/cost cap.

### Decision

**PARTIAL.** Repository implementation and focused local tests support proceeding to a staging drill. The final acceptance criterion is **NOT PASSED**: no real staging call was made, so there is no evidence of an actual audio exchange, audible agent reply, provider completion event, persisted live transcript, or post-call summary. Do not represent the voice workflow as live-verified until the approved procedure above has been completed and its sanitized evidence recorded.
