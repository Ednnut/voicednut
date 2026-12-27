const assert = require('node:assert/strict');
const Database = require('../../db/db');
const { createProviderWebhookInboxWorker } = require('../../core/providerWebhookInboxWorker');

describe('durable provider webhook inbox', () => {
  let db;

  beforeEach(async () => {
    db = new Database();
    db.dbPath = ':memory:';
    await db.initialize();
  });

  afterEach(async () => {
    if (db?.db) await new Promise((resolve) => db.db.close(resolve));
  });

  function event(eventId, callId = 'CA_ordered_01') {
    const payload = { CallSid: callId, CallStatus: 'ringing' };
    return {
      provider: 'twilio',
      account_scope: 'AC_test',
      event_id: eventId,
      call_id: callId,
      event_type: 'call_status',
      payload,
      payload_hash: 'a'.repeat(64),
    };
  }

  it('deduplicates inserts and holds later call events until earlier events complete', async () => {
    await assert.rejects(
      db.enqueueProviderWebhookInbox({
        ...event('event-too-large'),
        payload: { value: 'x'.repeat(33000) },
      }),
      /provider_webhook_inbox_payload_too_large/,
    );
    assert.deepEqual(await db.enqueueProviderWebhookInbox(event('event-1')), { inserted: true });
    assert.deepEqual(await db.enqueueProviderWebhookInbox(event('event-1')), { inserted: false });
    await db.enqueueProviderWebhookInbox(event('event-2'));

    const first = await db.leaseNextProviderWebhookInboxEvent();
    assert.equal(first.event_id, 'event-1');
    assert.deepEqual(first.payload, { CallSid: 'CA_ordered_01', CallStatus: 'ringing' });
    assert.equal(await db.leaseNextProviderWebhookInboxEvent(), null);
    assert.equal(await db.completeProviderWebhookInboxEvent(first.id, first.lease_token), 1);

    const second = await db.leaseNextProviderWebhookInboxEvent();
    assert.equal(second.event_id, 'event-2');
    const deadLetter = await db.retryProviderWebhookInboxEvent(second.id, 'test_failure', 1, {
      leaseToken: second.lease_token,
      random: () => 0.5,
      jitterRatio: 0,
    });
    assert.equal(deadLetter.status, 'dead_letter');
    assert.equal((await db.listProviderWebhookInbox({ status: 'dead_letter' }))[0].event_id, 'event-2');
    assert.equal(await db.replayProviderWebhookInboxEvent(second.id), 1);
    const replay = await db.leaseNextProviderWebhookInboxEvent();
    assert.equal(replay.event_id, 'event-2');
    assert.equal(await db.completeProviderWebhookInboxEvent(replay.id, replay.lease_token), 1);
  });

  it('fences a stale lease after another worker reclaims an expired event', async () => {
    await db.enqueueProviderWebhookInbox(event('event-lease'));
    const stale = await db.leaseNextProviderWebhookInboxEvent(5);
    await new Promise((resolve, reject) => db.db.run(
      "UPDATE provider_webhook_inbox SET lease_until=datetime('now','-1 second') WHERE id=?",
      [stale.id],
      (error) => error ? reject(error) : resolve(),
    ));
    const current = await db.leaseNextProviderWebhookInboxEvent(30);
    assert.notEqual(current.lease_token, stale.lease_token);
    assert.equal(await db.completeProviderWebhookInboxEvent(stale.id, stale.lease_token), 0);
    assert.equal(await db.completeProviderWebhookInboxEvent(current.id, current.lease_token), 1);
  });

  it('retries worker failures and completes the same durable event after recovery', async () => {
    await db.enqueueProviderWebhookInbox(event('event-retry', 'CA_retry_01'));
    let attempts = 0;
    const worker = createProviderWebhookInboxWorker({
      db,
      processEvent: async () => {
        attempts += 1;
        if (attempts === 1) {
          const error = new Error('private downstream detail');
          error.code = 'call_status_storage_failed';
          throw error;
        }
        return { ok: true };
      },
    });

    assert.deepEqual(await worker.runBatch(), { claimed: 1, processed: 0, retried: 1 });
    await new Promise((resolve, reject) => db.db.run(
      "UPDATE provider_webhook_inbox SET next_attempt_at=datetime('now','-1 second') WHERE event_id='event-retry'",
      (error) => error ? reject(error) : resolve(),
    ));
    assert.deepEqual(await worker.runBatch(), { claimed: 1, processed: 1, retried: 0 });
    assert.equal((await db.listProviderWebhookInbox({ status: 'processed' }))[0].event_id, 'event-retry');
  });
});
