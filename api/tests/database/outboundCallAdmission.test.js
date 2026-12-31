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

  it("creates composite indexes for customer-agent search and call timelines", async () => {
    for (const index of [
      "idx_customer_agents_organization_name",
      "idx_call_transcripts_call_sid_timestamp",
      "idx_legacy_transcripts_call_sid_timestamp",
      "idx_call_states_call_sid_sequence",
    ]) {
      assert.equal(await db.indexExists(index), true, `${index} should be available after initialization`);
    }
  });

  it("persists operator preferences across database reads", async () => {
    await db.setOperatorPreferences("operator-1", {
      layout: "expanded",
      transcript_turns: 5,
      notification_level: "urgent",
      language: "fr",
    });
    assert.deepEqual(await db.getOperatorPreferences("operator-1"), {
      layout: "expanded",
      transcript_turns: 5,
      notification_level: "urgent",
      language: "fr",
    });
  });

  async function insertCustomerUsage({ organizationId, keyHash, callSid, status = "reserved" }) {
    await db.createCall({
      call_sid: callSid,
      phone_number: "+12015550123",
      prompt: "Test",
      first_message: "Hello",
      user_chat_id: "customer-usage-test",
    });
    await new Promise((resolve, reject) => {
      db.db.run("PRAGMA foreign_keys = OFF", (error) => error ? reject(error) : resolve());
    });
    await new Promise((resolve, reject) => {
      db.db.run(`
        INSERT INTO customer_call_usage (
          organization_id, user_id, customer_agent_id, idempotency_key_hash,
          request_hash, call_sid, provider, status
        ) VALUES (?, ?, ?, ?, ?, ?, 'speko', ?)
      `, [organizationId, "test-user", "test-agent", keyHash, "b".repeat(64), callSid, status], (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await new Promise((resolve, reject) => {
      db.db.run("PRAGMA foreign_keys = ON", (error) => error ? reject(error) : resolve());
    });
  }

  function getCustomerUsage(callSid) {
    return new Promise((resolve, reject) => {
      db.db.get(
        "SELECT status, duration_seconds FROM customer_call_usage WHERE call_sid = ?",
        [callSid],
        (error, row) => error ? reject(error) : resolve(row || null),
      );
    });
  }

  it("distinguishes a new customer call reservation from a repeated idempotency key", async () => {
    await new Promise((resolve, reject) => {
      db.db.run("PRAGMA foreign_keys = OFF", (error) => error ? reject(error) : resolve());
    });
    const payload = {
      organization_id: "org_same_customer_call_key",
      user_id: "user-1",
      customer_agent_id: "agent-1",
      customer_agent_version_id: "version-1",
      idempotency_key_hash: "e".repeat(64),
      request_hash: "f".repeat(64),
      call_sid: `speko_${"1".repeat(32)}`,
      daily_limit: 2,
    };

    const first = await db.reserveCustomerCallUsage(payload);
    const replay = await db.reserveCustomerCallUsage(payload);

    assert.equal(first.reserved, true);
    assert.equal(first.row.status, "reserved");
    assert.equal(replay.reserved, false);
    assert.equal(replay.row.status, "reserved");
    assert.equal(replay.row.call_sid, payload.call_sid);
  });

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

  it("keeps persisted call status monotonic under concurrent stale webhook updates", async () => {
    const callSid = "call_status_transition_guard_test";
    await db.createCall({
      call_sid: callSid,
      phone_number: "+12015550123",
      prompt: "Test",
      first_message: "Hello",
      user_chat_id: "status-owner",
    });
    await db.updateCallStatus(callSid, "completed", {
      duration: 31,
      ended_at: "2026-12-25T12:00:00.000Z",
      twilio_status: "completed",
      error_code: null,
      call_summary: "Final summary",
    });
    await Promise.all([
      db.updateCallStatus(callSid, "ringing", {
        duration: 2,
        started_at: "2026-12-25T11:59:00.000Z",
        twilio_status: "ringing",
        error_code: "stale_ringing",
        call_summary: "Stale ringing summary",
      }),
      db.updateCallStatus(callSid, "initiated", {
        duration: 3,
        twilio_status: "initiated",
        error_code: "stale_initiated",
      }),
      db.updateCallStatus(callSid, "busy", {
        duration: 4,
        ended_at: "2026-12-25T11:58:00.000Z",
        twilio_status: "busy",
        error_code: "stale_busy",
      }),
    ]);

    const call = await db.getCall(callSid);
    assert.equal(call.status, "completed");
    assert.equal(call.duration, 31);
    assert.equal(call.ended_at, "2026-12-25T12:00:00.000Z");
    assert.equal(call.twilio_status, "completed");
    assert.equal(call.error_code, null);
    assert.equal(call.call_summary, "Final summary");

    await db.updateCallStatus(callSid, "completed", { answer_delay: 7 });
    const enrichedCall = await db.getCall(callSid);
    assert.equal(enrichedCall.status, "completed");
    assert.equal(enrichedCall.answer_delay, 7);

    const upgradeCallSid = "call_status_terminal_upgrade_test";
    await db.createCall({
      call_sid: upgradeCallSid,
      phone_number: "+12015550124",
      prompt: "Test",
      first_message: "Hello",
      user_chat_id: "status-owner",
    });
    await db.updateCallStatus(upgradeCallSid, "failed", {
      duration: 5,
      twilio_status: "failed",
      error_code: "provider_failure",
    });
    await db.updateCallStatus(upgradeCallSid, "completed", {
      allow_terminal_upgrade: true,
      duration: 18,
      twilio_status: "completed",
      error_code: null,
    });
    const upgradedCall = await db.getCall(upgradeCallSid);
    assert.equal(upgradedCall.status, "completed");
    assert.equal(upgradedCall.duration, 18);
    assert.equal(upgradedCall.twilio_status, "completed");
    assert.equal(upgradedCall.error_code, null);
  });

  it("allows uncertain customer attempts to reconcile without overwriting terminal outcomes", async () => {
    const organizationId = "org_customer_usage_transition";
    const keyHash = "a".repeat(64);
    const callSid = "speko_customer_usage_transition";
    await insertCustomerUsage({ organizationId, keyHash, callSid });

    assert.equal(await db.updateCustomerCallUsageStatus(organizationId, keyHash, "uncertain"), 1);
    assert.equal(await db.updateCustomerCallUsageStatus(organizationId, keyHash, "submitted"), 1);
    assert.equal(await db.updateCustomerCallUsageForCall(callSid, "completed", 31), 1);
    assert.equal(await db.updateCustomerCallUsageStatus(organizationId, keyHash, "submitted"), 0);
    assert.equal(await db.updateCustomerCallUsageStatus(organizationId, keyHash, "uncertain"), 0);
    assert.equal(await db.updateCustomerCallUsageStatus(organizationId, keyHash, "failed"), 0);
    assert.deepEqual(await getCustomerUsage(callSid), { status: "completed", duration_seconds: 31 });
  });

  it("keeps completed status when stale failures arrive and permits failed-to-completed correction", async () => {
    const completedCallSid = "speko_customer_usage_completed_first";
    await insertCustomerUsage({
      organizationId: "org_customer_usage_completed_first",
      keyHash: "c".repeat(64),
      callSid: completedCallSid,
      status: "completed",
    });
    assert.equal(await db.updateCustomerCallUsageForCall(completedCallSid, "failed", 42), 1);
    assert.deepEqual(await getCustomerUsage(completedCallSid), { status: "completed", duration_seconds: 42 });

    const correctedCallSid = "speko_customer_usage_failed_correction";
    await insertCustomerUsage({
      organizationId: "org_customer_usage_failed_correction",
      keyHash: "d".repeat(64),
      callSid: correctedCallSid,
      status: "failed",
    });
    assert.equal(await db.updateCustomerCallUsageForCall(correctedCallSid, "completed", 18), 1);
    assert.deepEqual(await getCustomerUsage(correctedCallSid), { status: "completed", duration_seconds: 18 });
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
    await db.addCallMetric(callSid, "first_assistant_audio_ms", 900, {
      provider: "twilio", direction: "inbound", runtime: "tts", threshold_ms: 1000,
    });
    await db.addCallMetric(callSid, "transcript_persistence_failure", 1, {
      failure_scope: "transcript_write", speaker: "user",
    });
    await db.addCallMetric(callSid, "first_assistant_audio_missing", 1, {
      provider: "twilio", direction: "outbound",
    });
    await db.addCallMetric(callSid, "voice_response_latency_ms", 600, {
      provider: "twilio", direction: "inbound", runtime: "tts", interaction_index: 1,
    });
    await db.addCallMetric(callSid, "voice_response_latency_ms", 900, {
      provider: "twilio", direction: "inbound", runtime: "tts", interaction_index: 2,
    });
    await db.addCallMetric(callSid, "voice_response_audio_missing", 1, {
      provider: "twilio", direction: "inbound", runtime: "tts", interaction_index: 3,
    });
    await db.addCallMetric(callSid, "voice_tts_generation", 1, {
      provider: "twilio", direction: "inbound", runtime: "legacy", success: false,
    });
    await db.addCallMetric(callSid, "voice_tts_generation", 1, {
      provider: "plivo", direction: "outbound", runtime: "legacy", success: true,
    });
    await db.addCallMetric(callSid, "voice_tts_failure", 1, {
      provider: "vonage", direction: "outbound", runtime: "legacy", failure_scope: "speech_synthesis",
    });
    await db.addCallMetric(callSid, "asr_confidence", 0.8, {
      provider: "twilio", stt_provider: "deepgram", direction: "inbound",
    });
    await db.addCallMetric(callSid, "asr_confidence", 0.6, {
      provider: "plivo", stt_provider: "deepgram", direction: "outbound",
    });
    await db.addCallMetric(callSid, "asr_confidence_missing", 1, {
      provider: "twilio", stt_provider: "deepgram", direction: "inbound",
    });
    await db.addCallMetric(callSid, "tool_execution_latency_ms", 125, {
      provider: "twilio", tool: "lookup_customer", outcome: "success",
    });
    await db.addCallMetric(callSid, "tool_execution_latency_ms", 375, {
      provider: "twilio", tool: "lookup_customer", outcome: "failure",
    });

    const summary = await db.getCallQualityMetricsSummary(24);
    assert.equal(summary.first_assistant_audio.samples, 3);
    assert.equal(summary.first_assistant_audio.total_samples, 3);
    assert.equal(summary.first_assistant_audio.sample_window_truncated, false);
    assert.equal(summary.first_assistant_audio.calls_without_audio, 1);
    assert.equal(summary.first_assistant_audio.eligible_calls, 4);
    assert.equal(summary.first_assistant_audio.audio_coverage_percent, 75);
    assert.equal(summary.voice_response_latency.samples, 2);
    assert.equal(summary.voice_response_latency.p95_ms, 900);
    assert.equal(summary.voice_response_latency.target_ms, 800);
    assert.equal(summary.voice_response_latency.turns_without_audio, 1);
    assert.equal(summary.voice_response_latency.eligible_turns, 3);
    assert.equal(summary.voice_response_latency.audio_coverage_percent, 66.7);
    assert.equal(summary.voice_response_latency.p95_complete, false);
    assert.equal(summary.voice_response_latency.target_p95_met, false);
    assert.equal(summary.first_assistant_audio.average_ms, 800);
    assert.equal(summary.first_assistant_audio.p95_ms, 900);
    assert.equal(summary.first_assistant_audio.by_provider[0].slo_breaches, 1);
    assert.equal(summary.first_assistant_audio.by_provider[0].slo_threshold_ms, 800);
    assert.equal(summary.first_assistant_audio.by_provider[0].count, 2);
    assert.equal(summary.first_assistant_audio.by_provider[1].slo_breaches, 0);
    assert.equal(summary.first_assistant_audio.by_provider[1].slo_threshold_ms, 1000);
    assert.equal(summary.first_assistant_audio.by_provider[1].count, 1);
    assert.equal(summary.transcript_persistence_failures, 1);
    assert.deepEqual(summary.asr_confidence, {
      samples: 2,
      missing: 1,
      eligible: 3,
      coverage_percent: 66.7,
      average: 0.7,
      by_provider: [
        { provider: "plivo", stt_provider: "deepgram", samples: 1, average: 0.6 },
        { provider: "twilio", stt_provider: "deepgram", samples: 1, average: 0.8 },
      ],
    });
    assert.equal(summary.tts_attempts, 3);
    assert.equal(summary.tts_failures, 2);
    assert.equal(summary.tts_successes, 1);
    assert.equal(summary.tts_failure_rate_percent, 66.7);
    assert.deepEqual(summary.tts_by_provider, [
      { provider: "plivo", attempts: 1, failures: 0, successes: 1, failure_rate_percent: 0 },
      { provider: "twilio", attempts: 1, failures: 1, successes: 0, failure_rate_percent: 100 },
      { provider: "vonage", attempts: 1, failures: 1, successes: 0, failure_rate_percent: 100 },
    ]);
    assert.equal(summary.tool_execution_latency.samples, 2);
    assert.equal(summary.tool_execution_latency.average_ms, 250);
    assert.deepEqual(summary.tool_execution_latency.by_dimension, [
      { provider: "twilio", tool: "lookup_customer", outcome: "failure", samples: 1, average_ms: 375, max_ms: 375 },
      { provider: "twilio", tool: "lookup_customer", outcome: "success", samples: 1, average_ms: 125, max_ms: 125 },
    ]);
  });

  it("returns an empty provider TTS summary and unknown rate when no attempts exist", async () => {
    const summary = await db.getCallQualityMetricsSummary(24);
    assert.equal(summary.tts_attempts, 0);
    assert.equal(summary.tts_failures, 0);
    assert.equal(summary.tts_successes, 0);
    assert.equal(summary.tts_failure_rate_percent, null);
    assert.deepEqual(summary.tts_by_provider, []);
  });

  it("persists ambiguous provider outcomes and clears the marker only after explicit completion", async () => {
    const idempotencyKey = "outbound_uncertain_twilio_1";
    const requestHash = "request-hash-1";
    assert.deepEqual(await db.reserveOutboundCallIdempotency({
      idempotency_key: idempotencyKey,
      provider: "twilio",
      request_hash: requestHash,
    }), { reserved: true });

    assert.equal(await db.markOutboundCallIdempotencyUncertain({
      idempotency_key: idempotencyKey,
      provider: "twilio",
      uncertainty_code: "twilio_provider_timeout",
    }), 1);
    const stored = await db.getOutboundCallIdempotency(idempotencyKey);
    assert.equal(stored.status, "pending");
    assert.equal(stored.outcome_uncertain, 1);
    assert.equal(stored.uncertainty_code, "twilio_provider_timeout");
    assert.ok(stored.uncertain_at);

    await db.completeOutboundCallIdempotency({
      idempotency_key: idempotencyKey,
      provider: "twilio",
      request_hash: requestHash,
      call_sid: "CA_reconciled",
      status: "completed",
      response_payload: { call_status: "queued", provider: "twilio" },
    });
    const completed = await db.getOutboundCallIdempotency(idempotencyKey);
    assert.equal(completed.status, "completed");
    assert.equal(completed.outcome_uncertain, 0);
    assert.equal(completed.uncertainty_code, null);
    assert.equal(completed.uncertain_at, null);
  });
});
