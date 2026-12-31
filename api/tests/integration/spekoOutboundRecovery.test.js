const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const Database = require("../../db/db");
const sqlite3 = require("sqlite3").verbose();
const { buildCustomerAgentConfiguration, digestAgentConfiguration } = require("../../agents/agentConfiguration");

const config = require("../../config");
const providerState = require("../../providers/providerState");
const priorProvider = providerState.getActiveCallProvider();
const priorSpekoConfig = { ...config.speko };
const priorInboundRoutes = config.inbound.routes;
const priorHostname = config.server?.hostname;
config.server.hostname = "api.example.test";
Object.assign(config.speko, {
  enabled: true,
  apiKey: "speko-test-key",
  agentId: "agent_test",
  phoneNumber: "+12015550199",
  webhookSecret: `whsec_${Buffer.from("speko-test-secret").toString("base64")}`,
  requestTimeoutMs: 30000,
  maxDurationSeconds: 300,
  ringTimeoutSeconds: 45,
});
providerState.setActiveCallProvider("speko");
const { __testables } = require("../../app");
__testables.syncRuntimeProviderMirrors();

function outboundPayload(idempotencyKey) {
  return {
    number: "+12015550123",
    prompt: "Help the caller with their appointment.",
    first_message: "Hello, how can I help?",
    idempotency_key: idempotencyKey,
    preferred_provider: "speko",
  };
}

function fakeAdapter({ uncertainFirst = false } = {}) {
  const state = { dialCount: 0, recoveryCount: 0, session: null, threw: false, spekoOptions: null, callOptions: null };
  return {
    state,
    async createOrRecoverCall(options) {
      if (options.reconcile) {
        state.recoveryCount += 1;
        return state.session;
      }
      state.dialCount += 1;
      state.spekoOptions = options.spekoOptions;
      state.callOptions = options;
      state.session = {
        sessionId: `session_${options.callId}`,
        status: "dialing",
        raw: { callControlId: "control_test", metadata: options.spekoOptions?.metadata || {} },
      };
      if (uncertainFirst && !state.threw) {
        state.threw = true;
        const error = new Error("simulated timeout after provider acceptance");
        error.code = "speko_dial_timeout";
        error.uncertain = true;
        throw error;
      }
      return state.session;
    },
  };
}

describe("Speko outbound call recovery", () => {
  let db;
  let dbPath;

  beforeEach(async () => {
    // Other API integration files exercise provider switches against the shared
    // app singleton. Re-select and mirror SPEKO for every test in this suite.
    providerState.setActiveCallProvider("speko");
    __testables.syncRuntimeProviderMirrors();
    Object.assign(config.speko, priorSpekoConfig, {
      enabled: true,
      apiKey: "speko-test-key",
      agentId: "agent_test",
      phoneNumber: "+12015550199",
      webhookSecret: `whsec_${Buffer.from("speko-test-secret").toString("base64")}`,
      requestTimeoutMs: 30000,
      maxDurationSeconds: 300,
      ringTimeoutSeconds: 45,
    });
    dbPath = path.join(
      os.tmpdir(),
      `voicednut-speko-outbound-${Date.now()}-${Math.random()}.sqlite`,
    );
    db = new Database();
    db.dbPath = dbPath;
    await db.initialize();
    __testables.setDbForTests(db);
  });

  afterEach(async () => {
    __testables.setSpekoVoiceAdapterForTests(null);
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (db?.db) await new Promise((resolve) => db.db.close(() => resolve()));
    __testables.setDbForTests(null);
    Object.assign(config.speko, priorSpekoConfig);
    config.inbound.routes = priorInboundRoutes;
    [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].forEach((file) => {
      try { fs.unlinkSync(file); } catch (_) {}
    });
  });

  it("persists the selected operator-template configuration with the call-created version state", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const templateId = await db.createCallTemplate({
      name: "Template snapshot",
      prompt: "Use the saved operator instructions.",
      first_message: "Use the saved greeting.",
      voice_model: "saved_voice_model",
    });
    const payload = {
      ...outboundPayload("operator-agent-configuration-snapshot"),
      script_id: templateId,
      script_version: 1,
    };

    const result = await __testables.placeOutboundCall(
      payload,
      "api.example.test",
    );
    const state = await db.getLatestCallState(result.callId, "call_created");

    assert.equal(Number(state.script_id), templateId);
    assert.equal(state.script_version, 1);
    assert.equal(state.speko_agent_id, "agent_test");
    assert.equal(
      state.agent_configuration_snapshot.instructions.system_prompt,
      "Use the saved operator instructions.",
    );
    assert.equal(
      state.agent_configuration_snapshot.voice.model_preference,
      "saved_voice_model",
    );
  });

  it("loads the requested historical operator-template snapshot instead of current template data", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const templateId = await db.createCallTemplate({
      name: "Version-pinned template",
      prompt: "Current template instructions.",
      first_message: "Current template greeting.",
      version: 2,
      speko_agent_id: "agent_current",
      speko_agent_version: 2,
    });
    const versionOne = __testables.normalizeScriptTemplateRecord({
      id: templateId,
      name: "Version-pinned template",
      prompt: "Saved v1 instructions.",
      first_message: "Saved v1 greeting.",
      version: 1,
      speko_agent_id: "agent_v1",
      speko_agent_version: 1,
    });
    await db.saveCallTemplateVersion(
      templateId,
      1,
      __testables.buildCallTemplateVersionSnapshot(versionOne),
      { reason: "test_v1" },
    );

    const result = await __testables.placeOutboundCall({
      ...outboundPayload("operator-historical-snapshot"),
      prompt: "Unpinned request prompt.",
      first_message: "Unpinned request greeting.",
      script_id: templateId,
      script_version: 1,
    }, "api.example.test");
    const createdState = await db.getLatestCallState(result.callId, "call_created");

    assert.equal(adapter.state.callOptions.systemPrompt, "Saved v1 instructions.");
    assert.equal(adapter.state.callOptions.firstMessage, "Saved v1 greeting.");
    assert.equal(adapter.state.spekoOptions.agentId, "agent_v1");
    assert.equal(createdState.script_version, 1);
    assert.equal(createdState.speko_agent_id, "agent_v1");
    assert.equal(
      createdState.agent_configuration_snapshot.instructions.system_prompt,
      "Saved v1 instructions.",
    );
  });

  it("rebuilds runtime configuration from legacy snapshot fields when its projection is malformed", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const templateId = await db.createCallTemplate({
      name: "Malformed projection template",
      prompt: "Current instructions.",
      first_message: "Current greeting.",
      version: 2,
    });
    const versionOne = __testables.normalizeScriptTemplateRecord({
      id: templateId,
      name: "Malformed projection template",
      prompt: "Saved v1 instructions.",
      first_message: "Saved v1 greeting.",
      version: 1,
    });
    const snapshot = __testables.buildCallTemplateVersionSnapshot(versionOne);
    snapshot.agent_configuration.workflows.payment.messages = null;
    await db.saveCallTemplateVersion(
      templateId,
      1,
      snapshot,
      { reason: "malformed_projection_test" },
    );

    const result = await __testables.placeOutboundCall({
      ...outboundPayload("operator-malformed-projection-fallback"),
      script_id: templateId,
      script_version: 1,
    }, "api.example.test");
    const createdState = await db.getLatestCallState(result.callId, "call_created");

    assert.equal(adapter.state.callOptions.systemPrompt, "Saved v1 instructions.");
    assert.equal(adapter.state.callOptions.firstMessage, "Saved v1 greeting.");
    assert.equal(
      createdState.agent_configuration_snapshot.instructions.system_prompt,
      "Saved v1 instructions.",
    );
    assert.deepEqual(
      createdState.agent_configuration_snapshot.workflows.payment.messages,
      { start: null, success: null, failure: null, retry: null },
    );
  });

  it("does not label current template configuration as a missing historical version", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const templateId = await db.createCallTemplate({
      name: "Legacy version without snapshot",
      prompt: "Current instructions.",
      first_message: "Current greeting.",
      version: 2,
    });
    const payload = {
      ...outboundPayload("operator-missing-historical-snapshot"),
      prompt: "Payload-pinned v1 instructions.",
      first_message: "Payload-pinned v1 greeting.",
      script_id: templateId,
      script_version: 1,
    };

    const result = await __testables.placeOutboundCall(payload, "api.example.test");
    const createdState = await db.getLatestCallState(result.callId, "call_created");

    assert.equal(adapter.state.callOptions.systemPrompt, "Payload-pinned v1 instructions.");
    assert.equal(adapter.state.callOptions.firstMessage, "Payload-pinned v1 greeting.");
    assert.equal(createdState.script_version, 1);
    assert.equal(createdState.agent_configuration_snapshot, null);
  });

  it("stores, retries, dead-letters, and safely replays lifecycle inbox events", async () => {
    const payload = { type: "call.status", data: { session_id: "session_inbox", sequence: 5 } };
    const raw = JSON.stringify(payload);
    const inserted = await db.enqueueSpekoWebhookInbox({
      event_id: "evt_inbox_replay",
      event_type: payload.type,
      session_id: "session_inbox",
      sequence_number: 5,
      payload_json: raw,
    });
    assert.equal(inserted.inserted, true);
    assert.equal((await db.enqueueSpekoWebhookInbox({ event_id: "evt_inbox_replay", event_type: payload.type, payload_json: raw })).inserted, false);
    const claim = await db.claimSpekoWebhookInboxEvent("evt_inbox_replay", 30);
    assert.equal(claim.status, "processing");
    assert.deepEqual(claim.payload, payload);
    assert.deepEqual(await db.retrySpekoWebhookInboxEvent("evt_inbox_replay", "safe_error", 1, {
      leaseToken: claim.lease_token,
    }), {
      status: "dead_letter", attempts: 1, next_attempt_seconds: null,
    });
    assert.equal(await db.retrySpekoWebhookInboxEvent("evt_inbox_replay", "worker_generic_error", 8, {
      leaseToken: claim.lease_token,
    }), null);
    const deadLetter = await db.listSpekoWebhookInbox({ status: "dead_letter" });
    assert.equal(deadLetter.length, 1);
    assert.equal(deadLetter[0].last_error_code, "safe_error");
    assert.equal(deadLetter[0].payload_json, undefined);
    assert.equal(await db.replaySpekoWebhookInboxEvent("evt_inbox_replay"), 1);
    const replayClaim = await db.claimSpekoWebhookInboxEvent("evt_inbox_replay", 30);
    assert.equal(replayClaim.status, "processing");
    assert.equal(await db.completeSpekoWebhookInboxEvent("evt_inbox_replay", replayClaim.lease_token), 1);
    assert.equal((await db.listSpekoWebhookInbox({ status: "processed" })).length, 1);
  });

  it("fences stale webhook inbox workers after an expired lease is reclaimed", async () => {
    await db.enqueueSpekoWebhookInbox({
      event_id: "evt_inbox_lease_fence",
      event_type: "call.status",
      payload_json: "{}",
    });
    const staleClaim = await db.claimSpekoWebhookInboxEvent("evt_inbox_lease_fence", 30);
    assert.ok(staleClaim?.lease_token);
    await new Promise((resolve, reject) => db.db.run(
      "UPDATE speko_webhook_inbox SET lease_until=datetime('now','-1 second') WHERE event_id=?",
      ["evt_inbox_lease_fence"],
      (error) => error ? reject(error) : resolve(),
    ));

    const currentClaim = await db.claimSpekoWebhookInboxEvent("evt_inbox_lease_fence", 30);
    assert.ok(currentClaim?.lease_token);
    assert.notEqual(currentClaim.lease_token, staleClaim.lease_token);
    assert.equal(await db.completeSpekoWebhookInboxEvent("evt_inbox_lease_fence", staleClaim.lease_token), 0);
    assert.equal(await db.retrySpekoWebhookInboxEvent("evt_inbox_lease_fence", "stale_worker", 8, {
      leaseToken: staleClaim.lease_token,
    }), null);
    assert.equal(await db.renewSpekoWebhookInboxEventLease(
      "evt_inbox_lease_fence", staleClaim.lease_token, 30,
    ), 0);

    const currentRow = await db.getSpekoWebhookInboxEvent("evt_inbox_lease_fence");
    assert.equal(currentRow.status, "processing");
    assert.equal(currentRow.attempts, 2);
    assert.equal(await db.renewSpekoWebhookInboxEventLease(
      "evt_inbox_lease_fence", currentClaim.lease_token, 30,
    ), 1);
    assert.equal(await db.completeSpekoWebhookInboxEvent(
      "evt_inbox_lease_fence", currentClaim.lease_token,
    ), 1);
  });

  it("adds the webhook inbox lease token to an existing database", async () => {
    const legacyPath = path.join(
      os.tmpdir(),
      `voicednut-speko-legacy-inbox-${Date.now()}-${Math.random()}.sqlite`,
    );
    const legacyConnection = new sqlite3.Database(legacyPath);
    await new Promise((resolve, reject) => legacyConnection.run(`
      CREATE TABLE speko_webhook_inbox (
        event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        session_id TEXT,
        request_id TEXT,
        sequence_number INTEGER,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        lease_until DATETIME,
        last_error_code TEXT,
        received_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        processed_at DATETIME,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `, (error) => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => legacyConnection.close(
      (error) => error ? reject(error) : resolve(),
    ));

    const migrated = new Database();
    migrated.dbPath = legacyPath;
    try {
      await migrated.initialize();
      const columns = await new Promise((resolve, reject) => migrated.db.all(
        "PRAGMA table_info(speko_webhook_inbox)",
        (error, rows) => error ? reject(error) : resolve(rows || []),
      ));
      assert.ok(columns.some((column) => column.name === "lease_token"));
    } finally {
      if (migrated.db) await new Promise((resolve) => migrated.db.close(() => resolve()));
      [legacyPath, `${legacyPath}-wal`, `${legacyPath}-shm`].forEach((file) => {
        try { fs.unlinkSync(file); } catch (_) {}
      });
    }
  });

  it("jitters webhook inbox backoff within bounds and caps the maximum delay", async () => {
    async function retryAtAttempt(eventId, attempt, random) {
      await db.enqueueSpekoWebhookInbox({ event_id: eventId, event_type: "call.status", payload_json: "{}" });
      const claim = await db.claimSpekoWebhookInboxEvent(eventId, 30);
      await new Promise((resolve, reject) => db.db.run(
        "UPDATE speko_webhook_inbox SET attempts=? WHERE event_id=?", [attempt, eventId],
        (error) => error ? reject(error) : resolve(),
      ));
      return db.retrySpekoWebhookInboxEvent(eventId, "bounded_error", 12, {
        random,
        leaseToken: claim.lease_token,
      });
    }
    const low = await retryAtAttempt("evt_inbox_jitter_low", 4, () => 0);
    const high = await retryAtAttempt("evt_inbox_jitter_high", 4, () => 1);
    const capped = await retryAtAttempt("evt_inbox_jitter_cap", 8, () => 1);
    assert.equal(low.next_attempt_seconds, 13);
    assert.equal(high.next_attempt_seconds, 19);
    assert.ok(low.next_attempt_seconds < high.next_attempt_seconds);
    assert.equal(capped.next_attempt_seconds, 300);
  });

  it("looks up a bounded internal support timeline without returning call secrets", async () => {
    const requestId = "support_request_123";
    const callSid = "speko_support_call_123";
    const privateKey = "private_idempotency_key";
    await db.createCall({
      call_sid: callSid,
      phone_number: "+12015550123",
      prompt: "private call prompt",
      first_message: "private greeting",
      user_chat_id: "test-user",
      direction: "outbound",
    });
    await db.updateCallState(callSid, "call_created", {
      provider: "speko",
      request_id: requestId,
      provider_metadata: { speko_session_id: "speko_support_session_123", request_id: requestId },
    });
    await db.reserveOutboundCallIdempotency({ idempotency_key: privateKey, provider: "speko" });
    await db.completeOutboundCallIdempotency({
      idempotency_key: privateKey,
      provider: "speko",
      call_sid: callSid,
      status: "completed",
    });
    await db.updateCallState(callSid, "speko_reconciliation", {
      outcome: "complete",
      attempted_at: "2026-01-01T00:00:00Z",
      reconciled_at: "2026-01-01T00:00:01Z",
    });
    await db.enqueueSpekoWebhookInbox({
      event_id: "speko_support_event_123",
      event_type: "call.status",
      session_id: "speko_support_session_123",
      request_id: requestId,
      payload: { private_provider_payload: "must not be returned" },
    });

    const result = await db.getSpekoSupportReference(requestId);
    assert.equal(result.call_count, 1);
    assert.equal(result.calls[0].call_id, callSid);
    assert.equal(result.calls[0].session_id, "speko_support_session_123");
    assert.equal(result.calls[0].attempt_status, "completed");
    assert.equal(result.calls[0].reconciliation_status, "complete");
    assert.equal(result.webhook_event_count, 1);
    assert.equal(result.webhook_events[0].event_id, "speko_support_event_123");
    assert.doesNotMatch(JSON.stringify(result), /12015550123|private call prompt|private greeting|private_idempotency_key|must not be returned/);

    const missing = await db.getSpekoSupportReference("support_request_missing");
    assert.equal(missing.call_count, 0);
    assert.equal(missing.webhook_event_count, 0);
  });

  it("summarizes Speko release blockers without returning call or webhook identifiers", async () => {
    await db.reserveOutboundCallIdempotency({
      idempotency_key: "release-pending-private-key",
      provider: "speko",
    });
    await db.enqueueSpekoWebhookInbox({
      event_id: "release-private-event-id",
      event_type: "call.status",
      session_id: "release-private-session-id",
      payload_json: JSON.stringify({ type: "call.status", data: { session_id: "release-private-session-id" } }),
    });

    const summary = await db.getSpekoReleaseReadinessCounts();
    assert.equal(summary.outbound_attempts.pending, 1);
    assert.equal(summary.webhook_inbox.pending, 1);
    assert.doesNotMatch(JSON.stringify(summary), /release-pending-private-key|release-private-event-id|release-private-session-id/);
  });

  it("summarizes recent sequence-gap health events without exposing call identifiers", async () => {
    await db.logServiceHealth("speko", "webhook_sequence_gap", {
      call_id: "private-call-id",
      session_id: "private-session-id",
      expected_sequence: 3,
      received_sequence: 5,
    });
    await db.logServiceHealth("speko", "webhook_sequence_gap_reconciliation_failed", {
      call_id: "private-call-id",
      code: "private-provider-error",
    });
    await db.logServiceHealth("other", "webhook_sequence_gap", { call_id: "other-call" });

    const summary = await db.getSpekoReleaseReadinessCounts();
    assert.equal(summary.sequence_gaps.period_hours, 24);
    assert.equal(summary.sequence_gaps.observed, 1);
    assert.equal(summary.sequence_gaps.reconciliation_failures, 1);
    assert.ok(summary.sequence_gaps.last_observed_at);
    assert.doesNotMatch(JSON.stringify(summary), /private-call-id|private-session-id|private-provider-error|other-call/);
  });

  it("persists recording lifecycle states without storing signed recording URLs", async () => {
    const callSid = "speko_recording_lifecycle_test";
    const signedUrl = "https://recording.example.test/private?signature=secret";
    await db.createCall({
      call_sid: callSid,
      phone_number: "+12015550123",
      prompt: "test prompt",
      first_message: "hello",
      user_chat_id: "test-user",
      direction: "outbound",
    });
    const cases = [
      ["pending", { status: "pending", duration_ms: null }],
      ["ready", { status: "ready", duration_ms: 12500 }],
      ["failed", { status: "failed", duration_ms: null }],
      ["timed_out", { status: "timed_out", duration_ms: null }],
      ["unsupported", { status: "unsupported", duration_ms: null }],
    ];

    for (const [sequence, [expectedStatus, recording]] of cases.entries()) {
      await __testables.handleSpekoCallRecording(callSid, "speko_session_recording", {
        sequence: sequence + 1,
        recording,
        recording_url: signedUrl,
        occurred_at: "2026-11-24T00:00:00.000Z",
      });
      const state = await db.getLatestCallState(callSid, "speko_call_recording");
      assert.equal(state.status, expectedStatus);
      assert.equal(state.sequence, sequence + 1);
      assert.equal(state.recording_url_available, true);
      assert.equal(state.duration_ms, recording.duration_ms);
      assert.doesNotMatch(JSON.stringify(state), /recording\.example\.test|signature=secret/);
    }
  });

  it("persists separate post-call analysis lifecycle outcomes", async () => {
    const callSid = "speko_analysis_lifecycle_test";
    await db.createCall({
      call_sid: callSid,
      phone_number: "+12015550123",
      prompt: "test prompt",
      first_message: "hello",
      user_chat_id: "test-user",
      direction: "outbound",
    });
    const statuses = ["pending", "processing", "completed", "failed", "timed_out", "unsupported"];
    for (const [index, status] of statuses.entries()) {
      await __testables.handleSpekoCallAnalysis(callSid, "speko_session_analysis", {
        sequence: index + 1,
        analysis: { status },
        summary: "bounded summary",
      });
      const state = await db.getLatestCallState(callSid, "speko_call_analysis");
      assert.equal(state.analysis_status, status);
      assert.equal(state.sequence, index + 1);
    }
  });

  it("persists a completed call report, deduplicates transcript turns, and omits recording URLs", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const created = await __testables.placeOutboundCall(
      outboundPayload("report-transcript-persistence"),
      "api.example.test",
    );
    const createdState = await db.getLatestCallState(created.callId, "call_created");
    const sessionId = createdState.provider_metadata.speko_session_id;
    const signedRecordingUrl = "https://recording.example.test/private?signature=secret";
    const report = {
      sequence: 4,
      contact: "connected",
      outcome: "The caller confirmed the appointment.",
      summary: "Appointment reminder acknowledged.",
      duration_seconds: 42,
      transcript: {
        entries: [
          { source: "user", text: "I can attend Tuesday." },
          { source: "agent", text: "Thank you. I have confirmed Tuesday." },
        ],
      },
      recording_url: signedRecordingUrl,
      recording_url_expires_at: "2026-12-03T01:45:00.000Z",
    };

    await __testables.handleSpekoCallReport(
      created.callId,
      sessionId,
      report,
      { runPostCallSideEffects: false },
    );
    await __testables.handleSpekoCallReport(
      created.callId,
      sessionId,
      report,
      { runPostCallSideEffects: false },
    );

    const savedCall = await db.getCall(created.callId);
    assert.equal(savedCall.status, "completed");
    const transcripts = await db.getCallTranscripts(created.callId);
    assert.deepEqual(transcripts.map(({ speaker, message }) => ({ speaker, message })), [
      { speaker: "user", message: "I can attend Tuesday." },
      { speaker: "ai", message: "Thank you. I have confirmed Tuesday." },
    ]);
    const savedReport = await db.getLatestCallState(created.callId, "speko_call_report");
    assert.equal(savedReport.summary, "Appointment reminder acknowledged.");
    assert.equal(savedReport.outcome, "The caller confirmed the appointment.");
    assert.equal(savedReport.duration_seconds, 42);
    assert.equal(savedReport.transcript_count, 2);
    assert.equal(savedReport.recording_url_available, true);
    assert.doesNotMatch(JSON.stringify(savedReport), /recording\.example\.test|signature=secret/);
  });

  it("recovers an accepted call after a timeout without placing another call", async () => {
    const adapter = fakeAdapter({ uncertainFirst: true });
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const payload = outboundPayload("recover-after-timeout");

    await assert.rejects(
      __testables.placeOutboundCall(payload, "api.example.test", "original-support-ref"),
      { uncertain: true, code: "speko_dial_timeout" },
    );
    const recovered = await __testables.placeOutboundCall(payload, "api.example.test", "retry-support-ref");
    const replay = await __testables.placeOutboundCall(payload, "api.example.test");

    assert.equal(recovered.provider, "speko");
    assert.equal(recovered.callId, replay.callId);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(adapter.state.dialCount, 1);
    assert.equal(adapter.state.recoveryCount, 1);
    assert.equal(recovered.requestId, "original-support-ref");
    const createdState = await db.getLatestCallState(recovered.callId, "call_created");
    assert.equal(createdState.request_id, "original-support-ref");
  });

  it("blocks non-allowlisted Speko staging destinations before reserving or dialing", async () => {
    const priorNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "test";
    config.speko.workspaceEnvironment = "staging";
    config.speko.stagingTestNumber = "+12015550123";
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const payload = outboundPayload("staging-destination-guard-test");
    payload.number = "+12015550999";

    try {
      await assert.rejects(
        __testables.placeOutboundCall(payload, "api.example.test"),
        (error) => error.code === "speko_staging_destination_not_allowed",
      );
      const row = await new Promise((resolve, reject) => {
        db.db.get(
          "SELECT COUNT(*) AS count FROM outbound_call_idempotency",
          (error, result) => error ? reject(error) : resolve(result),
        );
      });
      assert.equal(adapter.state.dialCount, 0);
      assert.equal(row.count, 0);
    } finally {
      if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = priorNodeEnv;
    }
  });

  it("rejects a changed payload under an uncertain attempt key before reconciliation or redial", async () => {
    const adapter = fakeAdapter({ uncertainFirst: true });
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const originalPayload = {
      ...outboundPayload("uncertain-payload-bound-attempt"),
      speko_agent_id: "agent_original",
      speko_agent_version: 4,
      voice_model: "voice_original",
      speko_options: { locale: "en-US", metadata: { campaign: "support" } },
    };

    await assert.rejects(
      __testables.placeOutboundCall(originalPayload, "api.example.test"),
      { uncertain: true, code: "speko_dial_timeout" },
    );
    const changedPayloads = [
      { ...originalPayload, number: "+12015550999" },
      { ...originalPayload, speko_agent_id: "agent_different" },
      { ...originalPayload, speko_agent_version: 5 },
      { ...originalPayload, voice_model: "voice_different" },
      { ...originalPayload, speko_options: { locale: "en-US", metadata: { campaign: "sales" } } },
    ];
    for (const changedPayload of changedPayloads) {
      await assert.rejects(
        __testables.placeOutboundCall(changedPayload, "api.example.test"),
        { code: "idempotency_conflict", status: 409 },
      );
    }

    assert.equal(adapter.state.dialCount, 1);
    assert.equal(adapter.state.recoveryCount, 0);
    const reorderedPayload = {
      preferred_provider: originalPayload.preferred_provider,
      first_message: originalPayload.first_message,
      idempotency_key: originalPayload.idempotency_key,
      number: originalPayload.number,
      prompt: originalPayload.prompt,
      speko_options: { metadata: { campaign: "support" }, locale: "en-US" },
      speko_agent_version: originalPayload.speko_agent_version,
      speko_agent_id: originalPayload.speko_agent_id,
      voice_model: originalPayload.voice_model,
    };
    const recovered = await __testables.placeOutboundCall(reorderedPayload, "api.example.test");
    assert.equal(recovered.provider, "speko");
    assert.equal(adapter.state.dialCount, 1);
    assert.equal(adapter.state.recoveryCount, 1);
  });

  it("does not retry existing attempts without a verifiable v2 request hash", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const attempts = [
      { key: "legacy-missing-hash-attempt", requestHash: null },
      { key: "legacy-v1-hash-attempt", requestHash: "a".repeat(64) },
    ];
    for (const attempt of attempts) {
      const payload = outboundPayload(attempt.key);
      await db.reserveOutboundCallIdempotency({
        idempotency_key: payload.idempotency_key,
        provider: "speko",
        request_hash: attempt.requestHash,
      });
      await assert.rejects(
        __testables.placeOutboundCall(payload, "api.example.test"),
        { code: "idempotency_conflict", status: 409 },
      );
    }
    assert.equal(adapter.state.dialCount, 0);
    assert.equal(adapter.state.recoveryCount, 0);
  });

  it("reports a terminal failed attempt instead of mislabeling it in progress", async () => {
    const state = { dialCount: 0, recoveryCount: 0 };
    __testables.setSpekoVoiceAdapterForTests({
      async createOrRecoverCall(options) {
        if (options.reconcile) state.recoveryCount += 1;
        else state.dialCount += 1;
        const error = new Error("provider rate limit");
        error.code = "rate_limited";
        error.status = 429;
        error.retryable = true;
        throw error;
      },
    });
    const payload = outboundPayload("terminal-failure-retry-blocked");

    await assert.rejects(
      __testables.placeOutboundCall(payload, "api.example.test"),
      { code: "rate_limited", status: 429 },
    );
    assert.equal((await db.getOutboundCallIdempotency(payload.idempotency_key)).status, "failed");
    await assert.rejects(
      __testables.placeOutboundCall(payload, "api.example.test"),
      { code: "idempotency_failed", status: 409, uncertain: false },
    );

    assert.equal(state.dialCount, 1);
    assert.equal(state.recoveryCount, 0);
  });

  it("allows only one concurrent submission for the same Speko idempotency key", async () => {
    const adapter = fakeAdapter();
    let signalStarted;
    let releaseDial;
    const started = new Promise((resolve) => { signalStarted = resolve; });
    const dialGate = new Promise((resolve) => { releaseDial = resolve; });
    const createOrRecoverCall = adapter.createOrRecoverCall.bind(adapter);
    adapter.createOrRecoverCall = async (options) => {
      if (options.reconcile) return createOrRecoverCall(options);
      signalStarted();
      await dialGate;
      return createOrRecoverCall(options);
    };
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const payload = outboundPayload("concurrent-speko-attempt");
    const firstAttempt = __testables.placeOutboundCall(payload, "api.example.test");
    await started;

    await assert.rejects(
      __testables.placeOutboundCall(payload, "api.example.test"),
      { code: "idempotency_in_progress", status: 409 },
    );
    releaseDial();
    await firstAttempt;
    assert.equal(adapter.state.dialCount, 1);
  });

  it("marks a missing customer provider record uncertain without submitting a fresh Speko attempt", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const payload = outboundPayload(`customer_${crypto.createHash("sha256")
      .update(`${"org_recovery_record_missing"}:customer-recovery-record-missing`).digest("hex")}`);
    const configuration = buildCustomerAgentConfiguration({
      name: "Customer recovery test",
      system_prompt: payload.prompt,
      first_message: payload.first_message,
    });
    const ownership = {
      organization_id: "org_recovery_record_missing",
      customer_agent_id: "agent_recovery_record_missing",
      customer_agent_version_id: "version-1",
      agent_configuration_snapshot: configuration,
      agent_configuration_digest: digestAgentConfiguration(configuration),
      customer_user_id: "user_recovery_record_missing",
      customer_retry_requires_existing_idempotency: true,
    };

    await assert.rejects(
      __testables.placeOutboundCall(payload, "api.example.test", null, ownership),
      { code: "customer_call_recovery_record_missing", status: 503, uncertain: true },
    );

    assert.equal(adapter.state.dialCount, 0);
    const idempotency = await db.getOutboundCallIdempotency(payload.idempotency_key);
    assert.equal(idempotency.status, "pending");
    assert.equal(idempotency.outcome_uncertain, 1);
    assert.equal(idempotency.uncertainty_code, "customer_call_recovery_record_missing");
  });

  it("recovers an existing uncertain customer attempt through the SPEKO provider idempotency record", async () => {
    const adapter = fakeAdapter({ uncertainFirst: true });
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const organizationId = "org_customer_retry_recovery";
    const rawKey = "customer-retry-recovery-test";
    const customerProviderKey = `customer_${crypto.createHash("sha256")
      .update(`${organizationId}:${rawKey}`).digest("hex")}`;
    const payload = outboundPayload(customerProviderKey);
    const configuration = buildCustomerAgentConfiguration({
      name: "Customer recovery test",
      system_prompt: payload.prompt,
      first_message: payload.first_message,
    });
    const ownership = {
      organization_id: organizationId,
      customer_agent_id: "agent_customer_retry_recovery",
      customer_agent_version_id: "version-1",
      agent_configuration_snapshot: configuration,
      agent_configuration_digest: digestAgentConfiguration(configuration),
      customer_user_id: "user_customer_retry_recovery",
    };

    await assert.rejects(
      __testables.placeOutboundCall(payload, "api.example.test", null, ownership),
      { code: "speko_dial_timeout", uncertain: true },
    );
    const recovered = await __testables.placeOutboundCall(
      payload,
      "api.example.test",
      null,
      { ...ownership, customer_retry_requires_existing_idempotency: true },
    );

    assert.equal(recovered.provider, "speko");
    assert.equal(adapter.state.dialCount, 1);
    assert.equal(adapter.state.recoveryCount, 1);
  });

  it("scopes an outbound idempotency key to each Telegram operator", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const firstPayload = outboundPayload("same-key-different-operators");
    firstPayload.user_chat_id = "operator-one";
    const secondPayload = {
      ...outboundPayload("same-key-different-operators"),
      user_chat_id: "operator-two",
      number: "+12015550124",
    };

    const first = await __testables.placeOutboundCall(firstPayload, "api.example.test");
    const second = await __testables.placeOutboundCall(secondPayload, "api.example.test");

    assert.notEqual(first.callId, second.callId);
    assert.equal(adapter.state.dialCount, 2);
    assert.equal(await db.getOutboundCallIdempotency("same-key-different-operators"), null);
    assert.ok(first.callId.startsWith("speko_"));
    assert.ok(second.callId.startsWith("speko_"));
  });

  it("blocks provider submission when the durable operator daily call limit is reached", async () => {
    const priorLimits = { ...config.outboundLimits.calls };
    Object.assign(config.outboundLimits.calls, {
      perOperatorDaily: 1,
      maxConcurrentPerOperator: 10,
      destinationCooldownMs: 0,
    });
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const firstPayload = outboundPayload("operator-daily-limit-first");
    firstPayload.user_chat_id = "daily-limit-operator";
    const blockedPayload = outboundPayload("operator-daily-limit-second");
    blockedPayload.user_chat_id = "daily-limit-operator";
    blockedPayload.number = "+12015550124";

    try {
      await __testables.placeOutboundCall(firstPayload, "api.example.test");
      await assert.rejects(
        __testables.placeOutboundCall(blockedPayload, "api.example.test"),
        { code: "outbound_call_limit_exceeded", status: 429 },
      );
      assert.equal(adapter.state.dialCount, 1);
    } finally {
      Object.assign(config.outboundLimits.calls, priorLimits);
    }
  });

  it("reconciles when idempotency-result persistence fails after provider acceptance", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const complete = db.completeOutboundCallIdempotency.bind(db);
    let failCompletionOnce = true;
    db.completeOutboundCallIdempotency = async (details) => {
      if (details.status === "completed" && failCompletionOnce) {
        failCompletionOnce = false;
        throw new Error("simulated idempotency persistence failure");
      }
      return complete(details);
    };
    const payload = outboundPayload("recover-after-result-persistence-failure");

    await assert.rejects(
      __testables.placeOutboundCall(payload, "api.example.test"),
      { code: "speko_outcome_unknown", uncertain: true },
    );
    const recovered = await __testables.placeOutboundCall(payload, "api.example.test");

    assert.equal(recovered.provider, "speko");
    assert.equal(adapter.state.dialCount, 1);
    assert.equal(adapter.state.recoveryCount, 1);
    assert.equal((await db.getOutboundCallIdempotency("recover-after-result-persistence-failure")).status, "completed");
  });

  it("persists a sanitized request correlation in Speko session metadata and call state", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const result = await __testables.placeOutboundCall(
      outboundPayload("correlated-success"),
      "api.example.test",
      "safe-support-ref",
    );
    const createdState = await db.getLatestCallState(result.callId, "call_created");
    assert.equal(adapter.state.spekoOptions.metadata.request_id, "safe-support-ref");
    assert.equal(createdState.request_id, "safe-support-ref");
    assert.equal(createdState.provider_metadata.request_id, "safe-support-ref");
  });

  it("rejects reuse of a durable call idempotency key under a different provider", async () => {
    const payload = outboundPayload("provider-bound-attempt");
    await __testables.reserveOutboundCallIdempotency(payload, "speko");

    await assert.rejects(
      __testables.reserveOutboundCallIdempotency(
        payload,
        "twilio",
      ),
      { code: "idempotency_conflict", status: 409 },
    );
  });

  it("blocks a same-key retry after a non-Speko provider outcome is marked uncertain", async () => {
    const payload = outboundPayload("uncertain-twilio-attempt");
    const reservation = await __testables.reserveOutboundCallIdempotency(payload, "twilio");
    assert.equal(reservation.reserved, true);
    assert.equal(await db.markOutboundCallIdempotencyUncertain({
      idempotency_key: reservation.idempotencyKey,
      provider: "twilio",
      uncertainty_code: "twilio_provider_timeout",
    }), 1);

    await assert.rejects(
      __testables.reserveOutboundCallIdempotency(payload, "twilio"),
      { code: "outbound_call_outcome_unknown", status: 503, uncertain: true },
    );
  });

  it("reconciles provider acceptance when local call persistence fails", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const originalUpdateCallState = db.updateCallState.bind(db);
    let failCallCreatedOnce = true;
    db.updateCallState = async (callSid, stateType, statePayload) => {
      if (stateType === "call_created" && failCallCreatedOnce) {
        failCallCreatedOnce = false;
        throw new Error("simulated local persistence failure");
      }
      return originalUpdateCallState(callSid, stateType, statePayload);
    };
    const payload = outboundPayload("recover-after-persistence-failure");

    await assert.rejects(
      __testables.placeOutboundCall(payload, "api.example.test"),
      { code: "outbound_persistence_failed" },
    );
    const recovered = await __testables.placeOutboundCall(payload, "api.example.test");

    assert.equal(recovered.provider, "speko");
    assert.equal(adapter.state.dialCount, 1);
    assert.equal(adapter.state.recoveryCount, 1);
    const idempotency = await db.getOutboundCallIdempotency("recover-after-persistence-failure");
    assert.equal(idempotency.status, "completed");
    assert.ok(await db.getCall(idempotency.call_sid));
  });

  it("creates an idempotent inbound record for a configured Speko route", async () => {
    Object.assign(config.speko, {
      enabled: true,
      inboundEnabled: true,
      inboundPhoneNumber: "+12015550199",
      agentId: "agent_test",
    });
    config.inbound.routes = {
      "+12015550199": {
        user_chat_id: "chat-123",
        prompt: "Inbound support prompt",
        first_message: "Thanks for calling.",
      },
    };
    const event = {
      type: "call.pre_call",
      call_id: "session_inbound_123",
      session_id: "session_inbound_123",
      direction: "inbound",
      from: "+12015550123",
      to: "+12015550199",
      phone_number_id: "pn_inbound_123",
      agent_id: "agent_test",
    };

    const first = await __testables.handleSpekoPreCall(event);
    const callSid = first.metadata.voicednut_call_id;
    const second = await __testables.handleSpekoPreCall(event);
    const call = await db.getCall(callSid);
    const createdState = await db.getLatestCallState(callSid, "call_created");

    assert.equal(second.metadata.voicednut_call_id, callSid);
    assert.equal(call.direction, "inbound");
    assert.equal(call.phone_number, "+12015550123");
    assert.equal(call.user_chat_id, "chat-123");
    assert.equal(createdState.provider, "speko");
    assert.equal(createdState.provider_metadata.speko_session_id, "session_inbound_123");
    assert.equal(createdState.provider_metadata.speko_phone_number_id, "pn_inbound_123");
    assert.equal(
      createdState.agent_configuration_snapshot.instructions.system_prompt,
      "Inbound support prompt",
    );
    assert.equal(
      createdState.agent_configuration_snapshot.instructions.greeting,
      "Thanks for calling.",
    );
  });

  it("rejects disabled, unassigned, and mismatched-agent inbound sessions", async () => {
    Object.assign(config.speko, {
      enabled: true,
      inboundEnabled: true,
      inboundPhoneNumber: "+12015550199",
      agentId: "agent_test",
    });
    config.inbound.routes = {
      "+12015550199": { user_chat_id: "chat-123" },
    };
    const event = {
      type: "call.pre_call",
      call_id: "session_inbound_rejected",
      session_id: "session_inbound_rejected",
      direction: "inbound",
      from: "+12015550123",
      to: "+12015550100",
    };

    await assert.rejects(__testables.handleSpekoPreCall(event), {
      code: "speko_inbound_number_unassigned",
      status: 403,
    });
    await assert.rejects(
      __testables.handleSpekoPreCall({
        ...event,
        to: "+12015550199",
        agent_id: "other_agent",
      }),
      { code: "speko_inbound_agent_mismatch", status: 403 },
    );
    config.speko.inboundEnabled = false;
    await assert.rejects(
      __testables.handleSpekoPreCall({ ...event, to: "+12015550199" }),
      { code: "speko_inbound_disabled", status: 403 },
    );
  });

  it("reconciles call status from the bounded Speko event and call reads", async () => {
    const adapter = fakeAdapter();
    let detailReads = 0;
    let eventReads = 0;
    adapter.getCall = async (sessionId) => {
      detailReads += 1;
      return {
        id: sessionId,
        status: "ended",
        metadata: { voicednut_call_id: callId },
        report: null,
      };
    };
    adapter.getCallEvents = async () => {
      eventReads += 1;
      return [
        {
          id: "evt_1",
          event_type: "call.initiated",
          status: "dialing",
          payload: { sequence: 1 },
        },
        {
          id: "evt_2",
          event_type: "call.answered",
          status: "active",
          payload: { sequence: 2 },
        },
        {
          id: "evt_3",
          event_type: "call.hangup",
          status: "ended",
          payload: { sequence: 3 },
        },
      ];
    };
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const created = await __testables.placeOutboundCall(
      outboundPayload("reconcile-lifecycle"),
      "api.example.test",
    );
    const callId = created.callId;

    const result = await __testables.reconcileSpekoCall(callId);
    assert.equal(result.status, "completed");
    assert.equal(result.events_examined, 3);
    assert.equal(result.latest_sequence, 3);
    assert.equal((await db.getCall(callId)).status, "completed");
    assert.equal((await db.getLatestCallState(callId, "speko_reconciliation")).outcome, "complete");
    await assert.rejects(__testables.reconcileSpekoCall(callId), {
      code: "speko_reconciliation_rate_limited",
      status: 429,
    });
    assert.equal(detailReads, 1);
    assert.equal(eventReads, 1);
  });

  it("persists trusted customer ownership before Speko submission and gives customer calls no tools", async () => {
    const adapter = fakeAdapter();
    __testables.setSpekoVoiceAdapterForTests(adapter);
    const ownership = {
      organization_id: "customer-org-test",
      customer_agent_id: "customer-agent-test",
      customer_agent_version_id: "customer-agent-version-test",
      customer_user_id: "customer-user-test",
      agent_configuration_snapshot: {
        schema_version: 1,
        identity: { name: "Customer agent", description: null },
        context: { business_id: null },
        instructions: {
          system_prompt: "Help the caller with their appointment.",
          greeting: "Hello, how can I help?",
        },
        objectives: { tags: [], profile: null },
        voice: { model_preference: null },
        workflows: {
          digit_capture: {
            supported: null,
            requires_otp: false,
            expected_length: null,
            allow_terminator: false,
            terminator_char: null,
          },
          payment: {
            supported: null,
            enabled: false,
            connector: null,
            amount: null,
            currency: null,
            description: null,
            policy: null,
            messages: { start: null, success: null, failure: null, retry: null },
          },
        },
      },
    };
    const customerProviderKey = `customer_${crypto.createHash("sha256")
      .update(`${ownership.organization_id}:customer-outbound-runtime-1`)
      .digest("hex")}`;
    const expectedCallSid = `speko_${crypto.createHash("sha256")
      .update(customerProviderKey)
      .digest("hex")
      .slice(0, 32)}`;
    const payload = outboundPayload(customerProviderKey);
    const result = await __testables.placeOutboundCall(
      payload,
      "api.example.test",
      "customer-request-reference",
      ownership,
    );

    assert.equal(result.provider, "speko");
    assert.equal(result.callId, expectedCallSid, "tenant-scoped customer call identity must remain stable");
    assert.deepEqual(result.functionSystem.functions, []);
    assert.deepEqual(result.functionSystem.tools, []);
    assert.equal(adapter.state.callOptions.systemPrompt, payload.prompt);
    assert.equal(adapter.state.callOptions.firstMessage, payload.first_message);
    const call = await db.getCall(result.callId);
    assert.equal(call.organization_id, ownership.organization_id);
    assert.equal(call.customer_agent_id, ownership.customer_agent_id);
    assert.equal(call.customer_agent_version_id, ownership.customer_agent_version_id);
    assert.deepEqual(JSON.parse(call.generated_functions), []);
    const createdState = await db.getLatestCallState(result.callId, "call_created");
    assert.deepEqual(
      createdState.agent_configuration_snapshot,
      ownership.agent_configuration_snapshot,
    );
    assert.equal(
      createdState.agent_configuration_digest,
      digestAgentConfiguration(ownership.agent_configuration_snapshot),
    );
  });
});

after(() => {
  Object.assign(config.speko, priorSpekoConfig);
  config.server.hostname = priorHostname;
  providerState.setActiveCallProvider(priorProvider);
  __testables.syncRuntimeProviderMirrors();
});
