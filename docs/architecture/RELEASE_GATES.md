# Launch-tier release gates

**Status: no launch tier is currently cleared.** This checklist separates repository evidence from staging or production evidence. A passing unit test or offline preflight does not satisfy an external account, deployment, privacy, billing, or operator-ownership gate.

## Tier A — Operator-assisted pilot

| Gate | Current evidence | Status | Evidence required to pass |
| --- | --- | --- | --- |
| Authorized operator onboarding | Named administrator tokens and scoped authorization are implemented and locally tested. No verified operator roster, MFA exercise, or production identity review is recorded. | Partial | Approved operator roster, individual identity proof, least-privilege scopes, and required MFA evidence. |
| Provider account and configuration | SPEKO/provider preflight and contract tests exist. The current offline SPEKO preflight reports 1 pass, 9 failures, and 4 skips. No staging workspace or account configuration has been verified. | Not passed | Non-production provider account, configured credentials and agent, and operator-recorded account/configuration verification. |
| Approved destinations | Call admission validates destination policy and local regressions exist. No owned, approved staging destination is recorded. | Not passed | Destination ownership, provider assignment, and explicit staging approval recorded in the secured operations record. |
| Controlled agent configuration | Agent configuration validation, immutable revisions, and local simulation paths exist. No exact live staging agent revision is verified. | Partial | Reviewed agent/script revision pinned to the intended non-production provider configuration. |
| Auditable calls | Call state, lifecycle, webhook, and access evidence paths have local coverage. No approved live staging call evidence exists. | Not passed | Approved call evidence linking internal and provider references, lifecycle, outcome, and required transcript/recording evidence. |
| Support and rollback | Staging acceptance notes and a SQLite restore drill runbook exist. No named support/rollback owner or completed staging recovery drill is recorded. | Not passed | Named operators, exercised support path, verified staging restore/recovery drill, and documented rollback result. |

**Tier A decision: NOT CLEARED.** Do not advertise or operate an operator-assisted pilot until every gate above has passing evidence.

## Tier B — Paid customer pilot

Tier B requires every Tier A gate plus all of the following:

| Gate | Current evidence | Status | Evidence required to pass |
| --- | --- | --- | --- |
| Customer authentication and workspace ownership | Customer authentication, workspace membership, and ownership checks have local integration coverage. External email delivery and customer support operations remain unverified. | Partial | Staging authentication, recovery-email delivery, role review, and support ownership evidence. |
| Tenant isolation | Cross-workspace call, transcript, recording-metadata, usage, agent, and knowledge tests exist. | Local evidence only | Release review of the protected resources and passing deployment-level tenant-isolation verification. |
| Customer usage controls | A concurrent daily-cap test proves one reservation under competing test requests. Existing `reserved`/`uncertain` retries enter the SPEKO idempotency lease/recovery path; a customer reservation without a matching provider idempotency row is marked uncertain and no dial is submitted. | Local evidence only | Approved production-like quota policy, durable reservation/capture/release behavior, reconciliation for abandoned or uncertain reservations, and staging evidence. |
| Cost visibility or approved pricing | Usage dimensions exist, but verified per-call provider cost and an approved customer pricing policy are not established. | Not passed | Provider cost evidence or an explicitly approved pricing model with versioned calculations and customer-visible treatment. |
| Manual onboarding and support ownership | Workspace flows and support-facing tools exist in part. No named paid-pilot onboarding/support owner is recorded. | Not passed | Approved onboarding steps, named support owner, escalation path, and customer communication plan. |
| Privacy and recording policy | Access auditing and redaction controls have local coverage. Direct SQLite cleanup behavior is inventoried and locally tested in [`DATA_RETENTION_INVENTORY.md`](./DATA_RETENTION_INVENTORY.md); no in-repository scheduler was found. Retention/deletion periods, backup expiry, recording consent rules, customer export/deletion workflows, and jurisdiction review are not established. | Not passed | Approved and documented privacy, retention, deletion, export, and recording-consent policy with tested behavior, including deployed scheduled cleanup and backup behavior. |
| Billing and payment controls | Payment integrations and test suites exist. No complete approved usage-to-charge lifecycle or customer pricing evidence is established. | Not passed | Approved price/charge policy, idempotent reservation/capture/release/refund evidence, reconciliation, and support ownership. |

**Tier B decision: NOT CLEARED.** No paid customer pilot should be enabled until Tier A and every Tier B gate pass.

## Tier C — Self-service SaaS

Tier C requires every Tier B gate plus:

| Gate | Current evidence | Status | Evidence required to pass |
| --- | --- | --- | --- |
| Automated onboarding, roles, subscriptions, and entitlements | Customer account and agent foundations exist; a complete subscription lifecycle and billing-backed entitlements are not established. | Not passed | End-to-end staging proof for automated signup, verified roles, subscription transitions, and server-enforced entitlements. |
| Usage metering and quotas | Local usage and concurrent quota foundations exist. Verified charge attribution and comprehensive quota lifecycle remain open. | Not passed | Reconciled billable ledger, duplicate-event protection, capture/release/refund tests, and approved customer-visible usage reporting. |
| Customer monitoring and support tooling | Admin and customer views exist in part; full customer monitoring, audited support operations, and ownership are not evidenced. | Not passed | Role-appropriate customer monitoring, support workflows, audit coverage, and incident escalation drills. |
| Independent deployments and rollback | API, Bot, and Mini App have package validation. Independent release artifacts and rollback exercises are not proven. | Not passed | Separate build artifacts, deployment/rollback procedures, compatibility gates, and successful staging exercises per application. |
| Disaster recovery and operational SLOs | Local queue restart and temporary SQLite backup/restore tests exist. Staging restore drills, deployment topology, alerting, capacity tests, and SLO baselines remain open. | Not passed | Verified deployment topology, staging backup/restore and reliability exercises, alert integration, and reviewed SLO evidence. |

**Tier C decision: NOT CLEARED.** Self-service SaaS remains unavailable until Tier A, Tier B, and every Tier C gate pass.

## Operational ownership record

No accountable names are established by repository evidence. Assign these roles in the secured operations record before a pilot is scheduled:

| Role | Current status |
| --- | --- |
| Release owner | Not recorded |
| Incident owner | Not recorded |
| Provider account owner | Not recorded |
| Credential rotation owner | Not recorded |
| Customer support owner | Not recorded |
| Rollback/recovery owner | Not recorded |

Do not place personal contact details, provider credentials, customer information, or PSTN destinations in this document. Link to the approved secured record after the operator establishes one.
