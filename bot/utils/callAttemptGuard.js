'use strict';

const CALL_ATTEMPT_GUARD_PERSIST_FAILED = 'call_attempt_guard_persist_failed';

function buildOutboundCallHeaders(requestId) {
  const headers = { 'Content-Type': 'application/json' };
  const reference = String(requestId || '').trim();
  if (reference.length <= 80 && /^[A-Za-z0-9._:-]+$/.test(reference)) {
    headers['x-request-id'] = reference;
  }
  return headers;
}

async function submitCallAfterAttemptGuard({ attempt, persistAttempt, submit } = {}) {
  if (!attempt || typeof persistAttempt !== 'function' || typeof submit !== 'function') {
    throw new TypeError('Call submission requires an attempt guard and submit handler.');
  }
  try {
    await persistAttempt(attempt);
  } catch (_error) {
    const error = new Error(
      'Could not save the call-attempt safety record. No call was submitted; retry setup when storage is available.'
    );
    error.code = CALL_ATTEMPT_GUARD_PERSIST_FAILED;
    error.userMessage = error.message;
    error.submissionStarted = false;
    throw error;
  }
  return submit(attempt);
}

module.exports = {
  CALL_ATTEMPT_GUARD_PERSIST_FAILED,
  buildOutboundCallHeaders,
  submitCallAfterAttemptGuard,
};
