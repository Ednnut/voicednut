# Agent release management implementation status

This document records the implementation and verification state of the SPEKO release work. It distinguishes tested application behavior from provider capabilities and operational work that still needs a named administrator or provider-side evidence.

## Implemented

- SPEKO releases use immutable, digest-verified manifests with secret redaction, draft revision data, dependency fingerprints, and explicit operator-attested evaluation provenance.
- Named administrators can attach SPEKO simulated evaluation runs by provider run ID. The API fetches each run through the configured authenticated adapter, verifies its run ID and exact version, preserves passed/failed/incomplete/inconclusive outcomes, and stores immutable evidence bound to the manifest digest. Approval checks all provider cases marked as blocking for passing evidence on the exact draft revision.
- Admin release preview, paginated history, detail, revalidation, approval, operation history, and read-only reconciliation endpoints are available under `/admin/speko/agents/:agentId/releases`.
- Release previews classify provider snake_case configuration paths correctly, redact live configuration secrets in diffs, and compare current dependency fingerprints with the last successfully deployed manifest so dependency drift is visible before approval.
- Approvals are append-only, require a named administrator token, bind to the manifest digest, reject self-approval, and do not deploy.
- A release-bound deployment writes a durable operation intent before calling SPEKO, enforces one deploy operation per release at the database level, rechecks draft and dependencies, verifies the returned live version, and records uncertain outcomes for reconciliation.
- Draft updates persist an active per-agent operation before provider writes. A database partial unique index coordinates API instances sharing the store; unknown outcomes remain locked until version-bound administrator reconciliation, and paginated draft-operation history is available to operators.
- Existing Agent Flows show a release preview and named approver, block deployment until the exact manifest has a current approval, revalidate before deployment, and display operation and reconciliation status. Deployment and rollback provider mutations use `conversation.external()` when running inside grammY conversations.
- Telegram rollback shows a read-only target/current-version impact preview and warns that tools and some knowledge/webhook configuration remain unversioned before the existing exact typed confirmation.
- Customer release previews remain separately scoped and preview-only. No Telegram slash commands were added.

## Remaining limitations

- SPEKO does not guarantee that tools, knowledge bases, webhooks, phone assignments, or every live setting are frozen in an agent version. The manifest labels dependency versioning unverified and detects observed fingerprint drift; it cannot provide provider-side immutability.
- Existing evaluation report storage remains operator-attested. Provider-verified evaluation evidence is separate and only accepted after server-side retrieval of the official CLI's run record. The CLI/API do not expose a suite identifier on each run, so suite ID remains absent; evidence is tracked per case/run ID.
- The Telegram bot uses the shared administrator credential for its API calls. It displays approval state and blocks deployment until approval exists, but it has no authenticated named-token delegation, so approval must be performed through an authorized named-admin client. Telegram cannot safely impersonate an approver.
- Rollback now writes a durable operation before provider work, validates that the target exists in SPEKO version history, deduplicates repeated request IDs, verifies the resulting live version, and exposes paginated operation history. The existing operator reconciliation path updates uncertain rollback operation state without retrying the provider write.
- Draft update claims serialize API processes sharing the configured database. SPEKO still does not expose a conditional write/version token, so the claim cannot prevent out-of-band provider edits or coordinate instances using separate databases. For legacy requests omitting an expected draft version, an uncertain update cannot be marked not-applied solely from version evidence and remains blocked for manual investigation.
- Legacy deployment calls without a release ID remain available for backward compatibility and continue to use the existing version-specific release gate. New release-aware deployment requests require digest-bound approval.

## Verification state

- API package: `npm test` — 573 passing in the latest full run.
- Bot package: `npm test` — passed (call command and Agent Flows custom test runners).
- Focused release preview and manifest route tests — 17 passing.
- Focused Speko agent management tests — 54 passing, including database-wide update claims and uncertain-operation reconciliation.
- Database persistence migration check — passed for the new draft-operation table and active-agent constraint.
- `node -c api/app.js` — passed after the latest edits.
- `git diff --check` — passed after the latest edits.
- Tests use provider stubs. No live provider deployment, rollback, or call was performed.

## Operational requirements

Before enabling release-aware deployment in production, configure unique named administrator tokens, verify current SPEKO account behavior in a controlled non-production environment, and decide whether legacy release-gate deployments should remain enabled. Automated SPEKO evaluation should only be promoted to a blocking signal after a documented, version-bound result contract is available.
