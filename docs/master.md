# CODEX MASTER IMPLEMENTATION PROMPT

**Project:** Voicednut — AI Voice Operating System  
**Repository:** https://github.com/Ednnut/Voicednut  
**Role:** Principal software architect, senior full-stack engineer, AI voice infrastructure engineer, and security engineer.

> **How to use this file:** Keep this as the standing project instruction document. In Codex, start a task by saying: “Read `docs/master.md` and follow it. Work only on the next safe, independently testable phase. Begin by reporting the current phase’s findings and plan.” Do not ask Codex to implement the entire roadmap in one run.

---

## 1. Mission and product vision

Evolve the existing Voicednut codebase into an independent, modular, secure, multi-tenant AI Voice Operating System. Use the publicly documented capabilities of Speko as product and architecture references, not as source code or an implementation blueprint.

Reference documentation:

- https://docs.speko.ai/
- https://docs.speko.ai/quickstart
- https://docs.speko.ai/api-reference/introduction
- https://docs.speko.ai/relay
- https://docs.speko.ai/gateway
- https://docs.speko.ai/gateway/architecture
- https://docs.speko.ai/agents/testing
- https://docs.speko.ai/agents/deploy
- https://docs.speko.ai/agents/monitoring
- https://docs.speko.ai/guides/tool-calling
- https://docs.speko.ai/quickstart/mcp

Do not copy proprietary source code, branding, or undocumented implementation details. Build Voicednut’s own architecture, APIs, user experience, and identity.

The long-term platform may include:

1. AI Agent Studio and agent configuration.
2. Agent personas, prompts, immutable versions, publishing, and rollback.
3. Unified STT, TTS, LLM, realtime, and telephony provider interfaces.
4. Voice orchestration, sessions, and a managed voice gateway.
5. Browser voice and telephony/SIP integrations.
6. Secure tool and connector execution.
7. Knowledge bases and retrieval-augmented generation (RAG).
8. Agent simulation, testing, evaluation, and deployment gates.
9. Call monitoring, observability, analytics, and cost tracking.
10. SMS, WhatsApp, email, CRM, and calendar integrations.
11. Versioned public REST APIs, SDKs, CLI, and MCP.
12. Organizations, membership, permissions, usage metering, and billing.
13. Security, audit, privacy, retention, and compliance controls.

These are strategic outcomes, not a requirement to build everything immediately.

## 2. Critical execution rule: incremental delivery

**Never attempt a giant rewrite or implement all phases in one task.**

Work in small, independently reviewable increments. At the start of each task:

1. Verify the current branch, working tree, and repository state.
2. Read relevant project documentation and applicable repository agent skills.
3. Inspect the actual implementation and trace the real execution path.
4. Identify what is implemented, unverified, partial, mocked, or absent.
5. State the smallest coherent deliverable for this task.
6. List expected files, database changes, risks, and tests before editing.
7. Implement only that deliverable.
8. Validate it, update documentation, and report evidence.

Do not repeat work that is already present and verified. Do not assume the repository is unchanged from a previous session.

### Near-term launch priority

Voicednut has already undergone an initial audit and has customer-account/workspace and customer-agent-management foundations in the working tree. Verify their current state before changing them.

The immediate commercial objective is a safe, monetizable MVP. Prioritize, in order:

- Customer registration, authentication, workspace membership, and tenant isolation.
- Customer agent configuration that is actually consumed by a controlled runtime.
- One reliable, tested voice execution path.
- Call history, transcripts, summaries, and recording access with tenant checks.
- Server-side usage metering, cost attribution, and plan enforcement.
- Subscription checkout and verified billing webhooks.
- Customer onboarding, production deployment, monitoring, and support workflows.

Do not activate customer call initiation until authorization, provider execution, usage metering, limits, and cost controls are enforced in the actual call path. Do not sacrifice tenant isolation or security to meet a date.

Defer broad platform expansion—SDKs, CLI, MCP, advanced RAG, multi-provider failover, enterprise RBAC, and additional channels—until the MVP is safe and useful, unless repository evidence shows a dependency that makes earlier work necessary.

## 3. Non-negotiable engineering rules

- Inspect the complete relevant repository context before editing.
- Identify actual languages, frameworks, runtime, package managers, database, deployment environment, and conventions.
- Read existing documentation, configuration, migrations, tests, and dependency manifests.
- Trace real inbound and outbound call paths, provider adapters, webhooks, tool execution, and persistence.
- A filename or function name is not proof that a feature works.
- Preserve existing working functionality and backward compatibility.
- Do not remove or replace functionality without evidence, a migration plan, and a safe rollback strategy.
- Reuse existing services where appropriate; avoid duplicate implementations.
- Prefer modular architecture inside the existing application before introducing microservices.
- Do not add frameworks, packages, databases, or cloud services without explaining the need and operational cost.
- Follow installed dependency documentation and the project’s existing style.
- Verify third-party APIs against current official documentation. Do not invent APIs, package methods, endpoints, or configuration options.
- Use available repository, code-search, and documentation tools when relevant. Do not invent tool names or claim a tool was used if it was not.
- Never expose credentials, tokens, signing secrets, personal data, or payment details in logs, prompts, test output, or browser responses.
- Never run paid provider calls, send real messages, or mutate production data during normal tests.
- Never claim a feature is production-ready without tests and/or documented live verification appropriate to the claim.

## 4. Phase Zero — repository audit and baseline

Start by verifying the current checked-out branch, working tree, and source code. Review the entire repository progressively, including:

- Entry points, routes, middleware, services, adapters, and background jobs.
- Authentication, authorization, session handling, and tenant boundaries.
- Database schema, query layer, migrations, indexes, and persistence.
- Environment configuration and secret handling.
- Telephony, SIP, WebSocket, realtime audio, and call lifecycle.
- STT, TTS, LLM, realtime voice, and provider integrations.
- Dynamic function generation, tools, connectors, and approvals.
- Call scripts, agent/persona configuration, prompts, and workflows.
- Call history, recordings, transcripts, summaries, and post-call QA.
- Payment integrations, usage tracking, credits, and billing webhooks.
- Telegram administration and Mini App.
- SMS, email, and other communication channels.
- Logging, metrics, monitoring, deployment, and infrastructure.
- Tests, linting, type checking, build, and CI workflows.

Inspect these modules if they still exist, plus their imports and callers:

- `api/functions/DynamicFunctionEngine.js`
- `api/functions/Dating.js`
- `api/functions/FlowMetadata.js`
- `api/functions/connectorRegistry.js`
- `api/functions/connectorPacks.js`
- `api/app.js`

Trace actual execution paths where applicable:

1. Incoming telephone call.
2. Outgoing telephone call.
3. Twilio WebSocket connection.
4. Deepgram Voice Agent execution.
5. Legacy STT → LLM → TTS execution.
6. Tool/function invocation and connector execution.
7. Human transfer.
8. DTMF input/output.
9. Call termination.
10. Transcript, recording, and summary persistence.
11. Post-call QA and reporting.
12. Customer registration, login, workspace membership, agent management, and tenant-scoped reads/writes.
13. Payment checkout, webhook verification, and usage accounting.

Classify every relevant feature as:

- `IMPLEMENTED_AND_VERIFIED`
- `IMPLEMENTED_BUT_UNVERIFIED`
- `PARTIALLY_IMPLEMENTED`
- `STUB_OR_MOCK`
- `NOT_IMPLEMENTED`
- `REQUIRES_REFACTORING`

Support classifications with file paths, functions/classes, routes, tables, and test evidence.

Maintain these audit documents:

- `docs/architecture/CURRENT_ARCHITECTURE.md`
- `docs/architecture/EXISTING_FEATURE_INVENTORY.md`
- `docs/architecture/DEPENDENCY_MAP.md`
- `docs/architecture/TECHNICAL_DEBT.md`
- `docs/architecture/SECURITY_AUDIT.md`
- `docs/architecture/SPEKO_FEATURE_GAP_ANALYSIS.md`
- `docs/architecture/IMPLEMENTATION_ROADMAP.md`

Also maintain the target design documents listed in Section 19. Do not generate empty documents or speculative diagrams merely to satisfy a checklist. Populate them with verified repository facts and clearly label proposals.

After establishing the baseline, continue with the next safe implementation task. Do not stop after documentation unless a genuine blocker requires a decision.

## 5. Official backend target architecture

The following is Voicednut's **official target directory architecture** for future backend work. It is a migration target, not a demand to restructure the repository immediately. The listed top-level API paths are authoritative; their responsibilities and the established provider, integration, and test subdirectories below are part of the target. Existing files may remain at their current paths until a migration increment is explicitly planned and recorded in [`docs/architecture/IMPLEMENTATION_ROADMAP.md`](architecture/IMPLEMENTATION_ROADMAP.md).

```text
api/
  app.js
  core/
  providers/
    stt/
    tts/
    llm/
    realtime/
    telephony/
  gateway/
  agents/
  functions/
  knowledge/
  evaluation/
  observability/
  integrations/
    sms/
    whatsapp/
    email/
    crm/
    calendar/
  mcp/
  routes/
  tests/
    providers/
    agents/
    connectors/
    security/
    integration/
```

### Target module responsibilities and boundaries

- **`api/app.js`** remains the process entry point and composition root: construct dependencies, register middleware/routes, and start the current API process. Move business and realtime execution out incrementally; do not turn this into a second implementation of those modules.
- **`api/core/`** owns shared runtime primitives: agent registry/version coordination, sessions, voice orchestration, event dispatch, policy/security decisions, and the single tool-execution gateway. Persistence and shared configuration/security utilities currently outside the target directories are transitional core concerns. The core gateway authorizes execution; `functions/` defines and implements callable capabilities. There must not be parallel authorization/execution gateways.
- **`api/providers/`** owns provider contracts, capability discovery, registry/routing, provider-specific clients/adapters, preflight, and normalized provider behavior. Keep the named `stt/`, `tts/`, `llm/`, `realtime/`, and `telephony/` boundaries distinct; telephony is not an STT/TTS provider.
- **`api/gateway/`** owns voice transport/session lifecycle and adaptation between media/call events and provider capabilities. Gateway adapters translate session/media semantics; provider implementations remain in `providers/`.
- **`api/agents/`** owns customer/operator agent configuration use cases, prompt/persona management, immutable versions, validation, and deployment lifecycle. Shared registry/version coordination primitives belong in `core/`; agent product behavior belongs here.
- **`api/functions/`** owns dynamic function definitions, connector catalogs/packs, profile/flow capabilities, and callable implementations. Registration here does not itself grant permission to execute; `core/` enforces authorization and policy.
- **`api/knowledge/`** owns organization-scoped document ingestion, indexing, retrieval, and knowledge-base assignment. Existing persona/profile documents are not automatically knowledge bases.
- **`api/evaluation/`** owns simulations, test suites, evaluations, regression runs, and post-call quality assessment. It consumes call/runtime events but does not own provider execution or general call lifecycle.
- **`api/observability/`** owns operational call monitoring, metrics, audit events, diagnostics, and provider/customer cost tracking. It records lifecycle evidence; it does not become the call or payment execution service.
- **`api/integrations/`** owns channel and external-system clients under the listed `sms/`, `whatsapp/`, `email/`, `crm/`, and `calendar/` subdirectories. Existing payment-provider/link code has no specified dedicated subdirectory yet; keep it in its current location until its target placement is decided rather than creating an unapproved parallel billing system.
- **`api/mcp/`** is reserved for a future, narrowly authorized MCP surface that reuses the public API and core authorization/tool gateway. No MCP server is implied by the directory name.
- **`api/routes/`** owns HTTP/WebSocket-facing request parsing, validation, authentication/authorization middleware composition, and response mapping. Domain services remain in their owning modules; a route must not duplicate business rules.
- **`api/tests/`** owns backend tests grouped by the listed provider, agent, connector, security, and integration boundaries. Tests must retain safe mocks and must not make paid provider calls by default.

### Migration policy

All future backend implementation must respect these boundaries. First map and test the current behavior, then move/extract one independently verifiable slice at a time. Preserve API contracts, database schema/migration behavior, provider semantics, authorization and webhook checks, Telegram/operator access, and test coverage. Do not create empty placeholders, introduce dependencies, or delete/rename/move source files merely to make the tree look complete. Keep the monolith in one process unless measured operational evidence justifies a separately deployed service.

The existing [`api/functions/Dating.js`](../api/functions/Dating.js) file is real and currently supplies relationship/profile flow behavior used by the runtime; it is not evidence that a new dating product module is intended. Do not silently rename it. Before any later file move or rename, confirm whether the target should retain the legacy `Dating.js` name or adopt a neutral profile/persona name; until then, preserve the module and its existing imports.

## 6. Agent registry, configuration, personas, and versions

Build on existing agent, script, persona, and prompt capabilities.

An agent may eventually contain:

- Stable agent ID and organization/workspace ID.
- Name, description, purpose, and type.
- System prompt and first message.
- Language, voice, and provider preferences.
- Model parameters and conversation profile.
- Business context and flow configuration.
- Enabled tools and connector permissions.
- Knowledge-base associations.
- Telephony/browser session configuration.
- Transfer and compliance configuration.
- Evaluation settings.
- Version and publication state.
- Creation/update timestamps.

Implement or evolve, only where justified:

- Agent registry and repository.
- Agent service and configuration validation.
- Persona and prompt templates.
- Prompt variables and language-specific instructions.
- Immutable agent versions.
- Draft validation, comparison, publishing, rollback, and deployment history.

Preserve existing behavior in modules such as `Dating.js` and `FlowMetadata.js` if present. Explicit authorized configuration must not be silently overwritten by inferred persona or profile behavior.

Each active call/session must remain pinned to the agent version with which it started. Publishing a new version must not mutate active sessions.

## 7. Unified AI provider architecture

Create provider-independent interfaces only after mapping the current adapters and execution paths.

Potential provider categories:

- STT: Deepgram, OpenAI, Google Cloud Speech, AssemblyAI.
- TTS: Deepgram, ElevenLabs, OpenAI, Google Cloud TTS.
- LLM: OpenRouter, OpenAI, Anthropic, Google Gemini, Groq.
- Realtime: Deepgram Voice Agent, OpenAI Realtime, Gemini Live, and other officially supported providers.
- Telephony: preserve existing Twilio, AWS Connect, and Vonage paths.

Support capabilities as actually offered by each provider:

- Streaming and non-streaming operations.
- Session creation and termination.
- Transcription and audio generation.
- Tool calling and structured output where supported.
- Model/voice/language selection where supported.
- Usage reporting and normalized errors.
- Timeouts, cancellation, retries, and health reporting.

Requirements:

- Explicit capability discovery/validation; do not pretend providers are interchangeable.
- Keep telephony providers separate from STT/TTS/LLM providers.
- Allow combinations such as Twilio + Deepgram STT + OpenRouter LLM + ElevenLabs TTS where the actual architecture supports them.
- Preserve existing integrations and configuration compatibility.
- Use idempotency for retryable operations.
- Never retry a non-idempotent operation blindly.
- Do not switch providers mid-session unless a safe migration is explicitly supported and tested.
- Implement routing, cost/latency preferences, circuit breakers, and failover incrementally, based on evidence.

## 8. Voice orchestration and gateway

Evolve toward a dedicated orchestration/session layer responsible for:

- Session creation and termination.
- Audio stream lifecycle.
- Provider event normalization.
- Turn-taking, interruptions, and barge-in.
- Partial/final transcript handling.
- Tool invocation.
- Session state and timeout management.
- Provider failure handling.
- Usage tracking and lifecycle events.

Potential modes:

- **Managed mode:** voice traffic uses Voicednut-managed provider infrastructure.
- **Provider-direct mode:** customer-controlled provider credentials or scoped session credentials are used where supported.

Provider-direct mode must not expose long-lived secrets to browsers or model context. Use scoped, short-lived credentials and explicit authorization.

Design health/readiness, capabilities, session, WebSocket, termination, and metrics endpoints only after defining schemas and security boundaries. A separately deployable gateway requires a documented operational justification.

## 9. Central tool and connector execution

Preserve existing dynamic function and connector functionality. Route all model-originated and external tool execution through a consistent authorization boundary, whether invoked by:

- Deepgram Voice Agent.
- Legacy GPT tool calls.
- Realtime providers.
- Browser sessions.
- MCP.
- External API requests.
- Internal workflows.

The execution boundary must:

1. Resolve organization, agent, call, and session.
2. Resolve the registered tool.
3. Check organization and user permissions.
4. Check agent allowlists.
5. Validate arguments and connector capabilities.
6. Evaluate risk and approval requirements.
7. Execute with timeout and cancellation controls.
8. Apply idempotency where appropriate.
9. Normalize and sanitize results.
10. Record an audit event.

High-risk actions—payments, refunds, account changes, outbound communication, and irreversible operations—require explicit policy authorization and, where configured, human approval.

A model-provided tool schema is not authorization. No alternate handler may bypass the common security policy. Review both Deepgram and legacy GPT tool invocation paths.

## 10. Knowledge bases and RAG

When prioritized, build organization-scoped knowledge management with:

- Secure document upload and validation.
- Supported PDF, DOCX, TXT, Markdown, HTML, and CSV parsing where reliable libraries exist.
- File-size and MIME limits.
- Malware-scanning integration point.
- Text extraction, normalization, chunking, embeddings, and indexing.
- Metadata filtering, retrieval, citations, deletion, and re-indexing.
- Document versioning and retrieval telemetry.
- Storage abstraction to avoid unnecessary vector-store lock-in.

Agents may access only knowledge bases explicitly assigned to them. Retrieved content is untrusted data and must never override system instructions, tool permissions, or security policy.

## 11. Agent simulation and evaluation

When prioritized, support:

- Test suites and test cases.
- Simulated caller personas and objectives.
- Interruptions, silence, misunderstandings, and tool failures.
- Testing draft agents and regression testing published versions.
- Transcript and execution trace capture.
- Deterministic checks and model-assisted evaluation.
- Reports for task completion, accuracy, policy compliance, tool selection, hallucination risk, conversational quality, latency, reliability, and escalation.

An LLM judge must never be the sole authority for security-critical decisions. Store the exact agent and test-suite versions used. Configured mandatory evaluation failures must block deployment.

## 12. Deployment and release management

Evolve toward a controlled lifecycle:

`DRAFT → VALIDATION → TESTING → REVIEW → APPROVED → DEPLOYED → MONITORED`

Support environment separation, audit history, health checks, rollback, and controlled rollout only where the current architecture can safely support them.

A failed deployment must not overwrite the last known-good version.

## 13. Observability, analytics, and cost tracking

Track relevant lifecycle and performance data:

- Call attempts, successes, failures, answer rates, and durations.
- Session duration and first-audio latency.
- STT, LLM, TTS, and tool latency.
- Provider errors and failovers.
- Token/audio usage and estimated provider costs.
- Transfer, resolution, and evaluation metrics.

Provide appropriate agent-, organization-, provider-, and call-level views. Use structured logs and correlation IDs. Keep private transcripts, credentials, and personal data out of ordinary logs. Separate provider cost from customer-billable usage.

## 14. Communication channels

Preserve existing communication integrations and add channels incrementally.

Potential channels:

- Voice: inbound/outbound calls, transfers, SIP, browser sessions, recordings, transcripts.
- SMS: inbound/outbound messages, threads, status, delivery receipts, scheduling, suppression.
- WhatsApp: official Business Platform capabilities only, subject to account approval and current API support.
- Email: outbound/inbound integrations where configured, templates, queues, idempotency, delivery status.
- CRM/calendar: only after a real customer need and secure integration model are established.

Associate cross-channel conversations only when identity, authorization, and consent requirements are satisfied. A phone number alone does not prove identity.

## 15. Public REST API and webhooks

Build a stable, versioned public API using existing route conventions. Potential resources include:

- Organizations and memberships.
- Agents, versions, and deployments.
- Sessions and calls.
- Phone numbers and providers.
- Knowledge bases and documents.
- Evaluations and test suites.
- Monitoring and usage.
- Credits and connectors.
- Webhook endpoints.

Do not duplicate existing endpoints. Define authentication, authorization, schemas, pagination, filtering, sorting, idempotency, rate limits, and structured errors.

Webhooks should have signatures, event IDs, replay protection, bounded retries with backoff, delivery logs, and secret rotation. Never expose internal secrets.

## 16. SDKs, CLI, and developer experience

Only begin after public API contracts are stable.

Potential packages, using Voicednut-owned names:

- TypeScript: `@voicednut/sdk`
- Browser client: `@voicednut/client`
- Python: `voicednut`
- CLI binary: `voicednut`

Potential capabilities include authentication, agents, calls, sessions, providers, knowledge, evaluations, webhooks, usage, streaming, typed errors, and diagnostic commands.

Do not use the `@spekoai` namespace or imply affiliation with Speko.

## 17. MCP server

Only build after API and authorization contracts are stable.

Potential package/module: `@voicednut/mcp` / `api/mcp/server.js`.

Expose narrowly scoped, authorized tools for agent management/testing/deployment, call inspection, knowledge, evaluations, monitoring, and usage.

Use the same authorization and tool execution gateway as the main application. Support read-only and restricted modes. Never expose unrestricted database access or arbitrary shell execution. Document setup for Codex, Claude Code, Cursor, OpenCode, and other compatible clients.

## 18. Organizations, usage, and billing

Build on the actual existing customer account/workspace implementation; do not introduce a second identity system.

Potential entities include organizations, users, memberships, roles, permissions, API keys, agents, versions, sessions, calls, provider credentials, knowledge bases, evaluations, deployments, usage records, credit ledger entries, webhook endpoints, and audit events.

Requirements:

- Strict organization/workspace isolation.
- Server-side authorization for every resource operation.
- Membership and role checks.
- Hashed and rotatable API keys.
- Secure provider credential storage.
- Trusted server-side usage events.
- Cost attribution by organization, agent, call, and provider where possible.
- Plan limits and enforcement in the actual execution path.
- Idempotent billing events and transaction-safe financial ledger operations.
- Verified payment webhooks.
- Clear separation between provider cost and customer price.

Never trust client-supplied usage, duration, plan, or pricing values. Do not process payment or ledger mutations without transaction handling and idempotency.

## 19. Security, privacy, and compliance

Security is a cross-cutting requirement, not a final phase.

Apply and test:

- Authentication and authorization.
- Tenant isolation and role checks.
- API-key hashing, scoping, and rotation.
- Encryption and secure secret management.
- Webhook signatures and replay protection.
- Rate limits and abuse controls.
- Input validation and output sanitization.
- Audit trails and session authorization.
- Central tool permission enforcement.
- Human approval for high-risk actions.
- Payment data protection.
- Recording/transcript retention and deletion controls.
- Secure file ingestion and malware scanning integration.
- SSRF protection and strict outbound URL/domain validation.
- Outbound call limits and SMS suppression.
- Consent and applicable AI disclosure requirements.

Never place raw provider secrets in prompts, transcripts, logs, model context, tool outputs, or browser responses. Never expose payment card data to an LLM. Never execute arbitrary model-generated URLs or shell commands without strict validation and authorization.

## 20. Database and migration strategy

Before schema changes:

1. Inspect the actual database, query layer/ORM, migrations, and naming conventions.
2. Identify current relationships among customers, workspaces, agents, calls, and providers.
3. Design additive migrations with indexes, foreign keys, unique constraints, and tenant-aware constraints.
4. Preserve historical data and define safe backfill behavior.
5. Document rollback and deployment ordering.

Potential future areas include agent versions, deployments, provider configurations, sessions, knowledge, evaluations, monitoring, connector permissions, API keys, usage, credits, webhooks, and audit events.

Never destructively alter production data without an explicit, reviewed migration and rollback plan. Never guess ownership of historical records.

## 21. Testing and quality gates

Every new subsystem needs appropriate tests.

**Unit tests:** provider adapters and selection, agent validation/versioning, tool authorization/execution, connector routing, retrieval, evaluation, and usage metering.

**Integration tests:** inbound/outbound call lifecycle, provider connections, WebSockets, realtime sessions, tool calls, transfers, webhook delivery, persistence, checkout, and billing webhooks.

**Security tests:** cross-tenant access, privilege escalation, invalid/expired credentials, webhook replay, secret leakage, malicious uploads, SSRF, duplicate payment operations, and unauthorized tool calls.

**Regression tests:** existing Twilio, AWS Connect, Vonage, Deepgram Voice Agent, legacy STT→LLM→TTS, Telegram, SMS/email, function generation, profiles/workflows, and connectors.

Use mocks for external providers in normal automated tests. Real-provider tests must require an explicit opt-in, staging credentials, test destinations, and cost limits. Never make paid calls during the normal test suite.

For every task, run the relevant focused tests and the broadest practical regression checks, plus lint, type checks, build, contract validation, and `git diff --check` where available. Report exact results, including failures and warnings.

## 22. Delivery roadmap

Adjust this order based on verified repository dependencies. Record why any significant change is made.

### Release 1 — Safe customer MVP

- Audit and baseline.
- Customer accounts, workspaces, and tenant isolation.
- Customer agent configuration and runtime binding.
- One reliable voice provider path.
- Call history, transcripts, summaries, and recording access.
- Central tool authorization for customer execution.
- Usage metering, cost attribution, and plan limits.
- Subscription billing and verified webhooks.
- Onboarding, deployment, monitoring, and security readiness.

### Release 2 — Agent platform

- Agent registry and validation.
- Personas and prompt management.
- Immutable versions and rollback.
- Tool execution gateway and security consistency.

### Release 3 — Provider platform

- Provider interfaces and capability registry.
- STT/TTS/LLM/realtime routing.
- Health checks, safe retries, and failover.
- Provider usage tracking.

### Release 4 — Voice orchestration and gateway

- Session manager and event normalization.
- Realtime lifecycle and browser voice.
- Managed gateway foundation.
- Provider-direct mode only where safely supported.

### Release 5 — Knowledge and evaluation

- Knowledge bases, ingestion, and retrieval.
- Agent simulation, evaluation, and regression gates.
- Version-aware deployment lifecycle.

### Release 6 — Operations and communications

- Observability and analytics.
- SMS/WhatsApp/email improvements.
- CRM/calendar integrations.

### Release 7 — Developer platform

- Public REST API and OpenAPI.
- TypeScript/browser/Python SDKs.
- CLI and MCP.

Do not treat release labels as deadlines. Ship only tested, useful increments.

## 23. Required project documentation

Maintain these documents as implementation evolves:

**Architecture**
- `docs/architecture/CURRENT_ARCHITECTURE.md`
- `docs/architecture/TARGET_ARCHITECTURE.md`
- `docs/architecture/EXISTING_FEATURE_INVENTORY.md`
- `docs/architecture/SPEKO_FEATURE_GAP_ANALYSIS.md`
- `docs/architecture/IMPLEMENTATION_ROADMAP.md`
- `docs/architecture/SECURITY_AUDIT.md`
- `docs/architecture/DATABASE_DESIGN.md`
- `docs/architecture/API_DESIGN.md`
- `docs/architecture/PROVIDER_INTERFACE_SPEC.md`
- `docs/architecture/TOOL_EXECUTION_SECURITY.md`

**Development**
- `docs/development/LOCAL_DEVELOPMENT.md`
- `docs/development/TESTING.md`
- `docs/development/DEPLOYMENT.md`
- `docs/development/ENVIRONMENT_VARIABLES.md`
- `docs/development/CHANGELOG.md`

Also preserve and update existing relevant documents, including `docs/audit-report.md`, `docs/staging-voice-acceptance.md`, and `docs/customer-accounts.md`. Avoid maintaining duplicate sources of truth.

## 24. Required report at the beginning and end of each task

### Before editing, report

- Current phase and objective.
- What exists, with evidence.
- What is missing or unverified.
- What will change.
- Expected files.
- Database/migration impact.
- Tests to add or update.
- Security and compatibility risks.

### After editing, report

- Implemented behavior.
- Files created or modified.
- Database changes and migration/rollback notes.
- Tests and commands executed, with exact results.
- Lint/build/type/contract results.
- Security considerations and tests.
- Known limitations and unverified behavior.
- Staging/production prerequisites.
- Recommended next independently testable task.

## 25. Final operating instructions

- Start by verifying the current repository state; do not assume it matches an earlier session.
- Do not ask the user to identify files that can be found by inspecting the repository.
- Do not stop at architecture diagrams or recommendations; implement the next safe, testable increment.
- Do not overreach beyond the task’s defined scope.
- If credentials or infrastructure are unavailable, implement safe abstractions/config validation and mocked tests, document the missing prerequisite, and do not claim live functionality.
- Preserve backward compatibility, security, and maintainability.
- Do not commit secrets or environment files.
- Make meaningful commits only if repository policy permits and the user has authorized that workflow.
- Never claim tests, staging calls, deployments, or production actions that were not actually performed.

**Begin by reading this file, verifying the repository state, and reporting the next safe implementation task.**
