# Backend Directory Architecture

This document defines Voicednut's **official target directory architecture** for backend work. It is a target, not a request to restructure the repository in one operation. Existing code remains at its current path until an individual migration is planned, reviewed, and validated.

## Release priority

Release 1 staging voice acceptance remains a gate for any real call or customer rollout. The user has separately authorized this code-only directory migration while that gate is outstanding; this work does not configure staging, run live calls, or count as acceptance. A real acceptance call requires an approved staging agent and test number, plus explicit approval for one PSTN call. See the [implementation roadmap](./architecture/IMPLEMENTATION_ROADMAP.md) and [staging voice acceptance procedure](./staging-voice-acceptance.md) for status and steps.

After that gate, prefer one small, test-covered extraction of a single call-path responsibility into the official `api/core/` boundary. Do not perform broad directory moves as part of that increment.

## Target tree

Directory and module names describe responsibilities. They do not require creating files or empty directories before a working implementation exists.

```text
api/
  app.js
  core/
    AgentRegistry
    AgentVersionManager
    SessionManager
    VoiceOrchestrator
    EventBus
    PolicyEngine
    ToolExecutionGateway
  providers/
    ProviderRegistry
    ProviderRouter
    stt/
    tts/
    llm/
    realtime/
    telephony/
  gateway/
    GatewayServer
    GatewaySession
    ProviderAdapters
  agents/
    AgentService
    PromptManager
    PersonaManager
    AgentDeployment
  functions/
    DynamicFunctionEngine.js
    Dating.js
    FlowMetadata.js
    connectorRegistry.js
    connectorPacks.js
  knowledge/
    DocumentIngestion
    EmbeddingService
    RetrievalService
    KnowledgeBaseManager
  evaluation/
    SimulationEngine
    TestSuiteManager
    EvaluationEngine
    RegressionRunner
  observability/
    CallMonitor
    MetricsService
    AuditService
    CostTracker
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

## Module responsibilities and boundaries

- **`api/app.js`** remains the process entry point and composition root. It constructs dependencies, registers middleware and routes, and starts the current API process. Move domain and realtime responsibilities out incrementally; do not create parallel implementations. Keep the application in one process unless measured operational needs justify a separate deployment.
- **`api/core/`** owns shared runtime primitives: agent registry/version coordination, sessions, voice orchestration, event dispatch, policy/security decisions, persistence boundaries, and the single tool-execution authorization gateway. Callable definitions and implementations remain in `functions/`; authorization must not be duplicated there or in provider callbacks.
- **`api/providers/`** owns provider contracts, capability discovery, registry/routing, provider-specific clients and adapters, preflight, and normalized provider behavior. Keep `stt/`, `tts/`, `llm/`, `realtime/`, and `telephony/` separate; telephony is not an STT/TTS provider.
- **`api/gateway/`** owns voice transport and session lifecycle, media adaptation, provider-event normalization, turn-taking, interruption handling, and session cleanup. It adapts call/media events to provider capabilities; provider implementations remain in `providers/`.
- **`api/agents/`** owns agent configuration use cases, prompt/persona management, validation, immutable versions, publishing, rollback, and deployment lifecycle. Preserve workspace ownership and call-time version pinning.
- **`api/functions/`** owns dynamic function definitions, connector catalogs/packs, profile/flow capabilities, and callable implementations. Registering or exposing a model tool does not grant permission to execute it; `core/` enforces authorization and policy.
- **`api/knowledge/`** is for organization-scoped document ingestion, indexing, retrieval, and knowledge-base assignment. Profile packs and provider-managed knowledge bases are not automatically tenant-owned RAG.
- **`api/evaluation/`** owns simulations, test suites, evaluations, regression runs, and post-call quality assessment. It records exact agent/test versions without owning provider execution or general call lifecycle.
- **`api/observability/`** owns operational monitoring, metrics, audit events, diagnostics, and provider/customer cost reporting. It records lifecycle evidence; it is not another call-execution or payment service.
- **`api/integrations/`** owns channel and external-system clients in the listed `sms/`, `whatsapp/`, `email/`, `crm/`, and `calendar/` subdirectories. Existing payment-link services use an additional `payments/` support subdirectory; this does not establish subscription billing. Existing post-call automation similarly uses its own support boundary.
- **`api/mcp/`** is reserved for a future, narrowly authorized MCP surface that reuses the public API and core authorization/tool gateway. It does not provide unrestricted database or shell access.
- **`api/routes/`** owns HTTP/WebSocket-facing request parsing, validation, authentication/authorization middleware composition, and response mapping. Routes delegate domain policy and use cases rather than duplicating them.
- **`api/tests/`** is the home for tests grouped by provider, agent, connector, security, and integration boundaries, with additional database, payment, and setup groups where needed. Use fakes for normal tests; external provider smoke checks remain explicitly opt-in.

## Migration rules

1. Inspect the current implementation, imports, callers, data ownership, security checks, and tests before moving or extracting a module.
2. Migrate one independently testable slice at a time. Preserve API contracts, call ordering, provider semantics, tenant checks, authorization, webhook signatures/replay behavior, and database startup/migration behavior.
3. Additive database changes require an explicit migration and rollback plan. Never infer ownership of historical records or perform production migrations without approval.
4. Keep current files at their existing paths until a behavior-preserving migration is planned, documented, and covered by regression tests. Do not add dependencies or split the service into deployable processes without a measured operational reason.
5. The old `api/services/` and `api/adapters/` paths now contain only compatibility re-exports; source implementations have moved by responsibility. Some old `api/routes/` runtime paths are likewise compatibility re-exports. Keep these shims until a repository-wide consumer search and deprecation window show they can be removed. `api/app.js` still contains most inline HTTP routes and remains a migration gap.
6. Keep the Telegram bot as a separate runtime under `bot/`, with its own database and existing API contracts. Do not fold bot commands or state into the API tree.

## Existing `Dating.js` filename

[`api/functions/Dating.js`](../api/functions/Dating.js) is an existing runtime module used for relationship/profile flow behavior. Its name does not establish a separate dating product or require a target rename. Preserve its path, behavior, and imports during future migrations. If a rename is proposed, decide explicitly whether to keep the legacy name or use a neutral profile/persona name. The `api/functions/profiles/dating/` profile pack is a separate asset.
