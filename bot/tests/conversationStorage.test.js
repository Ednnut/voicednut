'use strict';

const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3').verbose();
const { createEncryptedConversationStorageAdapter } = require('../utils/conversationStorage');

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
    await storage.write('chat-1', {
      conversation: checkpoint,
      meta: { prefill: 'must-not-persist' },
      currentOp: { token: 'must-not-persist-either' },
    });
    const restartedStorage = createEncryptedConversationStorageAdapter(database, options);
    assert.deepEqual(await restartedStorage.read('chat-1'), { conversation: checkpoint }, 'conversation checkpoint survives adapter restart');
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
