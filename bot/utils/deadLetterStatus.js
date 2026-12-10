function normalizeLabel(value, fallback, maxLength) {
    const normalized = String(value || fallback)
        .replace(/[^a-z0-9_]+/gi, '_')
        .slice(0, maxLength);
    return normalized || fallback;
}

function getDeadLetterStatusFields(entry = {}) {
    const rawId = String(entry.id ?? 'unknown');
    const id = /^\d{1,12}$/.test(rawId) ? rawId : 'unknown';
    return {
        id,
        jobType: normalizeLabel(entry.job_type, 'unknown', 40),
        reason: normalizeLabel(entry.dead_letter_reason, 'requires_review', 60),
    };
}

function formatSpekoWebhookTriage(row = {}) {
    const rawEventId = String(row.event_id || '').trim();
    const eventId = /^[A-Za-z0-9._:-]{1,512}$/.test(rawEventId) &&
        !rawEventId.includes('+')
        ? rawEventId.slice(0, 512)
        : 'unknown';
    const eventType = normalizeLabel(row.event_type, 'unknown', 60);
    const status = normalizeLabel(row.status, 'unknown', 20);
    const attempts = Math.max(0, Math.min(99, Number(row.attempts) || 0));
    const action = ['explicit_admin_replay', 'reconciliation_required', 'review_only'].includes(row.replay_action)
        ? row.replay_action
        : 'review_only';
    const received = typeof row.received_at === 'string'
        ? row.received_at.replace(/[^0-9T:.Z+-]/g, '').slice(0, 32)
        : 'unknown';
    return {
        eventId,
        eventType,
        status,
        attempts,
        action,
        received,
    };
}

module.exports = { getDeadLetterStatusFields, formatSpekoWebhookTriage };
