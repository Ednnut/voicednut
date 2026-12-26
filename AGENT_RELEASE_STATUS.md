# Agent release management implementation status

This document records the implementation and verification state of the SPEKO release work. It distinguishes tested application behavior from provider capabilities and operational work that still needs a named administrator or provider-side evidence.

## Implemented

- SPEKO releases use immutable, digest-verified manifests with secret redaction, draft revision data, dependency fingerprints, and explicit operator-attested evaluation provenance.
- Version-bound operator-reported evaluation reports are stored with explicit provenance and included in the reviewed manifest. The installed SPEKO SDK/adapter has no evaluation-run retrieval method and the provider documents no server-side run-verification contract; CLI case imports therefore remain audit-only and cannot be promoted to provider-verified evidence.
- The existing release evaluation-evidence endpoint accepts bounded metadata from `speko-cli eval run --json`, requires every case run to match the reviewed manifest's exact draft version, is idempotent per provider run ID, and stores only case ID/status metadata (not result payloads). Imported cases remain `verification_status=incomplete`, are explicitly excluded from the release gate, and appear as unverified in Agent Flows.
- Admin release preview, paginated release and approval history, detail, revalidation, approval, operation history, and read-only reconciliation endpoints are available under `/admin/speko/agents/:agentId/releases`; Agent Flows can page through immutable approval decisions.
- Release previews classify provider snake_case configuration paths correctly, redact live configuration secrets in diffs, and compare current dependency fingerprints with the last successfully deployed manifest so dependency drift is visible before approval.
- Release preview and explicit revalidation now mark an active deployment, rollback, or draft-update operation as a blocking readiness issue; approval fails closed while any operation is unresolved. Draft updates, release deployment, and rollback now claim operations under SQLite write transactions that check the other operation table, closing the cross-table race as well as relying on each table's database-level active-operation index.
- Linked call scripts are included in the release dependency fingerprint using only script ID, name, version, lifecycle state, and pinned SPEKO version; prompt/configuration content is not copied into the release manifest. Approval, revalidation, and deployment all re-read this inventory, and changes invalidate or block the reviewed release.
- Approvals are append-only, require a named administrator token, bind to the manifest digest, reject self-approval, and do not deploy.
- Named approval submissions use actor-scoped request IDs for durable idempotency. Exact replay returns the original decision without a second approval/event; request-ID reuse with a different payload is rejected. The mapping is append-only and uses the final Telegram confirmation callback ID.
- A release-bound deployment writes a durable operation intent before calling SPEKO, enforces one deploy operation per release at the database level, rechecks draft and dependencies, verifies the returned version against both current live state and refreshed provider version history, and records uncertain outcomes for reconciliation. Provider work is blocked when the start audit cannot be stored; a missing completion audit leaves the durable operation uncertain. Version-history verification is persisted in lifecycle audit details, and reconciliation requires both live and history agreement before confirming success.
- Draft updates persist an active per-agent operation before provider writes. A database partial unique index coordinates API instances sharing the store; unknown outcomes remain locked until version-bound administrator reconciliation, and paginated draft-operation history is available to operators.
- The shared per-agent operation-history endpoint now merges release and draft-update operations in one deterministically ordered, paginated response, with an active-only query that is not hidden by older completed history. Rollback preview exposes a safe active-operation summary and a blocked flag, and fails closed if durable operation state cannot be read; Telegram queries active operations before presenting typed rollback confirmation, while the API's transactional conflict check remains authoritative.
- Existing Agent Flows show a release preview and named approver, block deployment until the exact manifest has a current approval, revalidate before deployment, and display operation and reconciliation status. Version health associates provider versions with recorded release deployments and rollback target/result from the bounded operation-history API. Deployment and rollback provider mutations use `conversation.external()` when running inside grammY conversations.
- Release-bound deployment lifecycle records now expose database event IDs and correlate the exact release ID, manifest digest, provider operation ID, and request ID without recording prompt or provider response bodies.
- Telegram rollback shows a read-only target/current-version impact preview and warns that tools and some knowledge/webhook configuration remain unversioned before the existing exact typed confirmation.
- Customer release previews remain separately scoped and preview-only. No Telegram slash commands were added.

## Remaining limitations

- SPEKO does not guarantee that tools, knowledge bases, webhooks, phone assignments, or every live setting are frozen in an agent version. The manifest labels dependency versioning unverified and detects observed fingerprint drift; it cannot provide provider-side immutability.
- CLI-produced evaluation evidence remains operator-supplied and unverified: the CLI can emit machine-readable run records, but neither the CLI nor server provides a cryptographic artifact attestation or documented verification API. Imported case IDs and statuses are retained for audit only and cannot independently satisfy release approval. Automated rule-check vs AI-judged provenance and blocking policy are not yet represented by verified per-case API evidence.
- The Telegram bot continues to use the shared administrator credential for ordinary API calls. Operators can optionally configure `TELEGRAM_ADMIN_API_USER_TOKENS` as a Telegram-user-ID-to-token map, using the same distinct tokens configured under API `ADMIN_API_USER_TOKENS`; the existing Agent Flows release review then records approval/rejection as that named administrator. Missing mappings fail closed, and approval remains separate from deployment. This is operator-managed credential delegation, not Telegram impersonation.
- Rollback now writes a durable operation before provider work, validates that the target exists in SPEKO version history, deduplicates repeated request IDs, verifies the resulting version against both current live state and refreshed provider version history, and exposes paginated operation history. Provider work is blocked when the start audit cannot be stored; a missing completion audit leaves the durable operation uncertain. The existing operator reconciliation path updates uncertain rollback operation state without retrying the provider write.
- Draft update claims serialize API processes sharing the configured database. SPEKO still does not expose a conditional write/version token, so the claim cannot prevent out-of-band provider edits or coordinate instances using separate databases. For legacy requests omitting an expected draft version, an uncertain update cannot be marked not-applied solely from version evidence and remains blocked for manual investigation.
- Legacy deployment calls without a release ID remain available for backward compatibility and continue to use the existing version-specific release gate. New release-aware deployment requests require digest-bound approval.

## Verification state

- API package: `npm test` — 590 passing after the CLI evaluation-evidence importer.
- Bot package: `npm test` — passed, including explicit Agent Flows labeling for unverified imported CLI case records.
- Focused SPEKO release-manifest routes — 25 passing, including authenticated pagination over multiple immutable approval decisions.
- Focused release preview and manifest route tests — 17 passing.
- Focused SPEKO release-manifest and agent-management routes — 83 passing, including release/draft-update conflict blocking and CLI evaluation metadata import/replay/version-mismatch coverage.
- Focused database persistence and release-manifest route tests — 42 passing, including linked call-script drift across preview, approval, revalidation, and deployment.
- Focused approval replay coverage — verifies exact replay returns the original immutable approval, request-ID payload reuse is rejected, and the release event records the request ID.
- Focused SPEKO release-manifest routes — 31 passing, including merged release/draft-update operation history, active-only filtering, blocked rollback preview, and fail-closed handling when operation state cannot be read.
- Full API package: `npm test` — 592 passing; Bot package: `npm test` — passed, including active-only rollback lookup and blocking before typed confirmation.
- Focused Speko agent management tests — 54 passing, including database-wide update claims and uncertain-operation reconciliation.
- Database persistence migration check — passed for the draft-operation table/constraint and append-only release-approval idempotency table.
- `node -c api/app.js` — passed after the latest edits.
- `git diff --check` — passed after the latest edits.
- Tests use provider stubs. No live provider deployment, rollback, or call was performed.

## Operational requirements

Before enabling release-aware deployment in production, configure unique named administrator tokens, verify current SPEKO account behavior in a controlled non-production environment, and decide whether legacy release-gate deployments should remain enabled. Automated SPEKO evaluation should only be promoted to a blocking signal after a documented, version-bound result contract is available.
