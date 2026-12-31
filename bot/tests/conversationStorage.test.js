'use strict';

const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3').verbose();
const { createEncryptedConversationStorageAdapter } = require('../utils/conversationStorage');
const { normalizeCallCatalogCache } = require('../utils/callCatalogCache');

function run(database, sql, params = []) {
  return new Promise((resolve, reject) => database.run(sql, params, (error) => (error ? reject(error) : resolve())));
}

function get(database, sql, params = []) {
  return new Promise((resolve, reject) => database.get(sql, params, (error, row) => (error ? reject(error) : resolve(row))));
}

async function main() {
  const database = new sqlite3.Database(':memory:');
  let timestamp = 1000;
  const options = { secret: 'conversation-storage-test-secret-with-more-than-32-chars', ttlMs: 100, now: () => timestamp };
  const storage = createEncryptedConversationStorageAdapter(database, options);

  try {
    const checkpoint = { waiting: [{ type: 'wait', update: { message: { text: 'sensitive-message-value' } } }] };
    const callCatalogCache = {
      provider: 'twilio', cachedAt: timestamp,
      callOptions: {
        provider: 'twilio', readiness: 'ready', caller_ids: [], quota: null, capabilities: {},
        agents: { items: [{ id: 'agent-1', name: 'Support', version: 2, purpose: 'Appointments' }], total: 1, next_cursor: null, default_agent_id: 'agent-1', stale: false },
        scripts: { items: [{ id: 8, name: 'Reminder', version: 3, prompt: 'must-not-cache-prompt' }], total: 1, next_cursor: null },
        recommended: { agent_id: 'agent-1', script_id: 8 }, recent: [], favorites: [],
        operator_preferences: { layout: 'compact', transcript_turns: 3, notification_level: 'normal', language: 'en' },
      },
    };
    await storage.write('chat-1', {
      conversation: checkpoint,
      callDraft: {
        number: '+12015550123',
        customerName: 'Ari Example',
        company: '', objective: '', language: '', timezone: '', consentConfirmed: false,
        provider: 'twilio',
        updatedAt: timestamp,
      },
      callConsole: {
        callId: 'call-fixture', state: 'ringing', lastSequence: 2, startedAt: timestamp,
        customerName: 'Ari Example', maskedNumber: '••••0123', objective: 'Confirm appointment',
        supportReference: 'support-fixture', provider: 'twilio', chatId: 'chat-1', messageId: 321,
        capabilities: { cancel: true, transcript: false },
      },
      callCatalogCache,
      meta: { prefill: 'must-not-persist' },
      currentOp: { token: 'must-not-persist-either' },
    });
    const restartedStorage = createEncryptedConversationStorageAdapter(database, options);
    assert.deepEqual(await restartedStorage.read('chat-1'), {
      conversation: checkpoint,
      callDraft: {
        number: '+12015550123',
        customerName: 'Ari Example',
        company: '', objective: '', language: '', timezone: '', consentConfirmed: false,
        provider: 'twilio',
        updatedAt: timestamp,
      },
      callConsole: {
        callId: 'call-fixture', state: 'ringing', lastSequence: 2, startedAt: timestamp,
        customerName: 'Ari Example', maskedNumber: '••••0123', objective: 'Confirm appointment',
        supportReference: 'support-fixture', provider: 'twilio', chatId: 'chat-1', messageId: 321,
        capabilities: { cancel: true, transcript: false },
      },
      callCatalogCache: normalizeCallCatalogCache(callCatalogCache, timestamp),
    }, 'conversation checkpoint and customer setup draft survive adapter restart');
    assert.equal((await restartedStorage.read('chat-1')).callCatalogCache.callOptions.scripts.items[0].prompt, undefined,
      'catalog snapshots omit script prompt content');
    assert.equal(await restartedStorage.read('chat-2'), undefined, 'chat sessions remain isolated');

    const stored = await get(database, 'SELECT session_key, ciphertext, iv, auth_tag FROM bot_conversation_sessions LIMIT 1');
    assert.ok(stored.session_key !== 'chat-1', 'Telegram session key is stored as a digest');
    assert.equal(JSON.stringify(stored).includes('sensitive-message-value'), false, 'conversation checkpoint is encrypted at rest');
    assert.equal(JSON.stringify(stored).includes('must-not-persist'), false, 'other session fields are omitted');

    timestamp += 101;
    assert.equal(await restartedStorage.read('chat-1'), undefined, 'expired checkpoints are discarded');

    await restartedStorage.write('chat-1', { conversation: checkpoint });
    await run(database, "UPDATE bot_conversation_sessions SET ciphertext = 'invalid' WHERE session_key = ?", [stored.session_key]);
    assert.equal(await restartedStorage.read('chat-1'), undefined, 'tampered checkpoints are discarded');

    await restartedStorage.write('chat-1', { conversation: checkpoint });
    await restartedStorage.write('chat-1', { conversation: null });
    assert.equal(await restartedStorage.read('chat-1'), undefined, 'ending a conversation removes its checkpoint');

    await restartedStorage.write('chat-1', {
      conversation: null,
      callDraft: { number: '+12015550123', customerName: 'Ari Example', company: '', objective: '', language: '', timezone: '', consentConfirmed: false, provider: 'twilio', updatedAt: timestamp },
    });
    assert.deepEqual(await restartedStorage.read('chat-1'), {
      conversation: null,
      callDraft: { number: '+12015550123', customerName: 'Ari Example', company: '', objective: '', language: '', timezone: '', consentConfirmed: false, provider: 'twilio', updatedAt: timestamp },
    }, 'draft remains available when the conversation checkpoint is cleared');

    await assert.rejects(
      restartedStorage.write('chat-1', { conversation: { oversized: 'x'.repeat(512 * 1024) } }),
      /512 KiB storage limit/,
    );
    process.stdout.write('✓ encrypted conversation storage persists isolated checkpoints and discards expired or invalid rows\n');
  } finally {
    await new Promise((resolve, reject) => database.close((error) => (error ? reject(error) : resolve())));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
