'use strict';

const SUPPORT_REFERENCE_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/;

function normalizeSupportReference(value) {
    const reference = String(value || '').trim();
    return SUPPORT_REFERENCE_PATTERN.test(reference) ? reference : null;
}

function safeId(value, maxLength = 128) {
    const id = String(value || '');
    return id.length > 0 && id.length <= maxLength && /^[A-Za-z0-9._:-]+$/.test(id) ? id : 'unknown';
}

function safeValue(value, allowed) {
    const normalized = String(value || '').toLowerCase();
    return allowed.has(normalized) ? normalized : 'unknown';
}

function formatSpekoSupportReference(result, inputReference) {
    const reference = normalizeSupportReference(inputReference);
    if (!reference) return '❌ Invalid support reference. Use 1–80 letters, numbers, dots, underscores, colons, or hyphens.';
    const status = ['complete', 'partial', 'not_found'].includes(result?.status) ? result.status : 'not_found';
    if (status === 'not_found') return `ℹ️ No Speko records found for support reference ${reference}.`;

    const lines = [
        `Speko support lookup: ${status.toUpperCase()}`,
        `Reference: ${reference}`,
        `Calls: ${Math.min(100000, Math.max(0, Number(result.call_count) || 0))}`,
    ];
    const calls = Array.isArray(result.calls) ? result.calls.slice(0, 5) : [];
    for (const call of calls) {
        const callId = safeId(call?.call_id);
        const callStatus = safeValue(call?.call_status, new Set([
            'queued', 'initiated', 'ringing', 'in-progress', 'active', 'completed',
            'voicemail', 'busy', 'no-answer', 'failed', 'canceled', 'unknown',
        ]));
        const sessionId = call?.session_id ? `; session ${safeId(call.session_id, 256)}` : '';
        const attempt = safeValue(call?.attempt_status, new Set(['pending', 'completed', 'failed', 'unknown']));
        const reconciliation = safeValue(call?.reconciliation?.status, new Set(['started', 'complete', 'failed', 'unknown']));
        lines.push(`• Call ${callId}: ${callStatus}; attempt ${attempt}; reconciliation ${reconciliation}${sessionId}`);
    }
    lines.push(`Webhook events: ${Math.min(100000, Math.max(0, Number(result.webhook_event_count) || 0))}`);
    const events = Array.isArray(result.webhook_events) ? result.webhook_events.slice(0, 10) : [];
    for (const event of events) {
        const id = safeId(event?.event_id, 160);
        const type = /^[a-z][a-z0-9_.-]{0,80}$/.test(String(event?.event_type || '').toLowerCase())
            ? String(event.event_type).toLowerCase()
            : 'unknown';
        const eventStatus = safeValue(event?.status, new Set(['pending', 'processing', 'retry', 'processed', 'dead_letter', 'unknown']));
        const attempts = Math.max(0, Math.min(1000, Number(event?.attempts) || 0));
        lines.push(`• Event ${id}: ${type}; ${eventStatus}; attempts ${attempts}`);
    }
    if (result.truncated) lines.push('Additional records were omitted from this bounded result.');
    return lines.join('\n').slice(0, 3500);
}

module.exports = { normalizeSupportReference, formatSpekoSupportReference };
