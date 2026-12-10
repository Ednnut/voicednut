'use strict';

const CALL_ATTEMPT_GUARD_PERSIST_FAILED = 'call_attempt_guard_persist_failed';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollOutboundCallAttempt({ lookup, delaysMs = [250, 750], wait = sleep } = {}) {
  if (typeof lookup !== 'function') {
    throw new TypeError('Call-attempt polling requires a read-only lookup handler.');
  }
  let lastError = null;
  for (let attempt = 0; attempt <= delaysMs.length; attempt += 1) {
    try {
      const response = await lookup();
      const result = response?.data || response || {};
      const status = String(result.attempt_status || '').trim().toLowerCase();
      if (['completed', 'failed'].includes(status)) return { result, attempts: attempt + 1 };
      if (attempt >= delaysMs.length) return { result, attempts: attempt + 1 };
    } catch (error) {
      lastError = error;
      const status = Number(error?.response?.status);
      const retryable = !error?.response || status === 404 || status === 429 || status >= 500;
      if (!retryable || attempt >= delaysMs.length) throw error;
    }
    const delay = Number(delaysMs[attempt]);
    if (Number.isFinite(delay) && delay > 0) await wait(Math.min(2000, delay));
  }
  if (lastError) throw lastError;
  return { result: {}, attempts: delaysMs.length + 1 };
}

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
  pollOutboundCallAttempt,
  submitCallAfterAttemptGuard,
};
