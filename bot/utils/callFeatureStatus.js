'use strict';

const { buildLine, escapeMarkdown } = require('./ui');

function normalizeStatus(value, allowed) {
  const status = String(value || '').trim().toLowerCase();
  return allowed.includes(status) ? status : 'unknown';
}

function formatSpekoFeatureLines(features) {
  if (!features || typeof features !== 'object') return [];
  const lines = [];
  const recording = features.recording;
  if (recording && typeof recording === 'object') {
    const status = normalizeStatus(recording.status, ['pending', 'processing', 'ready', 'failed']);
    const value = status === 'pending' || status === 'processing'
      ? `${status}; check call details again later`
      : status === 'failed'
        ? 'failed; review call events'
        : status === 'ready'
          ? (recording.available === true ? 'ready' : 'ready; recording is not available here')
          : 'unknown';
    lines.push(buildLine('🎙️', 'Recording processing', escapeMarkdown(value)));
  }
  const analysis = features.analysis;
  if (analysis && typeof analysis === 'object') {
    const status = normalizeStatus(analysis.status, ['pending', 'processing', 'completed', 'failed']);
    const value = status === 'pending' || status === 'processing'
      ? `${status}; check call details again later`
      : status === 'failed'
        ? 'failed; review call events'
        : status;
    lines.push(buildLine('🧠', 'Post-call analysis', escapeMarkdown(value)));
    if (status === 'completed' && analysis.summary) {
      const summary = String(analysis.summary).replace(/\s+/g, ' ').trim().slice(0, 240);
      if (summary) lines.push(`🧾 ${escapeMarkdown(summary)}${String(analysis.summary).length > 240 ? '…' : ''}`);
    }
  }
  return lines;
}

module.exports = { formatSpekoFeatureLines };
