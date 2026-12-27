# Data retention behavior inventory

**Snapshot: 2026-12-27.** This records current repository behavior. It is not an approved privacy policy, a legal retention schedule, or evidence that cleanup is running in a deployed environment.

## Cleanup entry point

`EnhancedDatabase.cleanupOldRecords(daysToKeep = 30)` is a callable maintenance method. A source search found no in-repository caller or scheduler. Until an external operator or deployment configuration is verified, the periods below describe what a direct invocation would delete; they do not establish automatic deletion.

The method rejects non-positive, fractional, non-finite, unsafe-integer, and non-numeric injection-shaped day values before issuing cleanup queries. The supplied number of days is bound as a SQLite date modifier.

## Direct invocation behavior

| Data | Current deletion rule | Preserved cases |
| --- | --- | --- |
| Call states, service health logs, call metrics, notification metrics, email provider events/idempotency, GPT tool audit/idempotency, GPT memory facts, provider event idempotency, outbound-call idempotency, call-script mutation idempotency, Vonage call mappings, call runtime state | Older than `daysToKeep` days; default is 30 | Rows newer than the cutoff; pending outbound idempotency rows marked `outcome_uncertain=1` remain until explicit reconciliation/completion clears the marker |
| Call jobs | Completed or failed, older than `daysToKeep` days | Pending and running jobs |
| Call and email dead-letter rows | Replayed, older than `daysToKeep` days | Open/non-replayed rows |
| GPT call memory | Summary update older than `daysToKeep` days | Newer summaries |
| Successful webhook notifications | Sent more than 7 days ago | Pending, failed, retrying, and newer sent notifications |
| Provider webhook inbox events | Processed more than 7 days ago; dead-letter events received more than 30 days ago | Pending, processing, retrying, and newer rows |
| User sessions | Last activity more than 90 days ago | More recently active sessions |

The routine does not delete call rows or transcript rows. It also does not delete customer accounts, workspaces, agents, agent revisions, customer usage reservations, recordings, or customer access-audit rows. Customer agent deletion is a soft archive, and some revision/audit tables have database immutability guards. These are code observations, not a promise that every data store or backup follows the same behavior.

## Evidence and open decisions

`api/tests/database/dataRetention.test.js` exercises the cutoffs, pending-job/notification and unresolved uncertain-call preservation, call-row preservation, and invalid input rejection against temporary SQLite. This verifies direct method behavior only. It does not verify a scheduled invocation, deployed configuration, backup expiration, provider-side retention, or customer deletion/export workflows.

Before release, an accountable owner must approve retention periods, legal holds, deletion and export semantics, backup expiry, recording-consent handling, and how immutable audit evidence is treated. Do not change the existing periods or add automatic deletion of call/transcript/customer records until those decisions and migration/recovery effects are reviewed.
