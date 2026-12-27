const assert = require("node:assert/strict");
const Database = require("../../db/db");

describe("call job status summary", () => {
  let db;

  beforeEach(async () => {
    db = new Database();
    db.dbPath = ":memory:";
    await db.initialize();
  });

  afterEach(async () => {
    if (db?.db) {
      await new Promise((resolve) => db.db.close(() => resolve()));
    }
  });

  it("counts queue states and open dead letters", async () => {
    const pendingId = await db.createCallJob("outbound_call", {}, new Date(Date.now() + 60000).toISOString());
    const runningId = await db.createCallJob("callback_call", {}, new Date().toISOString());
    const failedId = await db.createCallJob("callback_call", {}, new Date().toISOString());
    const failedLockAt = new Date().toISOString();
    await new Promise((resolve, reject) => {
      db.db.run("UPDATE call_jobs SET status='running', locked_at=? WHERE id=?", [failedLockAt, failedId], (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await db.completeCallJob(failedId, "failed", "test failure", failedLockAt);
    await new Promise((resolve, reject) => {
      db.db.run("UPDATE call_jobs SET status='running' WHERE id=?", [runningId], (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await db.moveCallJobToDlq(
      { id: failedId, job_type: "callback_call", payload: "{}", attempts: 1 },
      "ambiguous_outbound_outcome",
      "provider outcome unknown",
    );
    await db.reserveOutboundCallIdempotency({
      idempotency_key: "status-summary-uncertain-call",
      provider: "twilio",
      request_hash: "request-hash",
    });
    await db.markOutboundCallIdempotencyUncertain({
      idempotency_key: "status-summary-uncertain-call",
      provider: "twilio",
      uncertainty_code: "twilio_provider_timeout",
    });

    const summary = await db.getCallJobStatusSummary();
    assert.deepEqual(summary, {
      pending: 1,
      running: 1,
      completed: 0,
      failed: 1,
      open_dead_letters: 1,
      overdue_pending: 0,
      oldest_overdue_pending_seconds: 0,
      stale_running: 0,
      oldest_stale_running_seconds: 0,
      stale_running_threshold_seconds: 300,
      uncertain_outbound_calls: 1,
      oldest_uncertain_outbound_call_seconds: 0,
    });
    assert.ok(pendingId > 0);
  });

  it("reports overdue pending and stale running ages without exposing job details", async () => {
    const overdueId = await db.createCallJob("outbound_call", { private: true }, new Date().toISOString());
    const futureId = await db.createCallJob("outbound_call", {}, new Date(Date.now() + 60000).toISOString());
    const staleId = await db.createCallJob("callback_call", {}, new Date().toISOString());
    const freshId = await db.createCallJob("callback_call", {}, new Date().toISOString());
    const update = (sql, id) => new Promise((resolve, reject) => {
      db.db.run(sql, [id], (error) => error ? reject(error) : resolve());
    });
    await update("UPDATE call_jobs SET run_at=datetime('now', '-12 minutes') WHERE id=?", overdueId);
    await update("UPDATE call_jobs SET status='running', updated_at=datetime('now', '-9 minutes') WHERE id=?", staleId);
    await update("UPDATE call_jobs SET status='running', updated_at=datetime('now', '-1 minutes') WHERE id=?", freshId);

    const summary = await db.getCallJobStatusSummary({ staleAfterMs: 300000 });

    assert.equal(summary.overdue_pending, 1);
    assert.ok(summary.oldest_overdue_pending_seconds >= 700);
    assert.equal(summary.stale_running, 1);
    assert.ok(summary.oldest_stale_running_seconds >= 500);
    assert.equal(summary.stale_running_threshold_seconds, 300);
    assert.equal(summary.uncertain_outbound_calls, 0);
    assert.equal(Object.hasOwn(summary, "idempotency_keys"), false);
    assert.equal(Object.hasOwn(summary, "request_hashes"), false);
    assert.equal(Object.hasOwn(summary, "job_ids"), false);
    assert.equal(Object.hasOwn(summary, "payloads"), false);
    assert.ok(futureId > 0);
  });
});
