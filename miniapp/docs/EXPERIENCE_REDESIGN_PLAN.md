# Mini App experience redesign plan

## Outcome

Make Voicednut feel like a polished voice-AI product for both customers and operators, while keeping their workflows distinct:

- **Customer workspace:** guided agent setup, clear configuration/version state, call review, and workspace administration.
- **Operator console:** operational readiness, incident response, call oversight, and guarded administrative actions.

The customer experience should be calm and task-oriented. The operator experience can be denser, but should prioritize the highest-risk operational signals and their next actions.

## Current product boundaries

The redesign must reflect what the service actually supports:

- Customer agents currently configure a name, description, system prompt, and first message.
- The current customer editor has no structured workflow graph, model/voice catalog, or browser simulation; do not make those appear configurable until the matching API and runtime behavior exist.
- Saving a revision and marking it published records workspace state; it does **not** deploy an agent or enable live calls.
- The staging test-call control submits a real call to an operator-approved destination. It is not a browser simulation or a free preview.
- The member flow adds an already-registered account. It is not an email invitation workflow.
- Customer call history has list, call detail, transcript, and recording-metadata APIs. Available recording data is metadata only; do not imply that audio playback or a downloadable recording URL is available.
- Usage values are aggregate totals today. Do not display date-filtered charts until the API supports correctly scoped time-series queries.
- Customer call detail does not currently promise searchable execution logs, per-call cost, latency breakdowns, or a quality evaluation. Show these only when the API returns verified, tenant-scoped evidence.
- There is no customer-facing web-call simulator or saved evaluation-suite API. The staging control is a real telephony action, not an alternative test mode.
- API authorization remains authoritative. Hiding an action in the UI is not a substitute for server-side role and tenant checks.

## Phases

### Phase 0 — Experience foundations (start now)

**Scope**

- Add a small, customer-scoped visual token layer that uses Telegram theme values with accessible browser fallbacks.
- Respect dynamic viewport sizing and Telegram safe-area insets.
- Standardize text, surfaces, borders, semantic status colors, and visible keyboard focus.
- Define reusable patterns for page titles, primary/secondary actions, badges, inline validation, empty states, loading skeletons, and confirmation dialogs.
- Establish a consistent responsive content grid and spacing scale: comfortable, focused layouts for customer tasks and denser but scannable tables for operators.
- Keep date/time presentation consistent and explicit about the viewer's locale/time zone; never imply freshness when data is stale or unavailable.
- Use motion only to communicate state changes; honor reduced-motion preferences and avoid animated counters that imply live data.
- Preserve the distinct operator-console visual language while reusing compatible primitives where it reduces inconsistency.

**Acceptance**

- Customer login, registration, recovery, and workspace retain their current behavior.
- Customer surfaces remain legible in Telegram light and dark themes and when Telegram theme variables are unavailable.
- Layout works at narrow phone widths and does not overlap device safe areas.
- Focus remains visible on links, buttons, inputs, and selects.

### Phase 1 — Customer information architecture

**Scope**

- Separate `/customer` into a customer shell and route-driven screens: **Overview**, **Agents**, **Calls**, and **Workspace settings**.
- Keep login, registration, email verification, forgot-password, and reset-password routes intact.
- Provide compact mobile navigation and a wider-screen navigation treatment without adding Telegram slash commands.
- Put workspace selection and role context in the shell. Put profile and member list under settings.
- Keep the active workspace and role visible in the shell at desktop widths; make switching workspaces an intentional, clearly labeled action rather than a hidden menu item.
- Load each screen's data deliberately instead of requiring every customer dataset for every workspace view.
- Make Overview state-driven: show the next useful action for a new workspace, agent setup progress when configuration exists, and recent call activity when calls exist.
- Add a dismissible/resumable setup checklist derived from real workspace state (for example, create an agent, save a revision, review it); label workspace publishing accurately and never present setup completion as production readiness.
- Give each Overview panel a clear action and useful empty state; avoid generic welcome cards and duplicate metrics that do not help the next task.
- Let users resume recently viewed agents or calls when server data supports those deep links; show when information was last refreshed.
- Add section links that survive direct loads and back/forward navigation; use URL state for filters and selected records when those features are available.
- Design a global quick-search interaction (including keyboard access on desktop), but expose only search categories backed by tenant-scoped server search.
- Keep mobile navigation thumb-reachable without letting fixed navigation obscure content or Telegram safe areas.

**Acceptance**

- Existing customer routes and recovery links continue to work.
- Direct navigation and browser back/forward work for each customer section.
- Role-specific affordances are clear, while API authorization remains the source of truth.
- Empty, loading, retry, and error states are explicit on each screen.
- Search results and shared links never cross the active workspace boundary; prompt/transcript full-text search stays disabled until its privacy and authorization policy is defined.
- A new customer can identify the next supported setup action without mistaking workspace state for a deployed/live agent.

### Phase 2 — Agent Studio

**Scope**

- Create an agent list with useful status, last-updated, and revision context.
- Give each agent a stable detail hub with a clear title/status header and predictable sections for Overview, Configuration, Versions, and Calls; add Evaluation or Monitoring only when those capabilities exist.
- Move create/edit into a focused editor with clear sections for identity, instructions, and first spoken message.
- Present safe starter templates as a small, task-based gallery with intended use and a short preview; applying one must preserve current work or ask before replacing it, and templates remain local presets using only fields the customer API accepts.
- Group the editor around a caller goal, instructions, and opening line; explain voice-specific prompt practices with examples rather than presenting a blank oversized textarea.
- Keep the default editor focused on the fields most customers can safely change. If the API later exposes more configuration, separate core conversation setup from an explicitly labeled Advanced section and explain defaults before exposing technical controls.
- If model or voice selection becomes supported, show only compatible options with language/capability details and an audible preview where available; attach performance claims to a dated, explainable measurement and show "not measured" rather than filling gaps with estimates.
- Include a short, non-scoring authoring checklist for goal, audience/context, opening, turn-taking, and fallback/escalation instructions. Treat it as guidance, not an AI quality score or a substitute for testing.
- Show character and UTF-8 byte limits as users type, preserve edits on errors, and warn before navigating away from unsaved changes.
- Keep saves explicit: the current API persists immutable revisions, so do not autosave each field change and accidentally create a revision on every edit.
- Present saved revision, workspace-published revision, and unpublished changes as distinct states.
- Add a focused review step that compares the current saved configuration with the workspace-published snapshot before marking a revision published.
- Make revision review a readable field-level before/after diff, with unchanged fields collapsed and a clear statement of which revision will become workspace-published.
- If revision metadata supports it, let the author add a concise change note and show who saved/published and when; do not imply these audit fields exist until the API returns them.
- Keep any future production release action separate from workspace publishing, with explicit target environment, impact, and rollback path backed by server capabilities.
- Keep revision history, comparison, and restore discoverable, with confirmation for restore/archive actions.
- State beside the action that workspace publishing does not deploy to live calls.
- Keep the staging call action visually separate and gated; explain that it places a real call and may incur charges.
- Do not add a "Talk", "Preview call", or simulation pass/fail badge until a non-telephony test runner is implemented and its results are persisted.
- When a test runner exists, give Evaluation its own workspace rather than mixing simulated runs into call history: scenario library, run history, revision pinned per run, case-level result, and inspectable evidence for each check.
- Label exact/rule checks separately from AI-judged/advisory checks. Keep inconclusive or incomplete runs distinct from pass/fail; only explicit, owner-controlled deterministic gates may block a release, and never apply AI-generated prompt edits automatically.
- If browser simulation becomes available, use a clearly labeled preview panel that states whether it is running an unsaved draft or a saved revision; sample variables must stay preview-only.
- If a structured workflow API is introduced, offer it as a guided alternative to long-form prompts: named steps, typed caller answers, explicit branches, and interruption paths. Do not draw a flow canvas over today's prompt-only contract.
- For a future workflow canvas, provide an equivalent keyboard-accessible step outline, show branch labels and global interruption paths, and flag unreachable or unconnected steps before save.

**Acceptance**

- No new provider, voice, tool, integration, or deployment control is shown unless the server contract explicitly supports it.
- Publishing and restore confirmation text accurately reflects server behavior.
- Validation errors are attached to relevant fields and do not discard entered content.
- Owners and members see appropriate actions, with server-side authorization unchanged.
- A saved revision cannot be mistaken for a live deployment, and restore creates a new revision without erasing history.
- Starter templates remain editable customer text presets; they do not smuggle provider, voice, or integration configuration into API payloads.
- Authoring guidance does not display a pass/fail score or claim that a prompt was executed.
- Every evaluation run identifies the exact agent revision and test inputs; test results cannot be mistaken for production call records.

### Phase 3 — Call review and trustworthy analytics

**Scope**

- Build a call-history table/list with status, direction, agent, date, and duration.
- Add call detail navigation for available summary, transcript, and recording metadata.
- Use a focused detail view with a summary header, transcript timeline, agent/revision context, and explicit data-availability states.
- On desktop, keep list context available while opening a call detail panel; on mobile, use a full-screen detail route with a clear return to the exact filtered list.
- Keep summary, transcript, and available analysis as explicit sections; place copy-ID and other low-risk utilities away from destructive or real-call actions.
- Add search, date/status/agent/revision/outcome filters, pagination, or sorting only with bounded, tenant-scoped API support.
- Keep filters in the URL when supported so an operator/customer can refresh or share the same authorized view.
- Translate known backend statuses and end reasons into concise, plain-language labels; retain the raw value in authorized details when its meaning is unknown instead of guessing.
- Start analytics with a small number of decision-oriented views (for example, call volume and outcome) before offering custom dashboards; allow comparisons only when the metric definition and data coverage are stable.
- Make table density, visible columns, and result count predictable; any saved views must be scoped to the current workspace and must not persist sensitive search terms.
- Mask phone numbers by default where practical; any reveal action must follow the server's role policy and must not be stored in shared URLs.
- If API support is needed, extend existing customer endpoints with bounded filters and stable pagination rather than adding a parallel reporting system.
- Keep aggregate metrics clearly labeled. For future charts, define the date range/time zone, denominator, missing-data behavior, and agent/revision breakdown in the API contract first.
- Add cost, latency, success-rate, and disconnection-reason reporting only after the backend has reliable per-call evidence and tenant-scoped aggregate endpoints.
- Offer selection/export only after the data scope, PII handling, and authorization behavior are explicitly defined.
- Distinguish an agent mistake from a system/provider failure and a correctly handled outcome such as no answer or voicemail; define the outcome taxonomy and denominator in the API before presenting a single "success rate".
- If quality checks become available, label deterministic call-record facts separately from AI-judged results, expose "not applicable"/indeterminate states, and make advisory scores visibly different from policy-blocking checks.
- Keep simulation/evaluation runs out of production call-volume, cost, and success metrics unless a chart explicitly reports them as a separate cohort.
- When repeated failures can be reliably classified, group them into trendable issues and link each issue to representative calls; allow "create regression test" only after saved test cases and a safe runner exist.
- If issue grouping is added, make an issue page answer what failed, how often, when last seen, and which calls support that classification; provide a direct route back to the affected agent/revision and a next step only when supported.
- Add customer-visible retention and recording controls only when the service exposes enforceable settings and clearly defined retention/deletion behavior.

**Acceptance**

- A customer can open a call and understand its outcome without exposing another workspace's records.
- Transcript content and any later audio access follow existing privacy and authorization policy.
- No fake recording playback, filtering, or analytics values are presented.
- Large call histories remain usable on mobile and do not require loading all records at once.
- A missing summary, transcript, recording, cost, or latency value is labeled unavailable/not captured rather than rendered as zero or a successful result.
- Transcript content is not sent to analytics or search services implicitly; search/export requires an explicit product and privacy decision.
- Test runs and production calls are visibly separate, and each metric states its population, source, and evaluation method.
- Repeated failures are not presented as a common root cause unless the classification is supported by evidence and can be inspected.
- Opening and closing call details preserves the user's filters, sort order, page, and scroll position where the platform supports it.

### Phase 4 — Operator operations console

**Scope**

- Keep the existing admin module routes and command parity contracts.
- Make the home/operations view answer: what needs attention, what is healthy, and what safe action is available?
- Prioritize provider readiness, current incidents, call status/reconciliation, and actionable recent failures.
- Group navigation by operator intent: **Monitor**, **Investigate**, **Configure**, and **Govern**; retain the existing command and module routes underneath those entry points.
- Give each alert a severity, affected resource, evidence timestamp, concise impact, and next safe action; distinguish a recommendation from an action already applied.
- Add cross-module quick search for agent/call/incident IDs only when the API enforces admin permissions and redacts sensitive fields.
- Show provider health, cost, latency, or live-call telemetry with source and observed time. Keep "configured" separate from "verified healthy".
- Make the operations landing page a triage queue: sort actionable items by severity and recency, group repeats, show evidence freshness, and offer a safe detail-first next step rather than a wall of status cards.
- Separate organization-wide health from agent-level monitoring: the former prioritizes incidents and provider status, while the latter explains one agent's outcomes and representative calls.
- Give trend cards a direct drill-down into the exact filtered calls or issues behind the number; never use a decorative chart without a defined time window and source data.
- Provide refresh/polling behavior that is visible and bounded; show last-updated time and a stale state rather than silently presenting old data as current.
- Add alert rules, acknowledgements, escalation, and delivery tests only when there are supported metrics, notification endpoints, anti-noise controls, and a server-side audit trail.
- Provide live-call monitoring or supervisor controls only if a real-time feed and server-enforced call-management permissions exist; distinguish an active call from a stale last-known record.
- Add a recent administrative activity feed only when actor, action, target, time, and result are captured by an authorized audit API.
- Surface data-retention, recording, and transcript policies in a dedicated governance area when those controls exist; state the current policy and scope instead of implying a toggle that the service cannot enforce.
- Move detailed diagnostics into their focused modules; retain provenance/freshness labels and bounded error details.
- Require existing capability checks, confirmations, and safe handling for every administrative mutation.
- Keep destructive, irreversible, and real-call actions visually distinct; state the target and consequence in a confirmation dialog.

**Acceptance**

- Operators can reach health, incidents, call review, and configuration without losing existing module capabilities.
- Status indicators distinguish configured, observed, degraded, and unknown rather than implying unverified health.
- Credentials, raw provider payloads, private customer prompts, and sensitive call data are not exposed in summary surfaces.
- Existing Telegram command routes and access control behavior remain unchanged.
- Operators can move from a dashboard alert to the exact authorized call, incident, or provider detail without losing the originating filter/context.
- Every high-severity state identifies its data source and freshness; stale or missing telemetry is never styled as healthy.
- Any alert acknowledgement or operational mutation has a clear outcome and server-recorded actor/target when audit support exists.
- Live-call transcript/audio access and any take-over/end action are absent unless the backend exposes them with explicit authorization and audited action semantics.
- Governance surfaces show the effective policy and its scope, not just a user preference that is not enforced by the service.

### Phase 5 — Quality, accessibility, and release review

**Scope**

- Test both surfaces on narrow Telegram webviews and desktop widths, in light/dark themes, and with keyboard navigation.
- Verify loading, empty, expired-session, forbidden-action, network-failure, and retry states.
- Validate screen-reader landmarks, visible focus, contrast, reduced motion, sensible touch targets, and safe-area behavior at phone and tablet widths.
- Test large text, long agent names/prompts, long call summaries, missing telemetry, and stale/degraded data states.
- Add focused tests for route guards and any new UI/API contract behavior.
- Validate URL filters, list/detail deep links, pagination boundaries, permission changes, and search result scoping.
- Run task-based usability checks for first-time workspace setup, editing/reviewing a revision, and finding a failed call; capture completion blockers rather than relying only on visual preference.
- Check that dense operator tables remain scannable at narrow widths and that every mobile action remains reachable without horizontal page overflow.
- Run Mini App production validation and relevant API tests after the other active worktree changes are integrated.
- Complete any email or call acceptance testing only in approved non-production environments with explicitly approved test accounts/numbers.

**Acceptance**

- No misleading promises about invitations, browser simulations, live deployment, recording playback, or unavailable analytics.
- No regression to Mini App command parity, customer tenant isolation, operator access controls, or staging safeguards.
- Release checks and remaining operational gates are documented before broad registration or real call capability is enabled.
- No evaluation score, cost estimate, success rate, or time-series chart is presented without a defined source, formula, time range, and empty-data behavior.

## 15 additional frontend refinements

These are additive screen-level details mapped to the phases above; they do not introduce new backend capabilities.

1. **Phase 0 — Specify a control-state matrix.** Define default, hover, pressed, focused, disabled, loading, success, and error appearances for buttons, fields, menus, and tabs. A pending action must not look merely disabled, and state must not be conveyed by color alone.
2. **Phase 0 — Standardize iconography.** Use one consistent icon family and stroke weight. Give unfamiliar or icon-only actions a visible label or accessible name; do not use emoji as navigation or status icons.
3. **Phase 0 — Establish a readable type scale.** Separate page title, section title, field label, supporting text, and dense metadata. Use tabular numerals for comparable metrics and comfortable line lengths for prompts and transcripts.
4. **Phase 0 — Make status badges self-explanatory.** Pair semantic text with color and, where useful, an icon; keep contrast sufficient in both Telegram themes and distinguish unknown from healthy.
5. **Phase 1 — Add location breadcrumbs to nested screens.** Show a concise path such as Workspace → Agent → Configuration, with working parent links and a clear back-to-results action on call details.
6. **Phase 1 — Manage keyboard focus on navigation.** After a route change, move focus to the main heading; after a dialog closes, return focus to its opener. Keep focus visible while using the search palette and menus.
7. **Phase 1 — Protect workspace switching.** Show the active workspace name in the switcher and confirm navigation away from unsaved work before changing tenants; never carry a pending action or selected record into a different workspace.
8. **Phase 2 — Add a form-level validation summary when multiple fields fail.** Keep inline messages, link each summary item to its field, and move focus to the summary after a failed submit without clearing entered values.
9. **Phase 2 — Make revision history scannable as a timeline.** Group revisions by agent and show only server-returned author, time, publication state, and change note; let users jump from a timeline item to its diff.
10. **Phase 3 — Offer compact and comfortable table density on desktop.** Keep the preference local to the user, preserve adequate row targets, and automatically use the readable layout on narrow screens.
11. **Phase 3 — Use an accessible mobile filter sheet.** Group related filters, show the selected-filter count, and provide explicit Apply and Clear actions; commit URL state only after Apply and only for supported filters.
12. **Phase 3 — Make transcripts easy to scan.** Visually distinguish caller and agent turns, keep timestamps and speaker labels available, and render system/tool events as separate labeled entries only when the API provides them.
13. **Phase 3 — Annotate every analytics chart.** Tooltips and captions should state units, time bucket, denominator or aggregation, comparison period, source, and freshness; show an explicit no-data state instead of an empty chart.
14. **Phase 4 — Add contextual help and issue reporting.** Offer a non-blocking help panel from complex admin screens. If reporting an issue, preview and redact the diagnostic context before submission; never attach prompts, transcripts, credentials, or phone numbers by default.
15. **Phase 5 — Include browser zoom and contrast checks in visual QA.** Verify 200% zoom, text resizing, keyboard-only navigation, and high-contrast settings without clipped dialogs, hidden controls, or horizontal page overflow.

## Capability-gated product extensions

These are high-value follow-on refinements, not UI-only work. Keep them out of the customer navigation until their service contracts and operational controls exist.

| Extension | Product value | Required backend/product work | Safe interim behavior |
| --- | --- | --- | --- |
| Agent simulation and evaluation suites | Let teams check full conversations and edge cases before deployment; turn a failed call into a repeatable regression test. | A saved-test-case API, isolated simulation runner, controlled tool mocks, revision-pinned runs, case-level evidence, deterministic/advisory result types, explicit release-gate policy, rate/cost limits, and retention policy. | Do not label a real staging call as a simulation. Keep staging calls clearly labeled and operator-gated. |
| Structured conversation workflows | Make repeatable call agendas, typed answer capture, branches, and interruption handling easier to reason about than one large prompt. | A versioned workflow graph schema, typed slot/output contract, branch/interrupt semantics, validation, migration behavior, editor/API parity, and a keyboard-accessible alternative to canvas editing. | Keep the editor prompt-based; do not imply that UI steps or branches affect runtime behavior. |
| Model and voice catalog | Help customers choose an agent configuration based on language fit, voice quality, latency, and cost rather than opaque provider IDs. | Server-owned compatible catalog, supported-language/capability metadata, safe audio previews, selectable API fields, and benchmark methodology/source/date for any comparative claim. | Keep model/voice controls hidden unless supported; never present stale prices, unverified rankings, or fabricated previews. |
| Workspace global search | Quickly find agents and calls by name, ID, or approved fields. | Permission-aware tenant-scoped search API, bounded query/pagination, PII policy, and documented indexed fields/retention. | Search in the current visible list only; do not search prompt or transcript bodies. |
| Analytics and cost/latency insights | Compare call outcomes, revisions, spend, and responsiveness over time. | Normalized outcome/disconnection data, source-verified cost and latency, time-zone-aware aggregate queries, and documented denominators. | Continue showing honest all-time aggregates and "not available" where measurements are absent. |
| Failure trends and regression links | Help teams see recurring failure modes and verify a fix against real examples. | Evidence-backed failure classification, issue grouping/trend API, links to authorized calls and revisions, plus the evaluation-suite contract above. | Show individual call records without claiming a shared root cause or offering a nonfunctional "make test" action. |
| Recording and execution diagnostics | Help authorized operators investigate difficult calls. | Tenant/role-checked short-lived recording access, retention controls, safe log redaction, and audited access. | Show the current recording metadata only; never fabricate playback or expose provider URLs. |
| Live-call supervision | Help authorized operators spot stalled calls and intervene safely. | Authenticated real-time event stream, explicit call-management permissions, PII/raw-data policy, operator action audit, and reliable stale/disconnect handling. | Do not imply live monitoring from periodic call-history data; keep real-call controls separately gated. |
| Alerting and incident workflows | Notify teams about sustained failures or budget/quality thresholds without constant dashboard watching. | Supported aggregate metrics, threshold/window configuration, notification delivery and testing, deduplication/cooldowns, ownership, and an audit trail. | Show only observable current health; do not generate simulated alerts or send notifications. |
| Production promotion and rollout | Move from reviewed configuration to controlled live deployment with an intentional rollback path. | Environment/deployment model, immutable artifact references, server-side publish/promote/rollback operations, impact preview, and rollout telemetry. | Keep workspace revision publishing clearly non-production; do not add a "Go live" control. |
| Administrative audit history | Build trust and help teams understand who changed what and when. | Server-captured actor, action, target, timestamp, outcome, retention, and permission-scoped audit query. | Do not infer actors or reconstruct audit events from browser activity. |
| Data governance controls | Let workspace owners understand and manage transcript, recording, and sensitive-input retention. | Explicit data policy, enforceable retention/deletion controls, role checks, audit events, and clear handling of deletion/legal holds. | Display only verified policy information; do not offer local-only switches that imply server-side deletion. |
| Member invitations | Onboard teammates without requiring them to register first. | Invitation creation/acceptance, expiry, resend/revoke, email-delivery behavior, and audit trail. | Explain that only existing registered accounts can currently be added. |

## Initial implementation order

1. Complete Phase 0 visual and viewport foundations.
2. Implement the customer shell and section routes (Phase 1).
3. Build Agent Studio and call review as separate customer workflows (Phases 2–3).
4. Refine the operator overview without replacing established admin modules (Phase 4).
5. Run the integrated accessibility, contract, and release checks (Phase 5).

## Reference patterns

These are workflow references, not UI specifications to copy:

- [Vapi assistant quickstart](https://docs.vapi.ai/assistants/quickstart): create/configure, connect, test, then inspect calls.
- [Vapi assistant versioning](https://docs.vapi.ai/assistants/versioning/versioning-assistants): explicit draft/published versions, review, history, and restore.
- [Retell quickstart](https://docs.retellai.com/get-started/quick-start): templates and draft testing before phone deployment.
- [Retell test and improve](https://docs.retellai.com/conductor/test-and-improve): simulation-based iteration before using changes with customers; Voicednut would need new simulation capability before offering this.
- [Retell call and chat history](https://docs.retellai.com/conductor/call-and-chat-history): investigate conversations from filtered history and inspect evidence.
- [Retell global search](https://docs.retellai.com/get-started/global-search): keyboard-accessible search across agents and calls, with results scoped to workspace permissions.
- [Retell session history](https://docs.retellai.com/features/session-history): filterable tables, detailed call views, version context, and explicit artifact availability.
- [Retell analytics dashboard](https://docs.retellai.com/features/analytics-dashboard): date ranges, breakdowns, cost/latency/outcome metrics, and comparison patterns to adopt only when Voicednut has reliable backing data.
- [Retell live monitoring](https://docs.retellai.com/features/live-monitoring): separate active-call supervision from post-call review, with role and raw-data restrictions around sensitive live content.
- [Retell alert rules](https://docs.retellai.com/features/alerting-overview): metric thresholds, evaluation windows, filters, and notification channels; a useful pattern only after Voicednut has reliable metrics and delivery controls.
- [Speko workflow builder](https://speko.com/voice-agent-workflow-builder): named call steps, typed answer slots, branches, and interruption paths; treat as a future structured-agent model, not as current Voicednut capability.
- [Speko voice agent testing](https://speko.com/voice-agent-testing): generated scenarios, difficult caller personas, rule checks versus advisory AI-judged checks, and separate phone-call tests.
- [Speko voice agent monitoring](https://speko.com/voice-agent-monitoring): separates production-call outcomes from test runs, groups recurring failures, and links failed calls back to regression tests.
- [Speko Evaluation UI documentation](https://docs.speko.ai/agents/testing.md): case library, caller personas, run states, per-check evidence, and explicit handling of blocking rule checks versus advisory AI judging.
- [Speko Monitoring UI documentation](https://docs.speko.ai/agents/monitoring.md): agent health, issue trends, recent calls, and separation of test traffic from production monitoring.
- [Speko workflow documentation](https://docs.speko.ai/concepts/workflows.md): a graph-based call-flow model with typed slots, explicit branches, and global interruption paths.
- [Speko voice AI models and benchmarks](https://speko.com/models): a useful transparency pattern for measured versus unmeasured data, sources, methodology, and measurement dates; do not copy provider rankings without an equivalent Voicednut benchmark.
- [Cartesia Managed Agents](https://docs.cartesia.ai/agents/introduction.md): a focused create/configure/preview/publish flow with templates, browser preview, and version history.
- [Cartesia agent configuration](https://docs.cartesia.ai/agents/configuration.md): keeps core instructions and introduction distinct from advanced audio/turn settings, with sample variables scoped to preview.
- [Cartesia evaluation metrics](https://docs.cartesia.ai/line/evaluations/metrics.md): separates built-in runtime-health measurements from custom judge metrics and makes metric assignment/results explicit.
- [Vapi call logs](https://docs.vapi.ai/observability/logs/call-logs): a per-call investigation model spanning transcripts, logs, analysis, cost, and latency when those artifacts are configured and available.
- [Vapi path to production](https://docs.vapi.ai/quickstart/path-to-production): separates assistant building, testing, publishing, go-live, monitoring, and iteration into explicit gates.
- [Vapi traffic splitting](https://docs.vapi.ai/assistants/versioning/traffic-splitting): canary rollout and rollback patterns; applicable only after Voicednut has a real deployment/version-routing service.
- [ElevenLabs agent testing](https://elevenlabs.io/docs/eleven-agents/customization/agent-testing): saved simulation, next-reply, and tool-call tests; use as a future capability benchmark, not as a claim about current Voicednut support.
- [ElevenLabs Operate](https://elevenlabs.io/docs/eleven-agents/operate/overview): connect production monitoring, evaluation, analytics, and optimization.
