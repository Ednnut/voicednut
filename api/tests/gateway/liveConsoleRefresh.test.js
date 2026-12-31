'use strict';

const assert = require('node:assert/strict');
const Database = require('../../db/db');
const { webhookService } = require('../../gateway/statusWebhookService');

describe('live call console refresh', () => {
  const callSid = 'call-refresh-fixture';
  let originalSend;
  let originalEdit;
  let originalError;

  beforeEach(() => {
    originalSend = webhookService.sendTelegramMessage;
    originalEdit = webhookService.editTelegramMessage;
    originalError = console.error;
    webhookService.liveConsoleByCallSid.delete(callSid);
    webhookService.liveConsoleEditTimers.delete(callSid);
    console.error = () => {};
  });

  describe('live call console identity persistence', () => {
    let db;

    beforeEach(async () => {
      db = new Database();
      db.dbPath = ':memory:';
      await db.initialize();
    });

    afterEach(async () => {
      if (db?.db) await new Promise((resolve) => db.db.close(resolve));
    });

    it('preserves and rehydrates a Telegram message identity across notification updates', async () => {
      await new Promise((resolve, reject) => db.db.run(
        `INSERT INTO calls (call_sid, status, phone_number, created_at)
         VALUES ('call-restart-fixture','ringing','+12015550123',CURRENT_TIMESTAMP)`,
        [],
        (error) => error ? reject(error) : resolve(),
      ));
      const notificationId = await db.createEnhancedWebhookNotification(
        'call-restart-fixture',
        'call_ringing',
        'chat-restart',
      );
      await db.updateEnhancedWebhookNotification(notificationId, 'sent', null, 445, {
        lockToken: null,
      });
      await db.updateEnhancedWebhookNotification(notificationId, 'retrying', null, null, {
        lockToken: null,
      });
      assert.deepEqual(await db.getLiveConsoleIdentity('call-restart-fixture'), {
        chatId: 'chat-restart',
        messageId: 445,
      });
    });
  });

  afterEach(() => {
    webhookService.sendTelegramMessage = originalSend;
    webhookService.editTelegramMessage = originalEdit;
    console.error = originalError;
    webhookService.liveConsoleByCallSid.delete(callSid);
    const timer = webhookService.liveConsoleEditTimers.get(callSid);
    if (timer) clearTimeout(timer);
    webhookService.liveConsoleEditTimers.delete(callSid);
  });

  it('rehydrates an active console by editing its existing Telegram message', async () => {
    let sends = 0;
    const edits = [];
    webhookService.sendTelegramMessage = async () => {
      sends += 1;
      return { result: { message_id: 991 } };
    };
    webhookService.editTelegramMessage = async (...args) => edits.push(args);

    const entry = await webhookService.ensureLiveConsole(callSid, 'chat-refresh', {
      victimName: 'Ari', phoneNumber: '+12015550123', script: 'Reminder', inbound: false,
      existingMessageId: 321,
    });
    assert.equal(sends, 0);
    assert.equal(entry.messageId, 321);
    assert.equal(edits.length, 1);
    assert.equal(edits[0][1], 321);
    assert.ok(webhookService.consoleButtons(callSid, entry).inline_keyboard.flat().some((button) => button.callback_data === `lc:refresh:${callSid}`));
  });

  it('marks failed edits delayed and clears the warning after a successful refresh', async () => {
    webhookService.sendTelegramMessage = async () => ({ result: { message_id: 992 } });
    await webhookService.ensureLiveConsole(callSid, 'chat-refresh', {
      victimName: 'Ari', phoneNumber: '+12015550123', script: 'Reminder', inbound: false,
    });
    const entry = webhookService.liveConsoleByCallSid.get(callSid);
    let fail = true;
    const edits = [];
    webhookService.editTelegramMessage = async (...args) => {
      edits.push(args);
      if (fail) {
        fail = false;
        const error = new Error('Telegram rate limited');
        error.response = { status: 429, data: { description: 'Too Many Requests' } };
        throw error;
      }
    };

    entry.statusKey = 'ringing';
    entry.status = '🔔 Ringing…';
    await webhookService.editLiveConsoleMessage(callSid);
    assert.equal(entry.statusDelayed, true);
    assert.match(webhookService.buildLiveConsoleMessage(entry), /Status may be delayed/);

    await webhookService.editLiveConsoleMessage(callSid);
    assert.equal(entry.statusDelayed, false);
    assert.equal(edits.length, 3, 'recovery edit shows and then clears the delayed warning in place');
    assert.doesNotMatch(entry.lastMessageText, /Status may be delayed/);
  });
});
