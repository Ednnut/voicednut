# Speko API and Bot Implementation Phases

This plan captures the original ten implementation phases plus ten follow-on enhancements as reviewable API/bot work. It extends the current Speko architecture and existing Telegram workflows; it does not add slash commands or Mini App changes.

## Baseline and operating rules

- The local groundwork for roadmap Phases A–E is implemented: API/bot contract and regression tests, dispatch-time agent/version checks, provider-bound idempotency, durable webhook inbox/reconciliation, bounded tool readiness, and request/readiness diagnostics.
- Latest local validation: API **353 passing**; bot: **34 checks passing**. This is not live-provider or production acceptance.
- The offline staging preflight exists. Its default mode makes no network requests. Its opt-in read-only mode has not been run because staging credentials and the staging API origin are not configured. Provider evidence remains `unknown`.
- Keep secrets in the staging secret store. Never paste them into chat or commit them.
- No real PSTN call, live agent deployment/rollback, number purchase/import/assignment, production migration, or deployment is included in these phases. Such actions require separate explicit approval.
- Report each capability as `pass`, `fail`, or `unknown`; configuration and mocks alone cannot establish provider readiness.

## Latest offline implementation progress

- Phase 1: hardened the offline/read-only staging preflight against false-pass responses, oversized bodies, and unverified host overrides. Live staging evidence is still pending.
- Phase 2: dispatch and call preflight force-refresh agent metadata, preventing a recently deleted agent from passing via the five-minute cache. Draft update/discard attempts now invalidate cached metadata even when a write fails with an uncertain outcome. If an agent or pinned version becomes stale during setup, the bot offers one same-flow reselection, preserves the call payload, and reruns preflight before submission. Disabled/inaccessible-agent provider semantics still need authoritative evidence.
- Phase 3: the bot now describes the actual check as configured model allowlist entries found in Router catalogs and explicitly leaves voice/language/transport compatibility unverified. Catalog/model behavior is still staging-unverified.
- Phase 4: evaluation remains gated; no CLI evaluation was run.
- Phase 5: local durable inbox/replay behavior exists. Captured staging event fixtures are still pending.
- Phase 6: `/admin/provider` now exposes local inbound configuration checks while leaving external number-to-agent assignment explicitly unknown. Live inbound acceptance remains staging-gated.
- Phase 8: recording lifecycle handling preserves pending/ready/failed statuses and absent duration distinct from zero; signed recording URLs remain unpersisted. Authorized call details now separately report recording and analysis state, and the bot labels pending/failed/completed states without treating call completion as feature success. Live call-feature acceptance remains staging/approval-gated.
- Phase 7: provider status reports tool-mode evidence as unknown when Speko tools are enabled. Mocked API coverage now includes oversized callback bodies/results and execution timeouts; per-tool simulation behavior still needs verified staging evidence.
- Phase 9: the versioned durable idempotency hash now binds the canonical full request body (excluding only the key), including agent, version, voice, and nested provider options. Mocked uncertain-attempt tests prove changed call settings conflict before reconciliation/redial while reordered equivalent JSON still recovers; attempts with no verifiable hash are held for history review rather than retried. Terminal failed attempts now return a stable non-processing response. The bot now persists a user-scoped attempt guard before the outbound API POST and fails closed without submitting if that local write fails. Cancellation races distinguish confirmed calls from uncertain submissions and warn when the durable block cannot be saved.
- Phase 10: `/admin/provider` includes a report-only Speko release summary for pending/unknown outbound attempts, inbox backlog/dead letters, reconciler health/freshness, 24-hour webhook sequence-gap observations/reconciliation failures, and local callback-runtime configuration checks. A missing, invalid, future-dated, or stale scheduled reconciler heartbeat now blocks release readiness, with bounded heartbeat age shown in admin status. The bot generates and durably stores a support reference before Speko submission, sends it as `x-request-id`, and uses it if the API response is lost; API propagation carries it into Speko session metadata, call state, and lifecycle inbox events. The existing admin status now translates up to three allowlisted release blockers into concise reasons and summarizes additional blockers without displaying arbitrary API strings. Selected-agent tool availability, simulation mode, and provider evidence remain unknown. The report and bot distinguish observed gaps from unresolved failures and never include call/session identifiers. Configuration-only readiness no longer claims a zero-second live check.
- Phase 11: the admin-only `GET /admin/speko/support-references/:requestId` route now correlates Speko call-created state, call-linked outbound idempotency status, session metadata, reconciliation state, and inbox events. Results are bounded and allowlisted; the endpoint omits numbers, prompts/transcripts, idempotency keys, and raw payloads and distinguishes `not_found`, `partial`, and `complete`. The existing provider status menu opens an admin-only conversation for lookup; no slash command or provider request was added.
- Latest offline validation: API **353 passing**; bot **34 checks passing**. No provider or production requests were made.

## Phase 1 — Staging acceptance evidence

**Enhancement:** Staging acceptance evidence and capability status.

**Current state:** Offline configuration preflight and a guarded, opt-in read-only GET check exist; no staging evidence is available.

**API work:** Extend the staging preflight report, if needed, to identify each capability, evidence source, check time, result, and safe remediation. Keep responses/identifiers bounded and redact credentials, phone numbers, and provider payloads. Do not promote configuration-only checks to live-verified.

**Bot work:** Surface the same capability statuses and evidence age through the existing admin/provider-status workflow. Do not introduce a slash command.

**Exit criteria:** A staging operator can distinguish configuration-only, verified, failed, and unknown states; the report contains no secrets or full phone numbers; absent evidence stays unknown.

**Dependency/gate:** Staging credentials and a confirmed non-production Voicednut API origin must be installed through the secret store before network checks.

## Phase 2 — Agent cache and stale-selection recovery

**Enhancement:** Deleted, disabled, or stale agent recovery.

**Current state:** Agent listing/caching and agent/version selection exist. Stale deleted-agent and pinned-version failures now offer one same-flow refresh/reselection and must pass preflight again before the call can be submitted. Disabled/inaccessible-agent status semantics are not yet verified.

**API work:** Invalidate cached metadata after agent updates, draft update/discard attempts (including uncertain write failures), deployment, rollback, and provider not-found responses. Normalize stale/inaccessible agent and version failures to stable codes without changing provider selection or retrying a call.

**Bot work:** Completed offline for explicit missing-agent and stale-version checks. The existing picker is refreshed once, script/call details are preserved, and failures state that no call was submitted.

**Exit criteria:** Local tests cover deleted agent, stale pinned version, cache invalidation after successful and uncertain draft mutations, and failed re-preflight. Disabled/inaccessible-agent semantics and staging acceptance remain pending. None silently falls back to another provider or starts a new call attempt.

**Dependency/gate:** Local implementation and mocked tests can proceed offline; provider-specific disabled-agent semantics require staging evidence.

## Phase 3 — Voice/model compatibility evidence

**Enhancement:** Compatibility diagnostics for voice, language, STT, LLM, TTS, and transport.

**Current state:** Read-only catalog routes validate configured model allowlist entries against Router catalogs. Runtime model selection, voice/language/transport combinations, and live catalog behavior remain unverified.

**API work:** Build a compatibility result from supported catalog fields only. Return `invalid`, `not_verified`, or `compatible` with stable reason codes; do not infer S2S/phone hostability when the provider catalog does not expose it. Revalidate selected pins at dispatch.

**Bot work:** The existing call preflight now labels the check as an allowlist/catalog check and says voice/language/transport compatibility is not verified. Keep catalog unavailability separate from hard call-preflight failures.

**Exit criteria:** Fixture tests cover valid, invalid, missing, stale, and unavailable catalog data; unknown catalog data never becomes `ready` or blocks a call solely by assumption.

**Dependency/gate:** Live compatibility claims require read-only staging catalogs and provider evidence.

## Phase 4 — Evaluation version and tool-side-effect gate

**Enhancement:** Safe evaluation targeting and per-tool simulation verification.

**Current state:** Evaluation remains gated because the official CLI, dashboard, and installed SDK do not establish one verified Draft-targeting and tool-simulation contract for this integration.

**API work:** Keep eval execution disabled until the chosen workflow can prove the exact target version and the simulation mode of every tool. If no documented, tested interface exists, do not create an undocumented Voicednut eval route.

**Bot work:** Before the existing release confirmation, show the tested agent/version and bounded tool-mode summary; block a pass claim when either is unknown.

**Exit criteria:** A staged demonstration proves draft/live target selection and each tool's simulated or live behavior. No eval runs against an ambiguous target or a side-effecting tool not explicitly controlled.

**Dependency/gate:** Requires staging credentials and documented behavior for the installed CLI/tool configuration. Speko's dashboard testing describes Draft/Live selection, but the CLI eval guide does not document a draft selector; session `agentVersion` is distinct and cannot be combined with `useDraft`. See [testing](https://docs.speko.ai/agents/testing), [CLI evals](https://docs.speko.ai/cli/evals), and [sessions](https://docs.speko.ai/api-reference/sessions).

## Phase 5 — Webhook contract drift and replay acceptance

**Enhancement:** Staging webhook fixtures, durable processing, and safe replay.

**Current state:** Signature checks, dedupe/sequence handling, durable inbox, retry/dead-letter operations, and reconciliation exist locally; real staging event payloads remain unverified.

**API work:** Capture minimized, sanitized fixtures from staging. Verify signature rotation, duplicate delivery IDs, retries, partial/unknown payloads, out-of-order sequence values, event replays, and the synchronous `call.pre_call` response path. Keep raw payloads out of ordinary logs.

**Bot work:** For inbox/dead-letter status, show event type, bounded reason, age, and support reference; report replay/reconciliation outcome without exposing payloads or inviting duplicate calls.

**Exit criteria:** Staging fixtures pass contract tests; duplicate and out-of-order events converge to one state; a worker failure leaves events replayable; replay never causes an outbound call to be resubmitted.

**Dependency/gate:** Lifecycle webhooks may be retried and arrive out of order; human call-control webhooks are one-shot and must reconcile from event history. Verify each event family separately. See [workspace webhooks](https://docs.speko.ai/guides/webhooks) and [human calling](https://docs.speko.ai/guides/human-calling).

## Phase 6 — Inbound route acceptance

**Enhancement:** Staging verification of inbound number-to-agent routing and `call.pre_call` decisions.

**Current state:** Signed pre-call handling and local number/agent mapping validation exist; no live route/number event evidence is recorded.

**API work:** Exercise valid mapping, missing mapping, disabled inbound, stale agent, invalid signature, timeout, and duplicate/reordered downstream lifecycle behavior using provider-supported staging fixtures or an explicitly approved scenario. Keep pre-call synchronous because its response affects routing.

**Bot work:** Completed offline: the existing provider status labels local Speko inbound configuration and explicitly states that provider number-to-agent assignment is unverified.

**Exit criteria:** Each tested route decision has an auditable pass/fail/unknown result; invalid or unavailable routing fails closed without forwarding to a different provider.

**Dependency/gate:** Needs staging webhook and agent credentials. Number assignment/import is not part of this phase.

## Phase 7 — Tool runtime and simulation safety

**Enhancement:** Per-tool safety/readiness and consistent runtime behavior.

**Current state:** Shared schemas, signed callback, allowlisting, idempotency, bounded execution, and runtime readiness checks exist. Mocked API tests cover oversized requests/results and execution timeouts; live tool catalog and simulation behavior remain unknown.

**API work:** Validate required callback, secret format, timeout, idempotency policy, allowlist, and runtime availability; compare expected tools with the selected agent's available tools using documented read-only APIs. Reject unsafe configuration before use and redact tool/provider errors.

**Bot work:** Show which required tools are absent or unavailable and a safe remediation; do not equate configured with callable or simulated with side-effect-free.

**Exit criteria:** Tests cover missing signature, callback timeout, unknown tool, duplicate delivery, unsupported args, size/time limits, and partial provider configuration. Staging confirms each tool's mode before any evaluation.

**Dependency/gate:** Local tests may use fake clients. Staging tool reads are gated; no live side-effecting tool invocation is included.

## Phase 8 — Call-feature acceptance matrix

**Enhancement:** Separate acceptance for AMD, IVR/DTMF, recording, transcription, and post-call analysis.

**Current state:** Recording lifecycle state handling has offline coverage for pending/ready/failed and absent duration. Authorized call details return separate bounded recording/analysis states, and Telegram renders them independently from call status. AI IVR orchestration and live payload compatibility remain partial or unverified.

**API work:** Define per-feature evidence and lifecycle expectations: answer/machine classification, keypad behavior, recording pending/ready/failed and signed-link access, transcript availability, analysis/report completion, and timeout/failure states. Preserve provider-specific unsupported states rather than returning generic success.

**Bot work:** Completed offline for recording/analysis status in the existing call-details flow, with bounded recheck guidance and no claims that a feature passed merely because the call ended. AMD/DTMF feature outcome reporting remains provider/staging-specific.

**Exit criteria:** Fixture coverage exists for each state and staging evidence is captured for every enabled feature. A scenario requiring real PSTN is not run without separate approval.

**Dependency/gate:** Requires staging support and explicit approval for any scenario that places a real call or changes a live agent/number.

## Phase 9 — Exclusivity and uncertain-outcome fault testing

**Enhancement:** Prove provider exclusivity and no duplicate call under race/failure conditions.

**Current state:** Provider-bound idempotency, no-silent-fallback behavior, and uncertain-outcome handling have local coverage. A versioned durable request hash binds every submitted JSON field except the idempotency key itself, so changed destination, selected agent/version/voice, or provider options under an uncertain key conflict before reconciliation; key-order-only changes remain equivalent. Existing rows without a verifiable v2 hash (including pre-v2 attempts) are blocked and require call-history review because their original provider-specific settings cannot be proven equivalent. A duplicate of a terminal `failed` attempt now reports that state rather than claiming the attempt is still processing.

**API work:** Inject timeouts before/after provider acceptance, database failure, concurrent duplicate requests, mismatched provider/payload reuse, stale preflight, and rate-limit responses. The versioned attempt hash covers the canonical request body to avoid omitting provider-specific call settings. A terminal failed reservation returns `idempotency_failed` (not `idempotency_in_progress`), with no redial; payload conflicts and old rows without a verifiable v2 hash must not reach reconciliation or provider submission.

**Bot work:** Exercise cancellation, selection changes, callback duplication, delayed API replies, and user retry after an unknown result. The user-scoped pending-attempt guard is persisted before the outbound POST; if that write fails, submission is not attempted. Cancellation after submission warns that it cannot stop the provider-side call, says not to retry, and distinguishes confirmed from uncertain results; persistence failure is also disclosed. Keep provider/agent/version bound to the attempt, show the existing support reference, and give explicit guidance for conflict, in-progress, and terminal-failure responses in both call-specific and shared HTTP handling.

**Exit criteria:** Tests prove no call POST occurs if the local guard cannot be persisted, and no second attempt/reconciliation occurs when destination, agent, version, voice, or provider options change under an uncertain key; pre-v2/unverifiable hashes remain blocked; equivalent key-order variations still recover; a terminal failure never masquerades as an active attempt or triggers a redial; cancellation after submission explains confirmed/uncertain state and no-retry action; no provider switch occurs under exclusive mode; and the bot gives call-history guidance for conflict/in-progress/failed results. Retrying with a new idempotency key remains an explicit new user action after reviewing the previous result.

**Dependency/gate:** Mock/fault-injection tests are offline. Any live fault testing requires a controlled staging setup and cannot induce PSTN side effects without separate approval.

## Phase 10 — Operational readiness and release gate

**Enhancement:** End-to-end supportability and evidence-based go/no-go.

**Current state:** Request IDs, readiness freshness, usage/metrics, and a report-only release aggregate exist locally. The aggregate reports attempts, inbox backlog/dead letters, reconciler heartbeat age/freshness, recent sequence-gap observations/reconciliation failures, and local tool callback runtime configuration. Speko bot-originated support references are now persisted before POST and propagated through call metadata and webhook inbox processing, including when the bot never receives an HTTP response. Selected-agent tool availability, simulation mode, and provider evidence remain unknown.

**API work:** Report correlation across bot request, call attempt, session, inbox event, and reconciliation; expose bounded freshness/lag counters and blockers for unresolved unknown outcomes, webhook sequence gaps, stale checks, or unready required tools. Reconciler freshness is now checked against its configured interval with a five-minute minimum and reported as a sanitized heartbeat age/status. The API honors the validated bot `x-request-id` as the support reference and propagates it through Speko call metadata and inbox rows. Include migration/rollback readiness as a report only; do not execute a production migration.

**Bot work:** Summarize blockers, evidence age, and support reference through existing admin/status and deployment confirmation flows. The existing admin status now shows up to three allowlisted blocker reasons plus a bounded remainder count. Keep live deploy, rollback, number changes, and production operations separately confirmed.

**Exit criteria:** An operator can trace a staging failure end-to-end using a support reference from the bot through the call, session, webhook inbox, and reconciliation; see why a release is blocked (including an absent or stale reconciler heartbeat); and distinguish configuration from live verification. No report includes secrets, full numbers, transcripts, or raw provider payloads.

**Dependency/gate:** Local report/tests can proceed offline. Staging evidence is required for enabled provider capabilities; production deployment/migration remains a separate explicit approval.

## Follow-on implementation plans

The following ten enhancements extend the first ten phases. They are sequenced implementation plans, not evidence that provider or production acceptance has already happened. Continue using existing API routes and Telegram admin callbacks; do not add slash commands or Mini App changes for Speko.

## Phase 11 — Support-reference lookup — implemented offline

**Enhancement:** Let an authorized operator trace one bot support reference across the durable call and webhook records.

**Current state:** Offline implementation and tests are complete; no provider or production evidence is implied.

**API work:** Implemented admin-authenticated, read-only lookup keyed by a validated `request_id`. It correlates call-created state, call-linked outbound idempotency status, Speko session metadata, webhook inbox entries, and reconciliation state. Results expose bounded status/timestamps and allowlisted Voicednut call/session/event IDs only; idempotency keys, full phone numbers, transcripts, secrets, and raw provider payloads are omitted. Responses distinguish `not_found`, `partial`, and `complete` without implying provider acceptance from a local record alone.

**Bot work:** Implemented in the existing provider status menu, with a signed admin-only callback and cancellable conversation (no slash command). It displays the validated support reference, bounded call/attempt/reconciliation and inbox status, and a safe not-found/unavailable outcome. API errors and arbitrary response fields are not rendered.

**Exit criteria:** Offline tests cover complete, partial, missing, malformed, unauthorized, and SQLite-backed lookup cases; bounds and redaction are tested; only explicitly allowlisted internal IDs are returned. The endpoint is admin-only and cannot be used through a non-admin bot action. Focused API tests: 27 passing; bot tests: 34 passing.

**Dependency/gate:** Offline implementation and fake-data tests. Any provider read needed to resolve a missing local session is separately staging-gated; the lookup itself must not dial, mutate, or replay.

## Phase 12 — Capability evidence ledger and freshness

**Enhancement:** Make release readiness explain the evidence and age behind every enabled capability.

**API work:** Define a bounded evidence record for each capability: capability key, allowlisted evidence source, observed/configuration status, checked-at time, age, and safe reason. Define trusted sources and retention/purge behavior before persisting evidence; retain only structured evidence metadata, never the original credentials or provider payload. Enforce freshness thresholds and report missing/stale evidence as `unknown` or blocked rather than promoting configuration to verification. Keep the aggregate free of credentials and external payloads.

**Bot work:** Show the capability's state, evidence age, and required next verification step in the existing admin status view. Distinguish stale evidence from a failed check and from a check that was never run.

**Exit criteria:** Unit tests cover absent, stale, fresh, malformed-time, and configuration-only evidence; source allowlisting and retention/purge behavior are tested; serialized status remains bounded and cannot contain secrets or raw API responses.

**Dependency/gate:** Evidence model and status rendering can be built offline. Provider verification remains `unknown` until evidence is collected from the controlled staging workspace.

## Phase 13 — Exclusive-provider invariant tests

**Enhancement:** Prove that Speko exclusive mode never falls back to another provider.

**API work:** Add cross-layer tests for selected-provider changes, provider preflight failures, adapter timeouts, idempotency conflicts, and retry exhaustion. Assert that a Speko-exclusive request either stays on Speko or fails closed before any other voice adapter is invoked.

**Bot work:** Keep the provider snapshot bound through setup and submission. On a provider change, stop before POST and explain that setup must be restarted using the current provider; do not offer a switch-and-continue path.

**Exit criteria:** Fault-injection tests assert alternate-provider adapter invocation counts remain zero on every Speko-exclusive failure path and that no fresh key is generated for an uncertain attempt.

**Dependency/gate:** Offline tests with fake adapters. No provider switch or live call is part of this phase.

## Phase 14 — Idempotency race and uncertainty matrix

**Enhancement:** Close remaining duplicate-call paths across concurrency, storage failure, cancellation, and delayed replies.

**API work:** Exercise simultaneous same-key submissions, result-store failure after acceptance, request timeout before/after acceptance, stale reservation/lease behavior, and definite preflight rejection. Preserve one durable outcome and explicit `pending`, `completed`, or `failed` semantics; never treat unknown as safe to redial.

**Bot work:** Exercise duplicate callbacks, cancellation while the guard is persisting, delayed replies after the user leaves setup, and process restart with a pending attempt. Keep the saved support reference and attempt key stable and make reconciliation the only recovery path for unknown outcomes.

**Exit criteria:** Tests prove one provider submission at most per idempotency key; failed local guard persistence prevents POST; an uncertain attempt remains blocked after restart; and only a confirmed definite rejection releases the guard.

**Dependency/gate:** Offline concurrency/fault-injection tests. Any live fault injection requires a separate controlled staging plan and must avoid PSTN side effects unless separately approved.

## Phase 15 — Webhook inbox and dead-letter operator triage

**Enhancement:** Make webhook backlog and dead letters actionable without unsafe replay.

**API work:** Provide bounded admin diagnostics by support reference or event correlation, including status, age, attempts, safe error code, and whether retry/replay is eligible. Keep payloads private. Enforce state transitions server-side and reject replay for events whose outcome or event family cannot be proven replay-safe.

**Bot work:** Extend existing admin callback/status surfaces with event type, age, safe reason, support reference, and a precise action/result. Require an explicit admin confirmation for eligible replay; clearly label review-only or reconciliation-required records.

**Exit criteria:** Tests cover authorization, stale worker claims, duplicate events, retry eligibility, replay conflicts, and sensitive-data exclusion. Replaying a webhook never submits a new outbound call.

**Dependency/gate:** Local fake inbox tests are offline. Provider-specific replay semantics and staging fixtures must be verified per event family; one-shot human call-control events remain reconciliation-only unless documented otherwise.

## Phase 16 — Agent and version drift recovery

**Enhancement:** Keep agent selection and pinned versions valid through call setup and dispatch.

**API work:** Force-refresh agent/version metadata at the dispatch boundary and return stable, safe error codes for deleted, inaccessible, or stale selections. Do not infer disabled-agent behavior without provider evidence.

**Bot work:** On the exact stale-selection responses, offer one same-flow reselection, preserve the recipient, greeting, script, voice, and other call settings, then rerun preflight. Stop on any other failure and do not silently remove a version pin unless the operator explicitly chooses that action.

**Exit criteria:** Mocked tests cover deletion after selection, version drift, unavailable catalog, repeated stale result, and unrelated API failures; no test path produces a provider call during recovery.

**Dependency/gate:** Local recovery logic can use mocks. Provider semantics for disabled/inaccessible agents require authoritative staging evidence and remain unknown until checked.

## Phase 17 — Selected-agent tool readiness and simulation evidence

**Enhancement:** Distinguish callback configuration from actual selected-agent tool availability and simulation safety.

**API work:** If the installed Speko SDK/API documents a read-only way to inspect selected-agent tools and simulation mode, expose a bounded staging-only check and compare required tools against the agent catalog. If a capability is undocumented or unavailable, report `unknown`; do not invent an endpoint or invoke a side-effecting tool to test it.

**Bot work:** Show per-agent missing/unverified tools and simulation evidence age. Keep configuration-only callback readiness separate from callable and simulation-safe evidence; block evaluation confirmation when required evidence is absent.

**Exit criteria:** Fake-client tests cover missing tools, partial catalog, unavailable read-only capability, stale evidence, and secret redaction. Staging confirms only documented read-only checks; no side-effecting tool invocation is included.

**Dependency/gate:** Requires authoritative capability verification and staging credentials for reads. Evaluation and live agent mutation remain separately gated.

## Phase 18 — Inbound number-to-agent route verification

**Enhancement:** Verify that configured inbound numbers are assigned to the intended agent, rather than only checking local configuration.

**API work:** First confirm whether the installed provider SDK exposes an authoritative read-only route/number assignment check. If so, add it to staging preflight; if not, retain `unknown` and document the required manual provider-console check. Do not buy, import, assign, or modify a number.

**Bot work:** Show local mapping and provider assignment as separate fields with `verified`, `failed`, or `unknown` evidence. Fail closed on missing or mismatched assignment; never route to another provider as fallback.

**Exit criteria:** Tests cover matching, missing, mismatched, unsupported-read, and unavailable states; only authoritative staging evidence can produce `verified`.

**Dependency/gate:** Read-only staging access and documented provider behavior. Number mutation and real inbound PSTN scenarios are outside this phase.

## Phase 19 — Call-feature lifecycle acceptance

**Enhancement:** Verify AMD, IVR/DTMF, recording, transcription, and analysis independently rather than treating call completion as feature success.

**API work:** Complete the capability/state matrix with provider-specific supported, pending, successful, failed, timed-out, and unsupported states. Add sanitized staging fixtures for each event and ensure lifecycle ordering and replay converge without regressing terminal state.

**Bot work:** Present each enabled feature's actual result and next action in existing call details/status surfaces. Preserve absent values distinctly from zero and do not expose signed media URLs or transcript contents in admin readiness summaries.

**Exit criteria:** Offline fixtures cover every modeled state and out-of-order delivery; staging evidence is recorded for each enabled capability; unknown/unsupported states never display as successful.

**Dependency/gate:** Fixture tests are offline. Any scenario that places a real PSTN call or changes a live agent/number requires separate explicit approval.

## Phase 20 — Release, migration, and rollback gate

**Enhancement:** Provide an evidence-based release decision and recoverable rollout plan without performing production operations.

**API work:** Add report-only checks for required migrations, backward compatibility, rollback path, health/readiness, unresolved attempts, inbox backlog, stale evidence, and required capability evidence. The report must identify blockers and evidence age without executing migrations or exposing secrets/call content.

**Bot work:** Summarize go/no-go reasons and required staging evidence through existing admin/deployment confirmation flows. Require a separate explicit confirmation for any later production deployment, migration, rollback, or number/agent mutation.

**Exit criteria:** Tests prove missing/stale evidence and unresolved outcomes block release; reports are redacted and bounded; rollback/migration state is descriptive only; no production operation is triggered by status or confirmation rendering.

**Dependency/gate:** Local report checks are offline. Staging acceptance must precede a release recommendation; production deployment, rollback, and migration remain separate explicit approvals.

## Execution order

The existing foundation is `1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10`. The follow-on implementation order is `11 → 12 → 13 → 14 → 15 → 16 → 17 → 18 → 19 → 20`, with offline work and tests completed before staging checks where possible. Phases 11, 13–16, and the report-only parts of 12 and 20 can proceed offline. Phases 17–19 require documented provider capability and staging evidence; PSTN scenarios remain separately approved. Phases 1–10 and 17–20 must retain `unknown` for any capability lacking evidence. Production deployment, live mutations, migrations, and rollback are never implied by roadmap completion.
