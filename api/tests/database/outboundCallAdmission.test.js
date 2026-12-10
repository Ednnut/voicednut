const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Database = require("../../db/db");

describe("outbound call admission", () => {
  let db;
  let dbPath;

  beforeEach(async () => {
    dbPath = path.join(os.tmpdir(), `voicednut-call-admission-${Date.now()}-${Math.random()}.sqlite`);
    db = new Database();
    db.dbPath = dbPath;
    await db.initialize();
  });

  afterEach(async () => {
    if (db?.db) await new Promise((resolve) => db.db.close(resolve));
    [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].forEach((file) => {
      try { fs.unlinkSync(file); } catch (_) {}
    });
  });

  function input({ id, actor, destination, daily = 10, concurrency = 1, cooldown = 600000 }) {
    return {
      idempotency_key: id,
      actor_key: actor.repeat(64).slice(0, 64),
      destination_key: destination.repeat(64).slice(0, 64),
      daily_limit: daily,
      concurrency_limit: concurrency,
      destination_cooldown_ms: cooldown,
    };
  }

  it("atomically enforces per-operator concurrency, daily limits, and destination cooldown", async () => {
    const first = await db.reserveOutboundCallAdmission(input({ id: "attempt-owner-a-001", actor: "a", destination: "1" }));
    assert.equal(first.reserved, true);

    const concurrent = await db.reserveOutboundCallAdmission(input({ id: "attempt-owner-a-002", actor: "a", destination: "2" }));
    assert.equal(concurrent.reserved, false);
    assert.equal(concurrent.reason, "concurrency_limit");

    const destinationCooldown = await db.reserveOutboundCallAdmission(input({ id: "attempt-owner-b-001", actor: "b", destination: "1" }));
    assert.equal(destinationCooldown.reserved, false);
    assert.equal(destinationCooldown.reason, "destination_cooldown");

    await db.completeOutboundCallAdmission({ idempotency_key: "attempt-owner-a-001", status: "failed" });
    const next = await db.reserveOutboundCallAdmission(input({ id: "attempt-owner-a-003", actor: "a", destination: "2" }));
    assert.equal(next.reserved, true);
  });

  it("applies a separate daily budget to each operator", async () => {
    const first = await db.reserveOutboundCallAdmission(input({ id: "attempt-daily-owner-a", actor: "a", destination: "1", daily: 1, cooldown: 0 }));
    assert.equal(first.reserved, true);
    const limited = await db.reserveOutboundCallAdmission(input({ id: "attempt-daily-owner-a-2", actor: "a", destination: "2", daily: 1, concurrency: 10, cooldown: 0 }));
    assert.equal(limited.reason, "daily_limit");
    const otherOwner = await db.reserveOutboundCallAdmission(input({ id: "attempt-daily-owner-b", actor: "b", destination: "2", daily: 1, concurrency: 10, cooldown: 0 }));
    assert.equal(otherOwner.reserved, true);
  });

  it("paginates transcript reads without changing the default internal read", async () => {
    const callSid = "call_transcript_page_test";
    await db.createCall({
      call_sid: callSid,
      phone_number: "+12015550123",
      prompt: "Test",
      first_message: "Hello",
      user_chat_id: "transcript-owner",
    });
    for (let index = 1; index <= 3; index += 1) {
      await new Promise((resolve, reject) => {
        db.db.run(
          "INSERT INTO call_transcripts (call_sid, speaker, message, interaction_count) VALUES (?, 'ai', ?, ?)",
          [callSid, `line ${index}`, index],
          (error) => error ? reject(error) : resolve(),
        );
      });
    }

    const page = await db.getCallTranscripts(callSid, { limit: 2, offset: 1 });
    assert.deepEqual(page.map((entry) => entry.message), ["line 2", "line 3"]);
    assert.equal(await db.getCallTranscriptCount(callSid), 3);
    assert.equal((await db.getCallTranscripts(callSid)).length, 3);
  });

  it("summarizes call latency and transcript persistence SLO signals", async () => {
    const callSid = "call_quality_metrics_summary_test";
    await db.createCall({
      call_sid: callSid,
      phone_number: "+12015550123",
      prompt: "Test",
      first_message: "Hello",
      user_chat_id: "quality-owner",
    });
    await db.addCallMetric(callSid, "first_assistant_audio_ms", 900, {
      provider: "twilio", direction: "inbound", runtime: "tts", threshold_ms: 800,
    });
    await db.addCallMetric(callSid, "first_assistant_audio_ms", 600, {
      provider: "twilio", direction: "inbound", runtime: "tts", threshold_ms: 800,
    });
    await db.addCallMetric(callSid, "transcript_persistence_failure", 1, {
      failure_scope: "transcript_write", speaker: "user",
    });

    const summary = await db.getCallQualityMetricsSummary(24);
    assert.equal(summary.first_assistant_audio.samples, 2);
    assert.equal(summary.first_assistant_audio.average_ms, 750);
    assert.equal(summary.first_assistant_audio.p95_ms, 900);
    assert.equal(summary.first_assistant_audio.by_provider[0].slo_breaches, 1);
    assert.equal(summary.transcript_persistence_failures, 1);
  });
});
