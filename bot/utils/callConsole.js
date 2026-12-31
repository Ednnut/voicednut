'use strict';

const CALL_STATES = Object.freeze([
  'queued', 'dialing', 'ringing', 'answered', 'in_progress',
  'completed', 'no_answer', 'busy', 'failed', 'uncertain',
]);

const STATE_LABELS = Object.freeze({
  queued: 'Queued',
  dialing: 'Dialing',
  ringing: 'Ringing',
  answered: 'Answered',
  in_progress: 'In progress',
  completed: 'Completed',
  no_answer: 'No answer',
  busy: 'Busy',
  failed: 'Failed',
  uncertain: 'Uncertain',
});

const TOKENS = Object.freeze({
  divider: '────────────────',
  warning: '⚠️',
  active: '🟢',
  terminal: '🏁',
});

const PROGRESSION = Object.freeze({
  queued: 0, dialing: 1, ringing: 2, answered: 3, in_progress: 4,
  completed: 5, no_answer: 5, busy: 5, failed: 5, uncertain: 5,
});

function normalizeState(value) {
  const normalized = String(value || '').trim().toLowerCase().replaceAll('-', '_');
  if (normalized === 'noanswer') return 'no_answer';
  if (normalized === 'inprogress') return 'in_progress';
  return CALL_STATES.includes(normalized) ? normalized : null;
}

function applyCallEvent(current = {}, event = {}) {
  const sequence = Number(event.sequence ?? event.sequence_number);
  const state = normalizeState(event.state || event.status);
  if (!Number.isSafeInteger(sequence) || sequence < 1 || !state) return { accepted: false, console: current };
  const lastSequence = Number(current.lastSequence || 0);
  if (sequence <= lastSequence) return { accepted: false, console: current };
  const previousState = normalizeState(current.state) || 'queued';
  if (PROGRESSION[previousState] === 5 && previousState !== 'uncertain' && state !== previousState) {
    return { accepted: false, console: current };
  }
  if (PROGRESSION[state] < PROGRESSION[previousState]) return { accepted: false, console: current };
  return {
    accepted: true,
    console: {
      ...current,
      state,
      lastSequence: sequence,
      updatedAt: Number(event.timestamp) || Date.now(),
    },
  };
}

function maskPii(value) {
  return String(value || '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email hidden]')
    .replace(/\+?[\d][\d\s().-]{7,}\d/g, (match) => {
      const digits = match.replace(/\D/g, '');
      return `••••${digits.slice(-4)}`;
    })
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, '[number hidden]');
}

function controlLine(label, supported, reason = '') {
  return supported ? `• ${label}` : `• ${label} — unavailable${reason ? `: ${reason}` : ''}`;
}

function renderCallConsole(call = {}, options = {}) {
  const mode = options.mode === 'expanded' ? 'expanded' : 'compact';
  const state = normalizeState(call.state) || 'queued';
  const terminal = PROGRESSION[state] === 5;
  const now = Number(options.now) || Date.now();
  const elapsedSeconds = Math.max(0, Math.floor((now - Number(call.startedAt || now)) / 1000));
  const lines = [
    `${terminal ? TOKENS.terminal : TOKENS.active} Live Call Console · ${STATE_LABELS[state]}`,
    TOKENS.divider,
    `Customer: ${String(call.customerName || 'Customer').slice(0, 80)}`,
    `Number: ${String(call.maskedNumber || '••••').slice(0, 24)}`,
    `Objective: ${String(call.objective || 'Not set').slice(0, 140)}`,
    `Elapsed: ${elapsedSeconds}s`,
    `Support reference: ${String(call.supportReference || 'Pending').slice(0, 80)}`,
  ];
  if (mode === 'expanded') {
    const turns = Array.isArray(call.transcript) ? call.transcript.slice(-5) : [];
    lines.push(TOKENS.divider, 'Recent transcript:');
    if (!turns.length) lines.push('• No transcript turns yet.');
    for (const turn of turns) {
      lines.push(`• ${String(turn.speaker || 'Call').slice(0, 16)}: ${maskPii(turn.text).slice(0, 240)}`);
    }
    lines.push(`Sentiment: ${String(call.sentiment || 'Not available').slice(0, 60)}`);
    lines.push(`Latency: ${String(call.latency || 'Not available').slice(0, 60)}`);
    lines.push(`Tool signals: ${String(call.toolSignals || 'None reported').slice(0, 120)}`);
  }
  lines.push(TOKENS.divider, 'Controls:');
  const capabilities = call.capabilities || {};
  if (terminal) {
    lines.push('• Transcript', '• Recording', '• Call again', '• Send SMS', '• Review', '• Main menu');
  } else {
    lines.push(controlLine('Cancel', ['queued', 'dialing', 'ringing'].includes(state) && capabilities.cancel === true,
      capabilities.cancelReason || 'provider does not support cancellation'));
    lines.push(controlLine('Refresh', true));
    lines.push(controlLine('Transcript', capabilities.transcript === true, capabilities.transcriptReason || 'transcript unavailable'));
    lines.push(controlLine('Send instruction', capabilities.sendInstruction === true, capabilities.instructionReason || 'provider does not support instructions'));
    lines.push(controlLine('Whisper note', capabilities.whisper === true, capabilities.whisperReason || 'provider does not support whisper'));
    lines.push(controlLine('Transfer', capabilities.transfer === true, capabilities.transferReason || 'provider does not support transfer'));
    lines.push(controlLine('Callback', capabilities.callback === true, capabilities.callbackReason || 'provider does not support callback'));
    lines.push(controlLine('End call', ['answered', 'in_progress'].includes(state) && capabilities.endCall === true,
      capabilities.endCallReason || 'provider does not support ending calls'));
  }
  return lines.join('\n');
}

module.exports = { CALL_STATES, STATE_LABELS, applyCallEvent, maskPii, renderCallConsole };
