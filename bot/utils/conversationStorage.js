'use strict';

const crypto = require('crypto');

const TABLE_NAME = 'bot_conversation_sessions';
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PAYLOAD_BYTES = 512 * 1024;

function createEncryptedConversationStorageAdapter(database, options = {}) {
  if (!database || typeof database.run !== 'function' || typeof database.get !== 'function') {
    throw new TypeError('A sqlite3-compatible database connection is required');
  }

  const secret = options.secret;
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new TypeError('Conversation storage requires a secret of at least 32 characters');
  }

  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : DEFAULT_TTL_MS;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const encryptionKey = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret), Buffer.from('voicednut'), Buffer.from('grammy-conversation-storage:v1'), 32));

  const ready = new Promise((resolve, reject) => database.run(`CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
    session_key TEXT PRIMARY KEY,
    ciphertext TEXT NOT NULL,
    iv TEXT NOT NULL,
    auth_tag TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`, (error) => (error ? reject(error) : resolve())));

  function run(sql, params = []) {
    return new Promise((resolve, reject) => {
      database.run(sql, params, function onRun(error) {
        if (error) return reject(error);
        resolve(this);
      });
    });
  }

  function get(sql, params = []) {
    return new Promise((resolve, reject) => {
      database.get(sql, params, (error, row) => (error ? reject(error) : resolve(row)));
    });
  }

  function getStorageKey(key) {
    return crypto.createHmac('sha256', encryptionKey).update(String(key)).digest('hex');
  }

  return {
    async read(key) {
      await ready;
      const storageKey = getStorageKey(key);
      const row = await get(`SELECT ciphertext, iv, auth_tag, expires_at FROM ${TABLE_NAME} WHERE session_key = ?`, [storageKey]);
      if (!row) return undefined;
      if (Number(row.expires_at) <= now()) {
        await run(`DELETE FROM ${TABLE_NAME} WHERE session_key = ?`, [storageKey]);
        return undefined;
      }

      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(row.iv, 'base64'));
        decipher.setAuthTag(Buffer.from(row.auth_tag, 'base64'));
        const plaintext = Buffer.concat([
          decipher.update(Buffer.from(row.ciphertext, 'base64')),
          decipher.final(),
        ]).toString('utf8');
        const conversation = JSON.parse(plaintext);
        if (!conversation || typeof conversation !== 'object' || Array.isArray(conversation)) {
          throw new Error('Invalid conversation checkpoint');
        }
        return { conversation };
      } catch (_) {
        await run(`DELETE FROM ${TABLE_NAME} WHERE session_key = ?`, [storageKey]);
        return undefined;
      }
    },

    async write(key, session) {
      await ready;
      const storageKey = getStorageKey(key);
      const conversation = session?.conversation;
      if (!conversation || typeof conversation !== 'object') {
        await run(`DELETE FROM ${TABLE_NAME} WHERE session_key = ?`, [storageKey]);
        return;
      }

      const plaintext = Buffer.from(JSON.stringify(conversation), 'utf8');
      if (plaintext.length > MAX_PAYLOAD_BYTES) {
        throw new RangeError('Conversation checkpoint exceeds the 512 KiB storage limit');
      }
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const timestamp = now();
      await run(
        `INSERT OR REPLACE INTO ${TABLE_NAME} (session_key, ciphertext, iv, auth_tag, expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [storageKey, ciphertext.toString('base64'), iv.toString('base64'), cipher.getAuthTag().toString('base64'), timestamp + ttlMs, timestamp],
      );
    },

    async delete(key) {
      await ready;
      await run(`DELETE FROM ${TABLE_NAME} WHERE session_key = ?`, [getStorageKey(key)]);
    },
  };
}

module.exports = { createEncryptedConversationStorageAdapter };
