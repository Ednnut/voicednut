const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sqlite3 = require("sqlite3").verbose();
const Database = require("../../db/db");

describe("Speko persistent lifecycle ordering", () => {
  let db;
  let dbPath;

  beforeEach(async () => {
    dbPath = path.join(
      os.tmpdir(),
      `voicednut-speko-sequence-${Date.now()}-${Math.random()}.sqlite`,
    );
    db = new Database();
    db.dbPath = dbPath;
    await db.initialize();
  });

  afterEach(async () => {
    if (db?.db) {
      await new Promise((resolve) => db.db.close(() => resolve()));
    }
    [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].forEach((file) => {
      try {
        fs.unlinkSync(file);
      } catch (_) {}
    });
  });

  it("persists script-level Speko agent and version settings", async () => {
    const id = await db.createCallTemplate({
      name: "Speko Sales",
      first_message: "Hello",
      prompt: "Sales prompt",
      speko_agent_id: " agent_sales ",
      speko_agent_version: 3,
    });
    const script = await db.getCallTemplateById(id);
    assert.equal(script.speko_agent_id, "agent_sales");
    assert.equal(script.speko_agent_version, 3);
    const releaseDependencies = await db.getCallTemplatesForSpekoAgent("agent_sales");
    assert.deepEqual(releaseDependencies.map(({ id: linkedId, version, lifecycle_state, speko_agent_version }) => ({
      id: linkedId, version, lifecycle_state, speko_agent_version,
    })), [{ id, version: 1, lifecycle_state: "draft", speko_agent_version: 3 }]);
    assert.equal(Object.hasOwn(releaseDependencies[0], "prompt"), false);

    await db.updateCallTemplate(id, {
      speko_agent_id: "agent_support",
      speko_agent_version: 7,
    });
    const updated = await db.getCallTemplateById(id);
    assert.equal(updated.speko_agent_id, "agent_support");
    assert.equal(updated.speko_agent_version, 7);
    assert.deepEqual(await db.getCallTemplatesForSpekoAgent("agent_sales"), []);
    assert.equal((await db.getCallTemplatesForSpekoAgent("agent_support")).length, 1);
  });

  it("migrates durable draft update claims with a database-wide active-agent constraint", async () => {
    const table = await new Promise((resolve, reject) => db.db.get(`SELECT name FROM sqlite_master
      WHERE type = 'table' AND name = 'speko_agent_draft_update_operations'`,
    (error, row) => error ? reject(error) : resolve(row || null)));
    const index = await new Promise((resolve, reject) => db.db.get(`SELECT name FROM sqlite_master
      WHERE type = 'index' AND name = 'idx_speko_one_active_draft_update'`,
    (error, row) => error ? reject(error) : resolve(row || null)));
    const approvalRequestTable = await new Promise((resolve, reject) => db.db.get(`SELECT name FROM sqlite_master
      WHERE type = 'table' AND name = 'speko_agent_release_approval_requests'`,
    (error, row) => error ? reject(error) : resolve(row || null)));
    const approvalRequestGuards = await new Promise((resolve, reject) => db.db.all(`SELECT name FROM sqlite_master
      WHERE type = 'trigger' AND name IN ('speko_agent_release_approval_requests_no_update',
        'speko_agent_release_approval_requests_no_delete') ORDER BY name`,
    (error, rows) => error ? reject(error) : resolve(rows || [])));
    assert.equal(table?.name, "speko_agent_draft_update_operations");
    assert.equal(index?.name, "idx_speko_one_active_draft_update");
    assert.equal(approvalRequestTable?.name, "speko_agent_release_approval_requests");
    assert.equal(approvalRequestGuards.length, 2);

    await new Promise((resolve, reject) => db.db.run(`INSERT INTO speko_agent_draft_update_operations
      (id, agent_id, status) VALUES ('draft-op-active', 'agent-shared', 'in_progress')`,
    (error) => error ? reject(error) : resolve()));
    const duplicateError = await new Promise((resolve) => db.db.run(`INSERT INTO speko_agent_draft_update_operations
      (id, agent_id, status) VALUES ('draft-op-overlap', 'agent-shared', 'requested')`,
    (error) => resolve(error || null)));
    assert.equal(duplicateError?.code, "SQLITE_CONSTRAINT");

    await new Promise((resolve, reject) => db.db.run(`UPDATE speko_agent_draft_update_operations
      SET status = 'succeeded' WHERE id = 'draft-op-active'`,
    (error) => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => db.db.run(`INSERT INTO speko_agent_draft_update_operations
      (id, agent_id, status) VALUES ('draft-op-after-success', 'agent-shared', 'requested')`,
    (error) => error ? reject(error) : resolve()));
  });

  it("persists bounded test artifacts and append-only governance events with atomic lifecycle guards", async () => {
    const templateId = await db.createCallTemplate({
      name: "Governance test script",
      prompt: "Hello {first_name}",
      first_message: "Welcome {first_name}",
    });
    const runId = "e9c60f9f-45d7-4b6c-a446-d71d78274636";
    await db.createCallTemplateTestRun({
      run_id: runId,
      template_id: templateId,
      template_version: 1,
      validation_type: "template_render",
      status: "passed",
      required_variable_count: 1,
      missing_variable_count: 0,
    });
    const testRun = await db.getCallTemplateTestRun(runId);
    assert.equal(testRun.status, "passed");
    assert.equal(testRun.template_version, 1);
    assert.equal((await db.listCallTemplateTestRuns(templateId, 1)).length, 1);
    assert.equal("rendered_prompt" in testRun, false);

    const evidence = {
      test_run_id: runId,
      source: "api_verified_template_simulation",
      rollback_script_version: null,
      rollback_agent_version: null,
      initial_release_no_rollback: true,
      checks: { draft_diff_reviewed: { confirmed: true } },
    };
    await db.saveCallTemplateReleaseEvidence(templateId, 1, evidence, {
      actor_id: "admin-1",
      actor_source: "named_admin_token",
    });
    await db.saveCallTemplateReleaseEvidence(templateId, 1, evidence, {
      actor_id: "admin-2",
      actor_source: "named_admin_token",
    });
    let events = await db.listCallTemplateGovernanceEvents(templateId);
    assert.equal(events.length, 2);
    assert.equal(events[0].actor_id, "admin-2");
    assert.equal(JSON.parse(events[0].details).evidence_snapshot.test_run_id, runId);

    const changed = await db.transitionCallTemplateLifecycle(templateId, {
      expectedVersion: 1,
      expectedState: "draft",
      updates: { lifecycle_state: "review", submitted_for_review_at: new Date().toISOString() },
      event: {
        type: "submitted_for_review",
        actor_id: "reviewer-1",
        actor_source: "named_admin_token",
        details: { test_run_id: runId },
      },
    });
    assert.equal(changed, 1);
    const staleTransition = await db.transitionCallTemplateLifecycle(templateId, {
      expectedVersion: 1,
      expectedState: "draft",
      updates: { lifecycle_state: "review" },
      event: { type: "duplicate_submit" },
    });
    assert.equal(staleTransition, 0);

    const updated = await db.updateCallTemplate(
      templateId,
      { prompt: "Updated {first_name}" },
      1,
      "review",
      {
        type: "script_updated_reset_to_draft",
        actor_id: "admin-3",
        actor_source: "named_admin_token",
        details: { changed_fields: ["prompt"], previous_state: "review" },
      },
    );
    assert.equal(updated, 1);
    const script = await db.getCallTemplateById(templateId);
    assert.equal(script.version, 2);
    assert.equal(script.lifecycle_state, "draft");
    events = await db.listCallTemplateGovernanceEvents(templateId);
    assert.equal(events.length, 4);
    assert.equal(events[0].event_type, "script_updated_reset_to_draft");
    assert.deepEqual(JSON.parse(events[0].details).changed_fields, ["prompt"]);

    assert.equal(await db.transitionCallTemplateLifecycle(templateId, {
      expectedVersion: 2,
      expectedState: "draft",
      updates: { lifecycle_state: "approved" },
      event: { type: "approved", actor_id: "reviewer-2", actor_source: "named_admin_token" },
    }), 1);
    assert.equal(await db.promoteCallTemplateLiveIfVersion(
      templateId,
      { actor_id: "operator-1", actor_source: "named_admin_token" },
      2,
    ), 1);
    assert.equal(await db.promoteCallTemplateLiveIfVersion(
      templateId,
      { actor_id: "operator-2", actor_source: "named_admin_token" },
      1,
    ), 0);
    assert.equal((await db.getCallTemplateById(templateId)).lifecycle_state, "live");
    events = await db.listCallTemplateGovernanceEvents(templateId);
    assert.equal(events[0].event_type, "promoted_live");
  });

  it("aggregates script analytics by version, day, and disposition without exposing agent identifiers", async () => {
    const templateId = await db.createCallTemplate({
      name: "Analytics script",
      prompt: "Respond safely.",
      first_message: "Hello.",
    });
    const insertCall = async (index) => {
      const callSid = `analytics-call-${index}`;
      const createdData = JSON.stringify({
        script_id: templateId,
        script_version: 1,
        speko_agent_id: "agent-private",
        speko_agent_version: 8,
      });
      await new Promise((resolve, reject) => {
        db.db.run(
          "INSERT INTO calls (call_sid, phone_number, status, duration) VALUES (?, ?, 'completed', 45)",
          [callSid, `+1555000000${index}`],
          (error) => error ? reject(error) : resolve(),
        );
      });
      await new Promise((resolve, reject) => {
        db.db.run(
          "INSERT INTO call_states (call_sid, state, data) VALUES (?, 'call_created', ?)",
          [callSid, createdData],
          (error) => error ? reject(error) : resolve(),
        );
      });
      await new Promise((resolve, reject) => {
        db.db.run(
          "INSERT INTO call_outcomes (call_sid, disposition) VALUES (?, 'tax_refund_status_answered')",
          [callSid],
          (error) => error ? reject(error) : resolve(),
        );
      });
    };
    for (let index = 1; index <= 6; index += 1) await insertCall(index);

    const rows = await db.getCallTemplateOutcomeAnalytics(templateId, { hours: 24 * 30 });
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].calls_total), 6);
    assert.equal(rows[0].disposition, "tax_refund_status_answered");
    assert.match(rows[0].day, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(Number(rows[0].calls_missing_agent_version), 0);
    assert.equal("speko_agent_id" in rows[0], false);
    assert.equal("speko_agent_version" in rows[0], false);
  });

  it("atomically advances sequence numbers and ignores duplicate or stale events", async () => {
    const callSid = "speko_internal_test";
    assert.deepEqual(
      await db.advanceSpekoCallSequence({
        call_sid: callSid,
        sequence_number: 4,
      }),
      { advanced: true },
    );
    assert.deepEqual(
      await db.advanceSpekoCallSequence({
        call_sid: callSid,
        sequence_number: 4,
      }),
      { advanced: false },
    );
    assert.deepEqual(
      await db.advanceSpekoCallSequence({
        call_sid: callSid,
        sequence_number: 3,
      }),
      { advanced: false },
    );
    assert.deepEqual(
      await db.advanceSpekoCallSequence({
        call_sid: callSid,
        sequence_number: 5,
      }),
      { advanced: true },
    );
  });

  it("stores call and leg mappings and deduplicates safe human call-control events", async () => {
    await db.saveSpekoHumanCall({ call: {
      id: "human-call-1", direction: "outbound", status: "ringing",
      legs: [{ controlId: "opaque-browser-leg", kind: "browser", brokerId: "broker-1", status: "ringing", phoneNumber: "+15551234567" }],
    } });
    assert.equal((await db.getSpekoHumanCallLeg({ control_id: "opaque-browser-leg" })).call_id, "human-call-1");
    const event = {
      event_id: "human-event-1", call_id: "human-call-1", control_id: "opaque-browser-leg",
      event_type: "call.answered", occurred_at: "2026-01-01T00:00:00.000Z",
      details: { status: "active", digits: "1234", phoneNumber: "+15551234567" },
    };
    assert.deepEqual(await db.recordSpekoHumanCallEvent(event), { inserted: true });
    assert.deepEqual(await db.recordSpekoHumanCallEvent(event), { inserted: false });
    await db.recordSpekoHumanCallEvent({ ...event, event_id: "human-event-old", event_type: "call.ringing", occurred_at: "2025-12-31T23:59:00.000Z" });
    await db.recordSpekoHumanCallEvent({ ...event, event_id: "human-event-undated", event_type: "call.ringing", occurred_at: null });
    const row = await new Promise((resolve, reject) => db.db.get(
      "SELECT safe_details FROM speko_human_call_events WHERE event_id=?", [event.event_id], (err, result) => err ? reject(err) : resolve(result),
    ));
    assert.deepEqual(JSON.parse(row.safe_details), { status: "active" });
    const call = await db.getSpekoHumanCall({ call_id: "human-call-1" });
    assert.equal(call.status, "active");
    assert.equal(call.legs[0].status, "active");
    assert.equal(call.latest_event_id, event.event_id);
    assert.equal(call.latest_event_at, event.occurred_at);
    assert.equal(call.legs[0].latest_event_at, event.occurred_at);
    assert.equal(JSON.stringify(call).includes("+15551234567"), false);

    await db.saveSpekoHumanCall({ call: {
      id: "human-call-undated-first", status: "initiating",
      legs: [{ controlId: "undated-first-leg", kind: "browser", brokerId: "broker-1", status: "initiating" }],
    } });
    await db.recordSpekoHumanCallEvent({
      event_id: "undated-first-event", call_id: "human-call-undated-first",
      control_id: "undated-first-leg", event_type: "call.ringing",
    });
    const undatedFirst = await db.getSpekoHumanCall({ call_id: "human-call-undated-first" });
    assert.equal(undatedFirst.status, "ringing");
    assert.equal(undatedFirst.latest_event_id, "undated-first-event");
  });

  it("keeps an attributed, payload-free administrator control audit", async () => {
    const id = await db.startSpekoHumanCallControlAudit({
      operation: "dtmf", call_id: "human-call-audit", control_id: "opaque-control",
      actor_hint: "operator-7", actor_source: "named_admin_token", request_id: "request-7", digits: "9876",
    });
    await db.finishSpekoHumanCallControlAudit({ id, status: "failed", error_code: "speko_provider_timeout" });
    const [row] = await db.listSpekoHumanCallControlAudit({ call_id: "human-call-audit", limit: 10 });
    assert.equal(row.status, "failed");
    assert.equal(row.actor_hint, "operator-7");
    assert.equal(row.actor_source, "named_admin_token");
    assert.equal(JSON.stringify(row).includes("9876"), false);
  });

  it("enforces an explicit one-to-one broker to Telegram owner assignment", async () => {
    await db.setSpekoHumanBrokerOwner({
      broker_id: "broker-assigned", telegram_user_id: "100200300", assigned_by: "ops-admin",
    });
    const owner = await db.getSpekoHumanBrokerOwner({ telegram_user_id: "100200300" });
    assert.equal(owner.broker_id, "broker-assigned");
    assert.equal(owner.telegram_user_id, "100200300");
    assert.equal(owner.assigned_by, "ops-admin");
    await db.saveSpekoHumanCall({ call: {
      id: "owned-call", direction: "outbound", status: "ringing",
      legs: [{ controlId: "owned-browser", kind: "browser", brokerId: "broker-assigned", status: "ringing" }],
    } });
    assert.equal(await db.isSpekoHumanCallOwnedByBroker({ call_id: "owned-call", broker_id: "broker-assigned" }), true);
    assert.equal(await db.isSpekoHumanCallOwnedByBroker({ call_id: "owned-call", broker_id: "broker-other" }), false);
    await assert.rejects(db.setSpekoHumanBrokerOwner({ broker_id: "broker-other", telegram_user_id: "100200300" }));
    assert.equal(await db.deleteSpekoHumanBrokerOwner({ broker_id: "broker-assigned" }), 1);
  });

  it("serializes in-flight event sequences and releases failed claims for retry", async () => {
    const callSid = "speko_internal_claim_test";
    const firstClaim = await db.claimSpekoCallSequence({
      call_sid: callSid,
      sequence_number: 10,
      event_key: "webhook-10",
    });
    assert.equal(firstClaim.claimed, true);

    const overlapping = await db.claimSpekoCallSequence({
      call_sid: callSid,
      sequence_number: 11,
      event_key: "webhook-11",
    });
    assert.equal(overlapping.claimed, false);
    assert.equal(overlapping.busy, true);

    await db.releaseSpekoCallSequenceClaim({
      call_sid: callSid,
      sequence_number: 10,
      event_key: "webhook-10",
    });
    const retryClaim = await db.claimSpekoCallSequence({
      call_sid: callSid,
      sequence_number: 11,
      event_key: "webhook-11",
    });
    assert.equal(retryClaim.claimed, true);
    assert.deepEqual(
      await db.finishSpekoCallSequence({
        call_sid: callSid,
        sequence_number: 11,
        event_key: "webhook-11",
      }),
      { advanced: true },
    );
    assert.equal(await db.getSpekoCallSequence({ call_sid: callSid }), 11);
    assert.deepEqual(
      await db.claimSpekoCallSequence({
        call_sid: callSid,
        sequence_number: 10,
        event_key: "old-webhook",
      }),
      { claimed: false, stale: true, busy: false },
    );
  });

  it("deduplicates webhook notifications and fences delivery updates with atomic claims", async () => {
    const callSid = "notification_claim_test";
    await new Promise((resolve, reject) => {
      db.db.run(
        "INSERT INTO calls (call_sid, phone_number, user_chat_id) VALUES (?, ?, ?)",
        [callSid, "+15551234567", "chat-1"],
        (error) => error ? reject(error) : resolve(),
      );
    });

    const firstId = await db.createEnhancedWebhookNotification(
      callSid,
      "call_completed",
      "chat-1",
      "normal",
      { dedupeKey: "speko-event:stable-key" },
    );
    const unrelatedId = await db.createEnhancedWebhookNotification(
      callSid,
      "call_ringing",
      "chat-1",
      "normal",
      { dedupeKey: "speko-event:another-key" },
    );
    assert.notEqual(unrelatedId, firstId);
    const duplicateId = await db.createEnhancedWebhookNotification(
      callSid,
      "call_completed",
      "chat-1",
      "normal",
      { dedupeKey: "speko-event:stable-key" },
    );
    assert.equal(duplicateId, firstId);
    assert.equal(await db.updateEnhancedWebhookNotification(unrelatedId, "sent"), 1);

    const secondDb = new Database();
    secondDb.dbPath = dbPath;
    await secondDb.initialize();
    const claims = await Promise.all([
      db.claimEnhancedPendingWebhookNotifications(10, 5, 30000),
      secondDb.claimEnhancedPendingWebhookNotifications(10, 5, 30000),
    ]);
    const claimed = claims.flatMap((result) => result.notifications);
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].id, firstId);
    assert.equal(await db.updateEnhancedWebhookNotification(firstId, "sent", null, null, {
      lockToken: "stale-token",
    }), 0);
    assert.equal(await db.updateEnhancedWebhookNotification(firstId, "sent", null, null, {
      lockToken: claimed[0].lock_token,
    }), 1);
    assert.equal((await db.getWebhookNotificationStatusSummary()).pending, 0);
    await new Promise((resolve) => secondDb.db.close(() => resolve()));
  });

  it("quarantines expired in-flight notification leases as uncertain", async () => {
    const callSid = "notification_expired_lease_test";
    await new Promise((resolve, reject) => {
      db.db.run(
        "INSERT INTO calls (call_sid, phone_number, user_chat_id) VALUES (?, ?, ?)",
        [callSid, "+15551234568", "chat-2"],
        (error) => error ? reject(error) : resolve(),
      );
    });
    const notificationId = await db.createEnhancedWebhookNotification(
      callSid,
      "call_failed",
      "chat-2",
    );
    const [claimed] = (await db.claimEnhancedPendingWebhookNotifications()).notifications;
    assert.equal(claimed.id, notificationId);
    await new Promise((resolve, reject) => {
      db.db.run(
        "UPDATE webhook_notifications SET locked_until = datetime('now', '-1 minute') WHERE id = ?",
        [notificationId],
        (error) => error ? reject(error) : resolve(),
      );
    });

    const result = await db.claimEnhancedPendingWebhookNotifications();
    assert.equal(result.expired, 1);
    assert.equal(result.notifications.length, 0);
    const summary = await db.getWebhookNotificationStatusSummary();
    assert.equal(summary.failed, 1);
    assert.equal(summary.delivery_unknown, 1);
    assert.equal(await db.updateEnhancedWebhookNotification(notificationId, "sent", null, null, {
      lockToken: claimed.lock_token,
    }), 0);
  });

  it("adds claim and dedupe columns to an existing notification table", async () => {
    const legacyPath = path.join(
      os.tmpdir(),
      `voicednut-notification-migration-${Date.now()}-${Math.random()}.sqlite`,
    );
    let legacyDb;
    let migratedDb;
    try {
      legacyDb = await new Promise((resolve, reject) => {
        const handle = new sqlite3.Database(legacyPath, (error) =>
          error ? reject(error) : resolve(handle),
        );
      });
      await new Promise((resolve, reject) => {
        legacyDb.run(
          `CREATE TABLE webhook_notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            call_sid TEXT NOT NULL,
            notification_type TEXT NOT NULL,
            telegram_chat_id TEXT NOT NULL,
            status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'failed', 'retrying')),
            error_message TEXT,
            retry_count INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            last_attempt_at DATETIME,
            next_attempt_at DATETIME,
            sent_at DATETIME,
            delivery_time_ms INTEGER,
            telegram_message_id INTEGER,
            priority TEXT DEFAULT 'normal'
          )`,
          (error) => error ? reject(error) : resolve(),
        );
      });
      await new Promise((resolve) => legacyDb.close(() => resolve()));
      legacyDb = null;

      migratedDb = new Database();
      migratedDb.dbPath = legacyPath;
      await migratedDb.initialize();
      const columns = await new Promise((resolve, reject) => {
        migratedDb.db.all(
          "PRAGMA table_info(webhook_notifications)",
          (error, rows) => error ? reject(error) : resolve(rows || []),
        );
      });
      const names = new Set(columns.map((column) => column.name));
      for (const column of ["dedupe_key", "lock_token", "locked_at", "locked_until"]) {
        assert.equal(names.has(column), true);
      }
    } finally {
      if (legacyDb) await new Promise((resolve) => legacyDb.close(() => resolve()));
      if (migratedDb?.db) await new Promise((resolve) => migratedDb.db.close(() => resolve()));
      [legacyPath, `${legacyPath}-wal`, `${legacyPath}-shm`].forEach((file) => {
        try {
          fs.unlinkSync(file);
        } catch (_) {}
      });
    }
  });

  it("allows only one concurrent reservation for a repeated outbound idempotency key", async () => {
    const attempts = await Promise.all([
      db.reserveOutboundCallIdempotency({
        idempotency_key: "speko-concurrent-key",
        provider: "speko",
        request_hash: "same-request",
      }),
      db.reserveOutboundCallIdempotency({
        idempotency_key: "speko-concurrent-key",
        provider: "speko",
        request_hash: "same-request",
      }),
    ]);
    assert.equal(attempts.filter((attempt) => attempt.reserved).length, 1);
    assert.equal(attempts.filter((attempt) => !attempt.reserved).length, 1);
  });

  it("uses an expiring application attempt lease to block concurrent retries", async () => {
    const claims = await Promise.all([
      db.claimOutboundCallAttempt({
        idempotency_key: "speko-attempt-lease",
        lease_seconds: 60,
      }),
      db.claimOutboundCallAttempt({
        idempotency_key: "speko-attempt-lease",
        lease_seconds: 60,
      }),
    ]);
    assert.equal(claims.filter((claim) => claim.claimed).length, 1);
    assert.equal(claims.filter((claim) => !claim.claimed).length, 1);
    await db.releaseOutboundCallAttempt({
      idempotency_key: "speko-attempt-lease",
    });
    assert.deepEqual(
      await db.claimOutboundCallAttempt({
        idempotency_key: "speko-attempt-lease",
        lease_seconds: 60,
      }),
      { claimed: true },
    );
  });

  it("allows only one concurrent Speko call reconciliation per call", async () => {
    const claims = await Promise.all([
      db.claimSpekoReconciliation({ call_sid: "speko_reconcile_1" }),
      db.claimSpekoReconciliation({ call_sid: "speko_reconcile_1" }),
    ]);
    assert.equal(claims.filter((claim) => claim.claimed).length, 1);
    assert.equal(claims.filter((claim) => !claim.claimed).length, 1);
    await db.releaseSpekoReconciliation({ call_sid: "speko_reconcile_1" });
    assert.deepEqual(
      await db.claimSpekoReconciliation({ call_sid: "speko_reconcile_1" }),
      { claimed: true },
    );
  });

  it("resolves a persisted Speko session to its Voicednut call record", async () => {
    await db.createCall({
      call_sid: "speko_tool_lookup_test",
      phone_number: "+12015550100",
      prompt: "Support",
      first_message: "Hello",
      user_chat_id: null,
      direction: "outbound",
    });
    await db.updateCallState("speko_tool_lookup_test", "call_created", {
      provider: "speko",
      provider_metadata: { speko_session_id: "speko_session_tool_test" },
      speko_agent_id: "agent_tool_test",
    });

    const call = await db.getSpekoCallBySessionId("speko_session_tool_test");
    assert.equal(call.call_sid, "speko_tool_lookup_test");
    assert.equal(call.provider, "speko");
    assert.equal(call.speko_agent_id, "agent_tool_test");
    assert.equal(await db.getSpekoCallBySessionId("unknown_session"), null);
  });

  it("aggregates Speko call metrics without returning metric payloads", async () => {
    await db.createCall({
      call_sid: "speko_metrics_test",
      phone_number: "+12015550100",
      prompt: "Support",
      first_message: "Hello",
      user_chat_id: null,
      direction: "outbound",
    });
    await db.addCallMetric("speko_metrics_test", "speko_webhook_event", 1, {
      event_type: "call.status",
      status: "completed",
      session_id: "session_metrics_test",
      sensitive_payload: "must not be returned",
    });
    await db.addCallMetric("speko_metrics_test", "speko_call_duration_seconds", 42, {
      event_type: "call.report",
    });
    await db.addCallMetricOnce("speko_metrics_test", "speko_call_created", 1, {
      event_type: "call.pre_call",
    });
    await db.addCallMetricOnce("speko_metrics_test", "speko_call_created", 1, {
      event_type: "call.pre_call",
    });

    const metrics = await db.getSpekoOperationalMetrics(24);
    assert.equal(metrics.period_hours, 24);
    assert.deepEqual(
      metrics.events.map((event) => [event.event, event.count, event.total]),
      [
        ["call.pre_call", 1, 1],
        ["call.status:completed", 1, 1],
        ["speko_call_duration_seconds", 1, 42],
      ],
    );
    assert.equal(JSON.stringify(metrics).includes("must not be returned"), false);
    assert.equal((await db.getSpekoOperationalMetrics(9999)).period_hours, 720);
  });
});
