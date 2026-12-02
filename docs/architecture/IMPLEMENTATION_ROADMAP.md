# Implementation roadmap status

**Snapshot: 2026-12-02.** This status file supplements [`../master.md`](../master.md); release labels are sequencing guidance, not launch approval. Continue in small independently testable increments. Do not activate customer calls, billing, or tools until their listed gates pass.

Current source boundaries are summarized in [`./CURRENT_ARCHITECTURE.md`](./CURRENT_ARCHITECTURE.md); the original repository audit is retained as a historical baseline in [`../audit-report.md`](../audit-report.md).

## Release 1 — Safe customer MVP: PARTIAL

| Workstream | Status | Evidence / remaining gate |
| --- | --- | --- |
| Customer accounts, workspace membership, tenant isolation | Implemented; automated negative tests present | [`../customer-accounts.md`](../customer-accounts.md); current API tests include cross-tenant agent, call, transcript, recording-metadata, and usage checks. Email verification and one-time password recovery now exist, but real email delivery and production readiness are unverified. |
| Customer agent configuration | Implemented for the supported saved fields | [`../customer-accounts.md`](../customer-accounts.md); provider, voice, tools, secrets, and arbitrary URLs are not customer-configurable. |
| One voice provider path | Staging-only path implemented, live acceptance unverified | [`../staging-voice-acceptance.md`](../staging-voice-acceptance.md); requires staging credentials, allowlisted staging number, an operator-approved real call, audio evidence, and persisted call/transcript evidence. |
| Call history, transcripts, summaries, recording access | Tenant-scoped endpoints exist; provider-side artifacts are not live-verified for a customer call | Cross-tenant tests exist; staging call evidence remains outstanding. |
| Customer tool execution authorization | Customer tools remain disabled; model-originated legacy execution now checks persisted ownership | [`TOOL_EXECUTION_SECURITY.md`](./TOOL_EXECUTION_SECURITY.md); tenant knowledge ownership, customer tool allowlists, and unified operator risk/approval controls remain open. |
| Usage metering, cost attribution, plan limits | Partial | Staging attempts, status, and duration are stored. Speko usage is account-aggregate; the installed SDK's documented per-call details have no per-call cost. Do not invent customer prices or claim hard plan enforcement. A verified provider cost contract or explicit pricing policy is required. |
| Subscription billing | Not started | Deferred by the prior Day 3 scope; requires verified cost attribution, idempotent ledger semantics, and payment-webhook review first. |
| Onboarding, production deployment, monitoring, support | Partial / unverified | Operator-facing health and provider readiness exist; customer launch configuration, deployment, alerts, incident runbooks, and live support workflow need review. |

## Releases 2–7

These are deferred behind a safe Release 1 and should be started only when a concrete MVP dependency justifies them.

| Release | Status | Open work |
| --- | --- | --- |
| 2 — Agent platform | Partial | Basic customer agent CRUD exists. Immutable versions, publish/rollback lifecycle, and version-pinned active calls are not established for customer agents. |
| 3 — Provider platform | Partial | Multiple existing adapters and provider policies exist; a complete provider-neutral capability/usage contract, safe cross-provider routing, and failover are not established. |
| 4 — Voice orchestration and gateway | Not started as a customer gateway | Existing runtime is in the API process. Do not split/rewrite it without measured operational need; browser voice and a gateway lifecycle are unverified. |
| 5 — Knowledge and evaluation | Partial for operator functionality; not customer-ready | Existing operator knowledge and post-call QA paths exist. Organization-owned document ingestion/retrieval, agent assignment, and customer evaluation gates remain absent. |
| 6 — Operations and communications | Partial | Existing operational telemetry and communication integrations are operator-focused; customer organization/agent analytics and launch support workflows remain open. |
| 7 — Developer platform | Not started | No stable versioned public REST/OpenAPI contract, SDK, CLI, or MCP authorization surface is established. |

## Completed increments in this continuation

- Recovered legacy calls use persisted workspace/agent ownership to strip customer tool manifests. GPT execution is authorized against the stored call row; the direct Deepgram function callback uses the same fail-closed check. Customer-owned calls still have no available tools.
- Customer authentication and staging-call IP limits now use the existing `outbound_rate_limits` SQLite counter with a keyed IP digest. This is shared among workers opening the same database file, not among deployments with separate databases.
- Customer email verification and password recovery use expiring one-time tokens stored as hashes. Registration and login require verified email; verification and reset increment a session version to revoke prior customer sessions. Existing accounts migrated with a null verification timestamp must verify before signing in. Email delivery uses the existing queue and remains unverified outside mocked tests.
- Latest full API suite passes locally: `npm test` from `api/` reports 380 passing tests. The Mini App production validation and bot tests also passed. No live call, provider mutation, external message, deployment, or production migration was performed.

## Next safe gates

1. Complete staging call acceptance only after staging credentials, staging caller/destination numbers, and explicit operator approval are available. The latest offline `npm run preflight:speko-staging` exited 1 with `network_requests: 0` and `pstn_calls_started: false`; it found the staging workspace label, Speko API key/agent ID, admin/API token, staging API origin, public HTTPS/WSS origins, and webhook secret missing. Record audio exchange and persisted call/transcript evidence; preflight success alone is not acceptance.
2. Verify configured customer email delivery and support operations before enabling broad registration. Existing migrated accounts must be informed that email verification is now required. Do not send an external test email without explicit operator approval.
3. Confirm provider-supported per-call usage or obtain an approved price/charge policy before adding cost attribution or plan enforcement. The installed Speko SDK currently documents workspace aggregate cost only.
4. Before enabling customer tools, define tenant-owned knowledge sources and an explicit per-agent allowlist, then add negative cross-tenant execution tests across every runtime.
5. Keep billing, general customer call initiation, and production deployment gated until their corresponding security, metering, and operational prerequisites are verified.
