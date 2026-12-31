# Speko staging setup checklist

**Status:** NOT READY. The latest zero-network preflight on 2026-12-31T18:04:24Z found the staging workspace attestation, SPEKO API key and agent ID, explicit provider-approved API origin, staging API origin, and webhook secret missing from the current process (4 pass, 6 fail, 4 skip). The staging destination check was skipped because the workspace is not attested; account-level Codespaces secrets and remote staging resources remain unverified. This guide contains names and placeholders only; never put real secret values in this document, Git, command output, or tickets.

This checklist is for the existing operator-initiated Speko outbound path only. It does not enable customer calls, inbound calling, agent tools, or production access. A real PSTN call still requires separate explicit operator approval.

## Configuration inventory

Store every secret in the **staging** API or bot secret manager, scoped to the correct service. Do not put credentials in a tracked `.env` file. The repository ignores `api/.env` and `bot/.env`; if local development requires one, use only an ignored file and remove it after use. Do not copy a production credential into staging.

## Codespaces and deployment secret scopes

This workspace is running in GitHub Codespaces, but this agent session has no account-level Codespaces secret-management capability. The current process is not receiving the required Speko/API/bot credentials. Whether such secrets are saved in GitHub account or repository settings is **unverified**; I did not query or modify those settings. Do not send secret values in chat.

### Names to configure in Codespaces for local offline preflight

Use these exact, case-insensitive GitHub secret names. The API and bot may use the same `ADMIN_API_TOKEN` and `API_HMAC_SECRET` values where the two processes need to authenticate/sign between them:

- `SPEKO_API_KEY`
- `SPEKO_WEBHOOK_SECRET`
- `ADMIN_API_TOKEN`
- `API_HMAC_SECRET`
- `BOT_TOKEN` (needed for the Telegram operator bot, not checked by the Speko preflight)
- `TELEGRAM_BOT_TOKEN` only if the API process itself must send Telegram alerts; it can use the staging bot token.

The legacy single-secret option is `API_SECRET`, which the code uses as **both** the admin API token and HMAC secret. Prefer the split pair above. If using the split pair, remove any stale `API_SECRET`: `api/config.js` gives `API_SECRET` precedence over both split values. Do not configure test/prod credentials under either choice.

These are environment variables consumed by the application, not special GitHub names. Add them as repository Codespaces secrets by opening the [Voicednut repository](https://github.com/Ednnut/Voicednut), then **Settings → Secrets and variables → Codespaces → New repository secret**. Enter the exact name and the secret value directly in GitHub’s form, then select **Add secret**. Repository administrators can manage repository secrets. Alternatively, in your own GitHub account use **profile picture → Settings → Code, planning, and automation → Codespaces → New secret**, enter the name/value, and grant repository access to `Ednnut/Voicednut`. GitHub documents these paths in [repository/organization Codespaces secret management](https://docs.github.com/en/codespaces/managing-codespaces-for-your-organization/managing-development-environment-secrets-for-your-repository-or-organization) and [account-specific Codespaces secret management](https://docs.github.com/en/codespaces/managing-your-codespaces/managing-your-account-specific-secrets-for-github-codespaces).

After adding/updating a Codespaces secret, **stop and restart the Codespace** before the value will be available to a new terminal process. Codespaces secrets are for the Codespace only; they do not populate GitHub Actions or the deployed API/bot. Avoid shell commands that echo values or enable tracing (`set -x`). Use the offline preflight’s redacted presence/format report after the staging settings have been configured.

### Deployment scope — keep production separate

The repository’s [main workflow](../.github/workflows/main.yml) is currently production-only: pushes to `main` and manual dispatch deploy to EC2, start PM2 with `--env production`, and link the host’s existing API/bot `.env` files. Its GitHub Actions deployment secrets are `EC2_HOST` and `EC2_SSH_KEY`; **do not change them or add Speko staging credentials to the production deployment scope**. No staging environment/job or staging host is defined in this repository, so the actual staging deployment secret store and its UI are not identifiable here.

For a real staging deployment, add the application variables from the inventory below only to the chosen, isolated staging API and bot services’ secret/configuration stores. If GitHub Actions is later selected for staging, use a dedicated GitHub Actions `staging` Environment and put secrets under **repository Settings → Environments → staging → Environment secrets → Add secret**. A deployment job must explicitly reference `environment: staging`; the current workflow does not. Do not put staging values in repository-wide Actions secrets or the production EC2 environment. See GitHub’s [Actions secrets documentation](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) for the UI and environment-scoped behavior.

The non-secret staging configuration values and safety flags remain the same names as in the inventory table (`NODE_ENV`, `SPEKO_WORKSPACE_ENV`, provider selection/enablement, origins, limits, operator identity, and `API_URL`). Enter them only in the isolated staging runtime. For a local offline preflight, the Codespaces process also needs the staging-only values for `SPEKO_WORKSPACE_ENV`, `SPEKO_AGENT_ID`, `SPEKO_BASE_URL`, `SPEKO_STAGING_API_BASE_URL`, `PUBLIC_HTTP_BASE_URL`, and `PUBLIC_WS_BASE_URL`; `SPEKO_BASE_URL` must be an explicitly configured, provider-confirmed origin matching the adapter's resolved origin. These non-secret variables may be added as Codespaces secrets using the same UI if you want them injected in the Codespace, but only enter verified staging values. `SPEKO_STAGING_TEST_NUMBER` is now required for staging Speko outbound requests and enforced as an exact E.164 destination allowlist by the API. Confirm the provider account and deployment target before setting any staging attestation or endpoint.

| Variable | Service | Purpose and setup |
| --- | --- | --- |
| `NODE_ENV=staging` | API | Identifies the non-production deployment. The preflight rejects `production`; use an explicit staging value rather than relying on an unset development environment. |
| `SPEKO_WORKSPACE_ENV=staging` | API | Self-attested environment label required by the preflight. Set only after an authorized operator has confirmed the selected Speko workspace/account is non-production; the offline check cannot verify this claim. |
| `CALL_PROVIDER=speko` | API | Selects the existing Speko call adapter. |
| `SPEKO_ENABLED=true` | API | Enables the Speko adapter. Keep disabled until all checks and approval gates are satisfied. |
| `SPEKO_EXCLUSIVE_MODE=true` | API | Requests Speko-only routing rather than silent provider fallback. |
| `SPEKO_AGENT_RELEASE_GATE_REQUIRED=true` | API | Requires the existing agent release-readiness gate. Do not disable it to get a passing preflight. |
| `SPEKO_API_KEY=<staging-provider-key>` | API secret | Bearer credential used by the API adapter. Obtain a staging-scoped key from the authorized Speko workspace administrator/provider console; confirm its workspace and permissions there. |
| `SPEKO_AGENT_ID=<reviewed-staging-agent-id>` | API | Selects an already-existing agent in the same staging Speko workspace. Obtain the ID from that workspace and review its prompt, voice, model, version, and provider-side integrations. Do not create or deploy an agent as part of this readiness check. |
| `SPEKO_AGENT_VERSION=<approved-version>` | API | Optional version pin for repeatability. Use only a version verified in the staging workspace. |
| `SPEKO_BASE_URL=https://<provider-approved-api-origin>` | API | Provider API origin used by the adapter. The code defaults to `https://api.speko.dev`, but the staging preflight requires this value to be explicitly configured and to match the adapter's resolved origin. Confirm the origin with Speko; use the provider’s staging origin if it supplies a distinct one. |
| `SPEKO_WEBHOOK_SECRET=<provider-webhook-signing-secret>` | API secret | Secret shared with the Speko lifecycle webhook configuration. Obtain/generate it in the provider’s webhook setup and store the matching value only in the API staging secret manager. The implementation expects the Standard Webhooks `whsec_` format and validates signatures over the raw request body. |
| `ADMIN_API_TOKEN=<staging-admin-token>` | API and bot secret | Admin-token credential for existing admin/preflight routes and the legacy auth fallback. Generate a unique staging token and configure the same value in the API and bot secret stores. It does **not** bypass HMAC verification on `/outbound-call` when an HMAC secret is configured. |
| `API_HMAC_SECRET=<staging-hmac-secret>` | API and bot secret | Signs bot-to-API requests. Generate a separate unique secret and configure the same value in both services. The legacy `API_SECRET=<single-staging-secret>` is accepted by this repository for both admin-token and HMAC use, but the split settings are preferred. Never reuse production values. |
| `API_HMAC_REPLAY_VALIDATION=strict` | API | Recommended staging setting for rejecting replayed signed API requests. Confirm the installed bot signs each request with a fresh timestamp/signature and validate legitimate retry behavior before enabling; do not set this to `off` to bypass auth failures. |
| `TELEGRAM_BOT_TOKEN=<staging-bot-token>` | API, when sending operator alerts | Used by API-side Telegram notifications such as Speko budget alerts. Use only the staging bot token; API config also accepts `BOT_TOKEN` as a fallback. |
| `TELEGRAM_ADMIN_CHAT_ID=<staging-operator-chat-id>` | API, when sending operator alerts | Target for API-side Telegram alerts. The current config also falls back to `ADMIN_TELEGRAM_ID`. Verify this resolves only to the authorized staging operator/chat. |
| `SPEKO_STAGING_API_BASE_URL=https://<voicednut-staging-api-origin>` | Preflight/API environment | HTTPS origin of the non-production Voicednut API. It is required by the offline preflight’s configuration gate and is the target for the separate read-only network checks. It is distinct from `SPEKO_BASE_URL` (the provider API origin); it should match the deployed staging API origin. |
| `PUBLIC_HTTP_BASE_URL=https://<voicednut-staging-api-origin>` | API | Public HTTPS origin used to construct callbacks. Configure a bare origin without credentials, query, fragment, or path. |
| `PUBLIC_WS_BASE_URL=wss://<voicednut-staging-websocket-origin>` | API | Public secure WebSocket origin required by the current preflight. The hosted Speko phone-media path does not use Voicednut’s media WebSocket, but the check still requires a valid WSS origin. |
| `SPEKO_STAGING_TEST_NUMBER=+<E.164 tester number>` | API and preflight environment | Required when `SPEKO_WORKSPACE_ENV=staging`; the API accepts only this exact E.164 destination for Speko staging outbound calls and blocks calls from a production process. The preflight redacts the value. This allowlist is not consent or PSTN-call approval; confirm operator control and obtain separate explicit approval before any real call. |
| `SPEKO_PHONE_NUMBER=+<provider-owned caller number>` | API | Optional caller ID sent as `from` by the adapter. Obtain from the same Speko staging workspace and confirm ownership/assignment. Configure only if the provider requires or has approved it. |
| `SPEKO_MAX_DURATION_SECONDS=300` | API | Set a conservative staging call duration cap (the example is 300 seconds). Confirm the deployed value is within the adapter’s accepted range and never increase it for this drill without review. |
| `SPEKO_RING_TIMEOUT_SECONDS=45` | API | Ring timeout; the adapter accepts 20–45 seconds. Keep the default/conservative setting unless the staging test requires otherwise. |
| `SPEKO_REQUEST_TIMEOUT_MS=30000` | API | Provider request timeout; defaults to 30 seconds. Avoid increasing it without investigating delayed/ambiguous outcomes. |
| `SPEKO_MONTHLY_SPEND_LIMIT_USD=<approved-positive-staging-cap>` | API | Set an approved positive threshold. The app checks provider-reported workspace monthly spend before a call and pauses when the reported amount reaches the threshold, but this is best-effort application enforcement, not a provider-side hard cap or per-call price guarantee. Confirm usage reporting and the cap in the staging account. |
| `SPEKO_LOW_BALANCE_ALERT_USD=<optional-staging-alert-threshold>` | API | Optional provider balance alert threshold. It is not a substitute for the monthly spend limit or approval. |
| `SPEKO_RECONCILE_INTERVAL_MS=120000` | API | Stale-call reconciliation interval; the implementation defaults to 120,000 ms and clamps the minimum to 30,000 ms. Keep the reconciler enabled. |
| `SPEKO_RECONCILE_STALE_MINUTES=5` | API | Age threshold for stale-call reconciliation; defaults to 5 minutes and clamps the minimum to 1. |
| `SPEKO_INBOUND_ENABLED=false` | API | Keep inbound Speko routing disabled for this outbound-only acceptance test. |
| `SPEKO_CALL_CONTROL_ENABLED=false` | API | Keep extra provider-side call-control operations disabled unless separately reviewed. |
| `SPEKO_AGENT_TOOLS_ENABLED=false` | API | Keep agent tool execution disabled. Do not set `SPEKO_AGENT_TOOL_WEBHOOK_SECRET` or register `/webhook/speko/tools` for this drill. |
| `ADMIN_TELEGRAM_ID=<authorized-staging-operator-id>` | Bot | Restricts the operator bot workflow to the specifically approved Telegram operator. Obtain the numeric ID from a trusted operator/admin source; do not put it in this report. |
| `ADMIN_TELEGRAM_USERNAME=<authorized-staging-operator-username>` | Bot | Existing bot configuration’s operator username, without `@`. Verify the account identity independently; a username alone is not proof of authorization. |
| `BOT_TOKEN=<staging-telegram-bot-token>` | Bot secret | Token for the staging bot, obtained from the authorized Telegram bot administrator. Do not reuse the production bot token. |
| `API_URL=https://<voicednut-staging-api-origin>` | Bot | Must point the staging bot only at the matching staging API. |
| `SCRIPTS_API_URL` / `TEMPLATES_API_URL` | Bot, deprecated | The Bot now uses canonical `API_URL` for all API requests. Legacy values are ignored; configure only the staging API origin in `API_URL`. |
| `DB_SCHEMA_VERSION=2` and `DB_SCHEMA_STRICT=true` | API | Existing schema guard settings (these are the repository defaults/examples). Do not bypass schema guardrails. Apply schema changes only through the approved staging deployment/migration workflow. |

### Code validation versus readiness

The source-level checks are narrower than the full staging acceptance gate:

| Layer | Actual checks and limitations |
| --- | --- |
| Offline `preflight:speko-staging` | Rejects `NODE_ENV=production` but does **not** require `NODE_ENV=staging`; requires the exact `SPEKO_WORKSPACE_ENV=staging` label; checks that `SPEKO_API_KEY`, `SPEKO_AGENT_ID`, and `ADMIN_API_TOKEN` or `API_SECRET` are nonempty; requires an explicitly configured `SPEKO_BASE_URL` HTTPS origin matching the resolved adapter origin, plus an HTTPS staging API origin; requires `PUBLIC_HTTP_BASE_URL` to be an HTTPS origin, `PUBLIC_WS_BASE_URL` to be a WSS origin, and `SPEKO_WEBHOOK_SECRET` to decode as nonempty `whsec_` Base64. The code default `https://api.speko.dev` alone no longer passes the provider-origin gate. The check does not verify provider credentials, account/agent ownership, URL reachability, or webhook registration. |
| Offline preflight feature checks | Inbound number and agent-tool checks are skipped when those features are disabled. When the workspace is marked staging, `SPEKO_STAGING_TEST_NUMBER` must be valid E.164; its value is redacted. The API independently enforces exact destination matching before idempotency reservation/provider submission. |
| Offline preflight exit status | Exit 0 is based only on `process_environment`, `workspace_environment`, `api_key`, `agent_id`, `admin_api_token`, `api_base_url`, and `voicednut_staging_api_origin`. It can exit 0 while other displayed checks (for example webhook secret or public HTTPS/WSS origins) fail. Require every applicable displayed check to pass; do not use exit 0 alone as readiness. |
| `SpekoVoiceAdapter` call validation | Requires Speko enabled, a nonempty API key, an HTTPS provider base URL, an agent ID for normal call validation, and a correctly formatted webhook secret unless validation explicitly opts out for a non-call request. Optional `SPEKO_AGENT_VERSION` must be a positive integer; optional caller number must be E.164. Adapter bounds are 30–14,400 seconds maximum call duration and 20–45 seconds ring timeout. This drill should keep the max call duration at or below 300 seconds. The outbound destination is separately validated as E.164. |
| Telegram bot startup | Requires `ADMIN_TELEGRAM_ID`, `ADMIN_TELEGRAM_USERNAME`, `API_URL`, and `BOT_TOKEN`, plus either `API_SECRET` or both `ADMIN_API_TOKEN` and `API_HMAC_SECRET`. `API_URL` must parse as a URL. The username is configured without `@`. These bot checks are not run by the Speko API preflight. |
| Not validated for this task | `SPEKO_ENABLED`, exclusive mode, release gate, HMAC availability/replay policy, positive spend threshold, approved operator identity, provider workspace, staging deployment isolation, callback registration/delivery, DB persistence, and inbox/reconciler health are not established by the offline preflight. `CALL_PROVIDER` defaults to `speko`, `SPEKO_ENABLED` defaults true when that provider is selected, but `SPEKO_EXCLUSIVE_MODE` defaults false and the release gate follows it; set/review the staging safety flags explicitly. Configure/review the other items separately. |

For Speko staging, `/outbound-call` rejects any destination other than the exact `SPEKO_STAGING_TEST_NUMBER` and rejects submission from `NODE_ENV=production`. The Telegram bot still retains its operator authorization, confirmation, validation, and idempotency controls. This API allowlist does not authorize a live call; the staging agent, tester-controlled number, and one-call approval remain separate gates.

Keep customer initiation and customer knowledge tools disabled: leave `CUSTOMER_STAGING_CALLS_ENABLED=false` and `CUSTOMER_STAGING_KNOWLEDGE_TOOLS_ENABLED=false` (the code defaults), and do not configure `CUSTOMER_STAGING_CALL_ALLOWED_NUMBERS` or a positive `CUSTOMER_STAGING_CALL_DAILY_LIMIT` for this operator-only drill. Customer knowledge tools can become effective only in staging with customer calls enabled and the configured provider agent exposing exactly the read-only `kb_search` webhook at the Voicednut callback URL. That separate path requires an isolated staging review and acceptance; none is needed here.

### Required callback registration

In the **non-production Speko workspace**, configure the lifecycle webhook destination as:

```text
https://<voicednut-staging-api-origin>/webhook/speko
```

Use the same signing secret as `SPEKO_WEBHOOK_SECRET`, and enable the provider’s supported session/call lifecycle and post-call report events needed by the acceptance procedure. Confirm the provider shows the exact HTTPS URL and selected staging workspace. Do not configure the production URL. Do not register `/webhook/speko/tools` for this test.

## Persistence and background processing

- The API uses SQLite at `api/db/data.db`; there is no configurable database-path environment variable in the inspected implementation. The local assessment workspace did not contain this file. That says nothing about the deployed staging database.
- The staging deployment must provide durable writable storage for that database and its WAL files, a backup/restore procedure, and a single-instance topology unless shared-database locking/coordination has been separately validated. Do not use ephemeral container storage or assume separate replicas share call state.
- API startup initializes the database and schema guardrails before starting the Speko webhook inbox worker and HTTP listener. The inbox worker polls every second, leases queued events, retries failures, and prunes old inbox data. The stale-call reconciler is scheduled from `SPEKO_RECONCILE_INTERVAL_MS` and `SPEKO_RECONCILE_STALE_MINUTES`.
- The offline preflight does not verify database durability, schema health, worker execution, inbox drain, webhook delivery, or recovery. These must be checked from the deployed staging service’s supported health/administrative observability and sanitized persisted call/inbox records before acceptance evidence is declared.

## Safe verification sequence

1. Have the staging operator confirm the provider account/workspace and Voicednut deployment are non-production. Set `SPEKO_WORKSPACE_ENV=staging` only after that verification; it is a local assertion, not remote proof.
2. Add credentials to the staging secret managers for the correct API and bot services. Use unique staging credentials and avoid printing or echoing their values. Confirm the API and bot point only to staging origins.
3. Confirm the webhook URL, signing secret match, enabled lifecycle event types, existing agent/version, owned caller number if needed, tester-controlled destination, approved duration/spending limits, durable database, worker/reconciler health, and authorized operator. Do not perform a call to prove these items.
4. Run the repository’s offline command from `api/`:

   ```sh
   npm run preflight:speko-staging
   ```

   It inspects configuration only. A pass proves presence/syntax for listed fields, not account ownership, credentials validity, deployment reachability, webhook delivery, number authorization, budget behavior, or call success. Confirm its output reports `network_requests: 0`, `live_actions_started: false`, and `pstn_calls_started: false`.

   **Exit-code caveat:** the script’s exit status is based only on `process_environment`, `workspace_environment`, `api_key`, `agent_id`, `admin_api_token`, `api_base_url`, and `voicednut_staging_api_origin`. Exit 0 does not mean every displayed check passed. Inspect and record every applicable check. This command does not validate `API_HMAC_SECRET`, bot configuration, the provider credential or agent against Speko, the webhook signature in a deployment, callback reachability, runtime safety flags, spend-cap effectiveness, or deployed persistence/workers.
5. The separate `--read-only-network` mode performs network GETs against staging administrative endpoints. It was not run because the current process is missing staging credentials and origins. Once those are installed and the target is the verified staging API, run this read-only check as requested; it does not make or authorize a PSTN call.
6. A PSTN acceptance attempt is a later, separate action. It requires explicit operator approval of the destination, time window, duration/cost cap, and staging account. Follow the procedure in [staging-voice-acceptance.md](./staging-voice-acceptance.md); do not infer approval from a successful preflight.

## Rollback and cleanup

1. Stop the staging bot’s call workflow or otherwise prevent new outbound dispatch before changing credentials. If disabling Speko, change only the staging deployment and confirm its route cannot silently fall back to a provider that might dial.
2. Revoke or rotate the staging Speko API key and webhook signing secret in the provider workspace if exposed or no longer needed. Rotate staging API admin/HMAC and Telegram bot credentials as appropriate. Never revoke production credentials as cleanup for a staging drill.
3. Preserve the staging database and sanitized logs/inbox/call evidence until reconciliation, incident review, and retention requirements are satisfied. Take a backup before any cleanup. Apply the approved retention policy to test call/transcript data; do not delete evidence merely to make the environment appear clean.
4. Remove unused staging secrets from the staging secret manager and deployment after call access is disabled. Verify there are no staging secrets in Git history, logs, screenshots, or artifacts. No production settings, customer numbers, or live resources should be changed.

## Assessment evidence (2026-12-03)

The exact `npm run preflight:speko-staging` run at `2026-12-03T03:38:52.949Z` exited **1**. It made zero network requests and started no live action, provider mutation, or PSTN call. Results were:

| Status | Checks |
| --- | --- |
| PASS (2) | `process_environment` (non-production process); `api_base_url` (HTTPS syntax only; it used the code default and did not verify a staging account). |
| FAIL (8) | `workspace_environment`, `api_key`, `agent_id`, `admin_api_token`, `voicednut_staging_api_origin`, `http_callback_origin`, `websocket_origin`, `webhook_secret`. |
| SKIP (4) | `inbound_number_config` (inbound disabled), `agent_tools` (disabled), `api_process_reachability` (zero-network run), `staging_test_number` (not configured; optional preflight field for an explicitly approved PSTN scenario). |

`read_only_config_prerequisites_met` was `false`; workspace environment was `unknown`; HTTP/WSS origins and staging API origin were null. The local process did not have the needed staging settings, and `api/.env`/`bot/.env` were absent. The local `api/db/data.db` file was absent. The authorized staging operator, deployed database durability, webhook registration/delivery, worker health, and call-recovery behavior are **not verified**. No secret values or phone numbers were printed or recorded.

**Decision: NOT READY for a staging call.** Obtain and verify the missing staging-only configuration and deployment prerequisites first. Any real call remains gated on separate explicit PSTN approval.

## Latest offline preflight snapshot (2026-12-10T02:59:32Z)

`npm run preflight:speko-staging` ran without `--read-only-network`. It reported `network_requests: 0`, `live_actions_started: false`, `provider_mutations_started: false`, `pstn_calls_started: false`, and exit 1 (2 pass / 8 fail / 4 skip). The workspace label, Speko API key and agent ID, admin API token, staging Voicednut API origin, HTTPS/WSS origins, and webhook secret were missing. No secrets or phone numbers were printed. The read-only staging network check remains unrun because configuration prerequisites are absent. The allowlist gate reports `blocked_missing_or_invalid`; `SPEKO_STAGING_TEST_NUMBER` was absent and is reported `skip` until the workspace is explicitly marked staging.

## Historical Codespaces configuration snapshot (2026-12-03T03:52:32Z)

This was a names-and-presence-only check of the current Codespaces process after dotenv loading. It emitted no variable values. `CODESPACES=true` was **PASS**. `api/.env` and `bot/.env` were absent; this alone would not be a failure if Codespaces secrets were injected, but the current process also reported the required values absent:

| Result | Local Codespaces evidence |
| --- | --- |
| FAIL | `SPEKO_API_KEY`, `SPEKO_WEBHOOK_SECRET`, `SPEKO_AGENT_ID`, `ADMIN_API_TOKEN`/`API_SECRET`, and `API_HMAC_SECRET` were not present. |
| FAIL | `SPEKO_WORKSPACE_ENV`, `SPEKO_STAGING_API_BASE_URL`, `PUBLIC_HTTP_BASE_URL`, and `PUBLIC_WS_BASE_URL` were not present. `NODE_ENV`, `CALL_PROVIDER`, `SPEKO_ENABLED`, `SPEKO_EXCLUSIVE_MODE`, and `SPEKO_AGENT_RELEASE_GATE_REQUIRED` were also not set explicitly; defaults are not a verified staging configuration. |
| FAIL | Bot operator/runtime configuration `ADMIN_TELEGRAM_ID`, `ADMIN_TELEGRAM_USERNAME`, `BOT_TOKEN`, and `API_URL` was not present. |
| FAIL | Effective local defaults show Speko selected/enabled, but exclusive mode and agent release gate are false, and no positive monthly spend cap is configured. This is not an acceptable staging configuration. The default max duration is 300 seconds. |
| PASS (local feature-disabled flags only) | Inbound, provider call-control, and agent tools are false by default. Customer staging call initiation remains disabled because `NODE_ENV` is not `staging` and the explicit customer-call enable flag is unset. Keep these gates disabled for this operator-only drill. |
| SKIP (historical) | `SPEKO_STAGING_TEST_NUMBER` was absent and was only an optional format marker in this 2026-12-03 snapshot. The current API now requires and enforces the exact E.164 allowlist for explicitly marked staging Speko outbound calls, as documented above. `SPEKO_PHONE_NUMBER` was also absent; whether a provider-assigned caller ID is needed/available is **UNVERIFIED**. |
| UNVERIFIED | At the time of this previous process check, `SPEKO_BASE_URL` was not explicitly set; the code default was HTTPS syntax-valid but did not prove a staging Speko endpoint/account. The current offline preflight now fails this provider-origin gate when the variable is absent. |
| UNVERIFIED | Reconciliation uses code defaults of 120,000 ms and 5 minutes in this local config view; no deployed worker or durable staging database was checked. |
| SKIP | The offline preflight was not run during this historical snapshot. The later 2026-12-10 zero-network run is recorded above. |
| UNVERIFIED | Whether GitHub account/repository Codespaces secrets are saved but have not been injected, actual staging deployment settings/credentials, API and bot stage isolation, staging operator, provider workspace/agent/number, webhook registration, and deployed database/worker/recovery health. No account-level settings were queried. |

Configure the missing values in GitHub’s Codespaces UI as described above, then stop/restart the Codespace. Do not send values here. Once the required configuration is available, rerun the offline command in step 4, inspect every applicable result, then run the GET-only `--read-only-network` check against the verified staging API origin. Do not place a call or mutate a provider agent/number as part of either preflight.

## SPEKO webhook backlog response

**Status:** operator procedure draft. No alert thresholds, on-call owner, or staging exercise has been recorded.

Use this procedure when SPEKO lifecycle events appear delayed, the webhook inbox has pending/retry/dead-letter work, or call state does not reflect a provider event. It covers local API observations and guarded event replay. It does not authorize provider workspace changes, live calls, production configuration changes, database edits, or bulk replay.

### Establish impact

1. Record the incident start time, environment, API release identifier, and a sanitized request or support reference if available. Do not copy credentials, phone numbers, transcripts, or raw provider payloads into the incident record.
2. Read the authenticated `GET /ready` endpoint. Record the call-job, notification-queue, notification-worker, and SPEKO reconciliation status. A successful HTTP response alone does not mean every subsystem is healthy.
3. Read `GET /admin/provider?channel=call` using an authorized admin token. Review `speko_release_readiness` and its operational counts. This is local configuration and database evidence, not a live provider check.
4. Read `GET /admin/speko/webhook-inbox?status=pending&limit=100` and repeat with `status=retry`, `status=processing`, and `status=dead_letter`. The endpoint returns a bounded, sanitized triage projection. Do not query or edit the database directly.
5. Compare event ages, attempt counts, retry scheduling, reconciliation status, and affected call counts. No repository-defined paging threshold exists; the incident owner must apply the approved operations policy and record observed values.

### Contain safely

- Keep new call admission and provider settings unchanged while impact and ownership are unclear. Escalate to the named provider and release owners in the secured operations record.
- Do not retry an outbound call whose submission outcome is uncertain. Use the support-reference lookup and existing call history to reconcile local evidence first.
- Do not replay every event, delete inbox rows, edit retry timestamps, or bypass the inbox lease. Retries already use capped exponential backoff with jitter, and exhausted events are retained for guarded review.
- If provider availability is suspected, collect local readiness and sanitized event evidence first. A provider-console check or configuration change requires the assigned account owner and the existing change process.

### Review and replay one event

Replay is an operational write. It requires an administrator authorized for `speko:webhook-inbox:replay` when named-scope enforcement is enabled and must follow the environment's approval policy.

1. Select one event from the sanitized inbox response and record its event ID, event type, state, attempt count, age, and associated support reference when available.
2. Confirm that the event is marked replay-eligible and its event type is supported for replay. The route independently checks both conditions and rejects unsafe events with `409 speko_webhook_replay_requires_review`.
3. If eligible and approved by the incident owner, POST to `/admin/speko/webhook-inbox/{eventId}/replay` with the authorized admin token. A `202` means the event was placed back into pending processing; it does not mean processing or call reconciliation has completed.
4. Re-read the inbox and `GET /admin/provider?channel=call`. Confirm the event reaches a terminal state and related local call/reconciliation evidence is consistent before considering another event.
5. Stop and escalate on an unexpected event type, repeated processing failure, storage error, uncertain call outcome, or mismatch between provider and local evidence. Do not manually manufacture a completion state.

### Recovery and closure

Close the incident only after the backlog is draining or stable, failed/dead-lettered events have an owner and disposition, and affected call state has been reconciled using supported controls. Record timestamps, counts, sanitized event IDs, request/support references, actions, outcomes, and follow-up items. Do not include raw payloads or customer content.

Notification delivery is a separate issue: a worker crash after send can leave delivery uncertain, and expired in-flight notifications are quarantined instead of automatically sent again. Do not trigger a resend without its own approved procedure.

### Evidence still required

- Set and review pending-age, dead-letter-growth, and reconciliation-failure alert thresholds against staging traffic.
- Assign incident, provider-account, and release owners in the secured operations record.
- Exercise this procedure in staging, including one safe replay, before using it as a production runbook.
- Add a provider-specific outage and active-call recovery procedure after provider account controls and support ownership are verified.

## Related incident procedures (drafts)

These procedures use current repository controls. They are not a substitute for named on-call ownership, provider account access, an approved spend policy, or staging exercises. Do not paste secrets, customer content, or raw provider payloads into incident records.

### Suspected provider outage

1. Check authenticated `GET /ready`, `GET /admin/provider?channel=call`, and `GET /admin/speko/metrics?hours=24`. Record local readiness, provider error counts, webhook counts, and timestamps; these endpoints do not prove provider account availability.
2. Inspect the sanitized webhook inbox and support-reference lookup for affected calls. Preserve request IDs and provider references for the assigned provider account owner.
3. Do not switch providers or replay uncertain call creation. The application intentionally avoids cross-provider failover after an ambiguous submission; reconcile the original call using its same idempotency key and supported local evidence.
4. Keep provider configuration unchanged until the provider and release owners agree on a scoped recovery action. Record recovery and follow-up evidence; no provider outage threshold or owner is configured in this repository.

### Suspected credential exposure

1. Treat the affected credential as compromised. Identify whether it is a named admin token, shared admin/HMAC token, Bot token, Speko API key, or webhook secret without copying its value into incident notes.
2. For named API/Bot admin credentials, follow the [`ADMIN_AUTH_MIGRATION_INVENTORY.md`](./architecture/ADMIN_AUTH_MIGRATION_INVENTORY.md) rotation/revocation procedure: update the actor mapping in the intended environment, reload API and Bot together, and verify old-token denial and least-privilege behavior.
3. For provider credentials or webhook secrets, the assigned account owner must use the provider's approved secret rotation and webhook reconfiguration process. The repository does not automate provider-side revocation or prove overlap behavior.
4. Review sanitized authentication and webhook failure metrics, record affected environment and reload/revocation times, and verify authorized traffic through non-production checks before closing. Do not test a leaked credential by making calls or other live operations.

### Runaway spend or low balance

1. Read `GET /admin/speko/usage`, `GET /admin/speko/metrics?hours=24`, and `GET /admin/provider?channel=call`. Record provider-reported aggregate cost/balance and local call volume with timestamps.
2. The configured `SPEKO_MONTHLY_SPEND_LIMIT_USD` pauses new calls after the provider-reported month-to-date value reaches the configured limit; `SPEKO_LOW_BALANCE_ALERT_USD` enables throttled admin alerts. Both rely on periodic provider usage snapshots, and the monthly cap is best-effort while in-flight calls settle.
3. If the observed spend is unexplained, notify the assigned release and provider-account owners and use the existing approved environment change process to pause admission. Do not invent a price, increase a limit, or treat provider aggregate spend as per-customer cost.
4. Reconcile affected calls and record aggregate usage evidence and owner-approved disposition. Provider and pricing reconciliation remain external to this application ledger.

### Failed deployment

1. Review the GitHub Actions run for the exact commit and identify whether Mini App/API/Bot validation failed or the deploy job failed. Pull-request runs skip EC2 deployment; only the existing `main` push/manual workflow deploys.
2. The production SSH script checks the new release's API readiness and PM2 API/Bot process states. On failure it attempts to restart the prior release when available, checks readiness again, saves PM2 state, and exits nonzero.
3. Confirm rollback outcome from the deployment log and the authorized operator's host health procedure. If rollback readiness fails, escalate to the release owner. Do not rerun or manually alter production from this runbook; use the approved deployment change process.
4. Record commit/release identifiers, failed check, whether the previous release passed readiness, and recovery owner. The automatic path is code-reviewed here but has not been exercised as a staging rollback drill.

### Uncertain active call or missing lifecycle event

1. Use the Bot/API request ID or support reference with `GET /admin/speko/support-references/:requestId`, then inspect sanitized call history, webhook inbox, and provider metrics.
2. Compare local call state, provider event status, reconciliation state, and durable idempotency evidence. Do not disclose transcript/audio content in incident notes.
3. Do not create a replacement call with a new idempotency key while the original provider outcome is uncertain. Use a guarded webhook replay only for one explicitly replay-eligible event and follow the backlog procedure above.
4. Escalate unresolved or conflicting evidence to the provider account and incident owners. Close only after supported reconciliation shows a stable terminal status and the disposition is recorded.

Thresholds, customer communication, named responders, and staging drills for these procedures remain unverified.
