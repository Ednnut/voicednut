'use strict';

const { buildLine, escapeMarkdown } = require('./ui');

function normalizeStatus(value, allowed) {
  const status = String(value || '').trim().toLowerCase();
  return allowed.includes(status) ? status : 'unknown';
}

function formatLifecycleStatus(status, { completed = 'completed' } = {}) {
  if (status === 'pending' || status === 'processing') {
    return `${status}; check call details again later`;
  }
  if (status === 'failed') return 'failed; review call events';
  if (status === 'timed_out') return 'timed out; review call events';
  if (status === 'unsupported') return 'unsupported by provider';
  return status === 'completed' ? completed : status;
}

function formatSpekoFeatureLines(features) {
  if (!features || typeof features !== 'object') return [];
  const lines = [];
  const recording = features.recording;
  if (recording && typeof recording === 'object') {
    const status = normalizeStatus(recording.status, ['pending', 'processing', 'ready', 'failed', 'timed_out', 'unsupported']);
    const value = status === 'ready'
      ? (recording.available === true ? 'ready' : 'ready; recording is not available here')
      : formatLifecycleStatus(status);
    lines.push(buildLine('🎙️', 'Recording processing', escapeMarkdown(value)));
  }
  const analysis = features.analysis;
  if (analysis && typeof analysis === 'object') {
    const status = normalizeStatus(analysis.status, ['pending', 'processing', 'completed', 'failed', 'timed_out', 'unsupported']);
    const value = formatLifecycleStatus(status);
    lines.push(buildLine('🧠', 'Post-call analysis', escapeMarkdown(value)));
    if (status === 'completed' && analysis.summary) {
      const summary = String(analysis.summary).replace(/\s+/g, ' ').trim().slice(0, 240);
      if (summary) lines.push(`🧾 ${escapeMarkdown(summary)}${String(analysis.summary).length > 240 ? '…' : ''}`);
    }
  }
  const transcription = features.transcription;
  if (transcription && typeof transcription === 'object') {
    const status = normalizeStatus(transcription.status, ['observed', 'not_observed']);
    const countKnown = transcription.transcript_entries !== null &&
      transcription.transcript_entries !== undefined &&
      transcription.transcript_entries !== '' &&
      Number.isSafeInteger(Number(transcription.transcript_entries));
    const count = countKnown
      ? Math.max(0, Number(transcription.transcript_entries))
      : null;
    const value = status === 'observed'
      ? (countKnown ? `observed (${count} transcript entries)` : 'observed; count unknown')
      : status === 'not_observed'
        ? (countKnown ? `not observed (${count} transcript entries)` : 'not observed')
        : 'unknown';
    lines.push(buildLine(
      '📝',
      'Transcription evidence',
      escapeMarkdown(value),
    ));
  }
  for (const [key, label] of [['amd', 'Answering machine detection'], ['ivr_dtmf', 'IVR/DTMF acceptance']]) {
    const feature = features[key];
    if (!feature || typeof feature !== 'object') continue;
    const status = normalizeStatus(feature.status, [
      'observed', 'not_observed', 'verified', 'partial', 'blocked', 'pending', 'processing',
      'completed', 'failed', 'timed_out', 'unsupported',
    ]);
    lines.push(buildLine('ℹ️', label, escapeMarkdown(formatLifecycleStatus(status))));
  }
  const keypadInput = features.keypad_input;
  if (keypadInput && typeof keypadInput === 'object') {
    const status = normalizeStatus(keypadInput.status, ['observed', 'not_observed']);
    const countKnown = keypadInput.observed_events !== null &&
      keypadInput.observed_events !== undefined &&
      keypadInput.observed_events !== '' &&
      Number.isSafeInteger(Number(keypadInput.observed_events));
    const count = countKnown
      ? Math.max(0, Number(keypadInput.observed_events))
      : null;
    const value = status === 'observed'
      ? (countKnown ? `observed (${count} events)` : 'observed; count unknown')
      : status === 'not_observed'
        ? (countKnown ? `not observed (${count} events)` : 'not observed')
        : 'unknown';
    lines.push(buildLine(
      '🔢',
      'Keypad input',
      escapeMarkdown(value),
    ));
  }
  return lines;
}

module.exports = { formatSpekoFeatureLines };
