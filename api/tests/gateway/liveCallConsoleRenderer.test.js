'use strict';

const assert = require('node:assert/strict');
const {
  CONSOLE_TOKENS,
  normalizeState,
  renderLiveCallConsole,
} = require('../../gateway/liveCallConsoleRenderer');

describe('live call console renderer', () => {
  it('normalizes provider status aliases and exposes shared design tokens', () => {
    assert.equal(normalizeState('in-progress'), 'in_progress');
    assert.equal(normalizeState('noanswer'), 'no_answer');
    assert.equal(normalizeState('initiated'), 'dialing');
    assert.equal(CONSOLE_TOKENS.divider, '────────────────');
  });

  it('renders compact and expanded snapshots for every state and capability set', () => {
    const states = [
      'queued', 'dialing', 'ringing', 'answered', 'in_progress',
      'completed', 'no_answer', 'busy', 'failed', 'uncertain',
    ];
    const capabilitySets = {
      limited: {},
      carrier: { cancel: true, transcript: true, callback: true, endCall: true },
      speko: { cancel: true, transcript: true, sendInstruction: true, whisper: true, transfer: true, callback: true, endCall: true },
    };
    const snapshots = {};
    for (const state of states) {
      for (const [name, capabilities] of Object.entries(capabilitySets)) {
        for (const compact of [true, false]) {
          const entry = {
            inbound: false,
            compact,
            statusKey: state,
            victimName: 'Ari Example',
            phoneNumber: '+12015550123',
            script: 'Appointment Reminder',
            capabilities,
          };
          const mode = compact ? 'compact' : 'expanded';
          snapshots[`${state}.${name}.${mode}`] = renderLiveCallConsole(entry, {
            headerLine: `🎧 Live Call • ${state}`,
            updatedLine: '🕒 Updated 12:00',
            delayedLine: compact ? null : '⚠️ Status may be delayed · use Refresh',
            fromLine: '👤 Ari Example | 📞 +12015550123',
            toLine: null,
            routeLine: null,
            scriptLine: '🧩 Appointment Reminder',
            timingLine: `⏱ 300s | Phase: ${state}`,
            latencyLine: 'Latency: 120 ms',
            healthLine: '🩺 Stable',
            flagLine: null,
            sentimentLine: 'Mood: neutral',
            recentBlock: '• Ringing',
            recentLines: ['Recent', '• Ringing'],
            previewUserLine: '🧑 Customer preview',
            previewAgentLine: '🤖 Agent preview',
            signalHealthLine: 'Latency: 120 ms | 🩺 Stable',
          });
        }
      }
    }
    assert.equal(Object.keys(snapshots).length, 60);
    assert.match(snapshots['queued.limited.compact'], /Live Call/);
    assert.match(snapshots['uncertain.speko.expanded'], /Agent preview/);
  });
});
