const assert = require("node:assert/strict");
const Database = require("../../db/db");

describe("database retention cleanup", () => {
  let db;

  beforeEach(async () => {
    db = new Database();
    db.dbPath = ":memory:";
    await db.initialize();
  });

  afterEach(async () => {
    if (db?.db) await new Promise((resolve) => db.db.close(resolve));
  });

  function run(sql, params = []) {
    return new Promise((resolve, reject) => {
      db.db.run(sql, params, function (error) {
        if (error) reject(error);
        else resolve(this.changes || 0);
      });
    });
  }

  function get(sql, params = []) {
    return new Promise((resolve, reject) => {
      db.db.get(sql, params, (error, row) => error ? reject(error) : resolve(row || null));
    });
  }

  it("binds the retention period and preserves records outside each cleanup rule", async () => {
    await run(`
      INSERT INTO service_health_logs (service_name, status, timestamp)
      VALUES ('retention-test', 'old', datetime('now', '-31 days')),
             ('retention-test', 'recent', datetime('now', '-1 day'))
    `);
    await db.createCall({
      call_sid: "retention_test_call",
      phone_number: "+12015550123",
      prompt: "test",
      first_message: "hello",
      user_chat_id: "retention-test",
    });
    await run("UPDATE calls SET created_at=datetime('now', '-31 days') WHERE call_sid=?", ["retention_test_call"]);
    await run(`
      INSERT INTO call_states (call_sid, state, timestamp)
      VALUES ('retention_test_call', 'old', datetime('now', '-31 days')),
             ('retention_test_call', 'recent', datetime('now', '-1 day'))
    `);

    const oldCompletedJob = await db.createCallJob("retention_test", { kind: "completed" });
    const oldPendingJob = await db.createCallJob("retention_test", { kind: "pending" });
    await run(`UPDATE call_jobs SET status='completed', updated_at=datetime('now', '-31 days') WHERE id=?`, [oldCompletedJob]);
    await run(`UPDATE call_jobs SET updated_at=datetime('now', '-31 days') WHERE id=?`, [oldPendingJob]);

    await db.reserveOutboundCallIdempotency({
      idempotency_key: "retention-old-uncertain-call",
      provider: "twilio",
      request_hash: "retention-request-hash",
    });
    await db.markOutboundCallIdempotencyUncertain({
      idempotency_key: "retention-old-uncertain-call",
      provider: "twilio",
      uncertainty_code: "twilio_provider_timeout",
    });
    await run(`UPDATE outbound_call_idempotency SET updated_at=datetime('now', '-31 days') WHERE idempotency_key=?`, [
      "retention-old-uncertain-call",
    ]);

    await run(`
      INSERT INTO webhook_notifications (call_sid, notification_type, telegram_chat_id, status, created_at)
      VALUES ('retention_test_call', 'retention-test', '1', 'sent', datetime('now', '-8 days')),
             ('retention_test_call', 'retention-test', '2', 'pending', datetime('now', '-8 days'))
    `);
    await run(`
      INSERT INTO user_sessions (telegram_chat_id, last_activity)
      VALUES ('retention-old', datetime('now', '-91 days')),
             ('retention-recent', datetime('now', '-89 days'))
    `);

    const result = await db.cleanupOldRecords(30);

    assert.equal(result.days_kept, 30);
    assert.equal(result.breakdown.call_jobs, 1);
    assert.equal(result.breakdown.webhook_notifications, 1);
    assert.equal(result.breakdown.user_sessions, 1);
    assert.equal(await get("SELECT id FROM service_health_logs WHERE service_name='retention-test' AND status='old'"), null);
    assert.ok(await get("SELECT id FROM service_health_logs WHERE service_name='retention-test' AND status='recent'"));
    assert.equal(await get("SELECT id FROM call_states WHERE call_sid=? AND state='old'", ["retention_test_call"]), null);
    assert.ok(await get("SELECT id FROM call_states WHERE call_sid=? AND state='recent'", ["retention_test_call"]));
    assert.ok(await db.getCall("retention_test_call"), "call rows are outside this cleanup routine");
    assert.equal(await db.getCallJob(oldCompletedJob), null);
    assert.ok(await db.getCallJob(oldPendingJob), "pending jobs must remain recoverable regardless of age");
    assert.equal(
      (await db.getOutboundCallIdempotency("retention-old-uncertain-call"))?.outcome_uncertain,
      1,
      "unresolved uncertain call keys must not expire and permit a duplicate dispatch",
    );
    assert.equal(await get("SELECT id FROM webhook_notifications WHERE status='sent' AND notification_type='retention-test'"), null);
    assert.ok(await get("SELECT id FROM webhook_notifications WHERE status='pending' AND notification_type='retention-test'"));
    assert.equal(await get("SELECT id FROM user_sessions WHERE telegram_chat_id='retention-old'"), null);
    assert.ok(await get("SELECT id FROM user_sessions WHERE telegram_chat_id='retention-recent'"));
  });

  it("rejects invalid retention periods before issuing cleanup queries", async () => {
    for (const days of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "30'); DROP TABLE calls; --"]) {
      await assert.rejects(db.cleanupOldRecords(days), {
        name: "TypeError",
        message: "daysToKeep must be a positive safe integer",
      });
    }
    assert.ok(await get("SELECT name FROM sqlite_master WHERE type='table' AND name='calls'"));
  });
});
