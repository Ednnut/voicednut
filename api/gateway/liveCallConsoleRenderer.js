'use strict';

const CONSOLE_TOKENS = Object.freeze({
  header: '🎧 Live Call',
  inboundHeader: '📥 Incoming',
  divider: '────────────────',
  highlights: 'Highlights',
  preview: 'Preview',
  warning: '⚠️',
});

function normalizeState(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-');
  const aliases = {
    initiated: 'dialing',
    'in-progress': 'in_progress',
    noanswer: 'no_answer',
  };
  return aliases[normalized] || normalized;
}

function renderLiveCallConsole(entry = {}, context = {}) {
  const compact = entry.compact === true;
  const inbound = entry.inbound === true;
  const lines = [
    context.headerLine,
    context.gateLine,
    context.updatedLine,
    context.delayedLine,
  ].filter(Boolean);

  if (compact) {
    lines.push(context.fromLine);
    if (inbound) {
      lines.push(context.timingLine);
      lines.push(context.healthLine);
      lines.push(context.flagLine);
      if (context.recentLines?.length) lines.push(...context.recentLines);
    } else {
      lines.push(context.scriptLine);
      lines.push(context.timingLine);
      lines.push(context.signalHealthLine);
      lines.push(CONSOLE_TOKENS.highlights);
      lines.push(context.recentBlock);
      lines.push(CONSOLE_TOKENS.preview);
      lines.push(context.previewUserLine);
      lines.push(context.previewAgentLine);
    }
  } else {
    lines.push(context.fromLine);
    lines.push(context.toLine);
    lines.push(context.routeLine);
    lines.push(context.scriptLine);
    lines.push(context.timingLine);
    lines.push(context.latencyLine);
    lines.push(context.healthLine);
    lines.push(context.flagLine);
    lines.push(context.sentimentLine);
    lines.push('');
    lines.push(CONSOLE_TOKENS.highlights);
    lines.push(context.recentBlock);
    lines.push('');
    lines.push(CONSOLE_TOKENS.preview);
    lines.push(context.previewUserLine);
    lines.push(context.previewAgentLine);
  }

  return lines.filter((line, index) => line !== '' || index === lines.length - 1
    ? line
    : false).join('\n');
}

module.exports = {
  CONSOLE_TOKENS,
  normalizeState,
  renderLiveCallConsole,
};
