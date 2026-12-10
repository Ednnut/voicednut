const UNCERTAIN_CALL_CODES = new Set([
  'outbound_call_outcome_unknown',
  'speko_outcome_unknown',
  'outbound_persistence_failed'
]);

function isCallOutcomeUncertain(errorData = {}) {
  errorData = errorData || {};
  return errorData.uncertain === true || UNCERTAIN_CALL_CODES.has(String(errorData.code || ''));
}

function getCallFailureMessage(status, errorData = {}) {
  errorData = errorData || {};
  if (isCallOutcomeUncertain(errorData)) {
    return '⚠️ The call may have been placed, but confirmation is uncertain. Do not retry or create another call until an administrator reconciles the outcome.';
  }
  if (status >= 500 && errorData.uncertain === false) {
    return 'Call setup failed before the API submitted the call. Correct the issue or try again later.';
  }
  if (status >= 500) {
    return 'The API could not confirm whether it placed the call. Check the call history before trying again; do not submit a second call until confirmed.';
  }
  const code = String(errorData.code || '');
  if (code === 'idempotency_conflict') {
    return 'This request key was already used for a different call request. Check call history before creating a new call.';
  }
  if (code === 'idempotency_failed') {
    return 'This request key has a recorded failure. No new call was submitted. Review call history, then use a new key only for an explicit new attempt.';
  }
  if (code === 'idempotency_in_progress') {
    return 'A request with this call key is still processing. Wait and check call history before creating another call.';
  }
  if (code === 'speko_exclusive_mode_enabled') {
    return 'Speko exclusive mode is active, but this call selected another provider. Update the provider selection and try again; no call was submitted.';
  }
  if (code === 'speko_unsupported_call_flow') {
    return 'This call needs keypad or payment features that Speko does not support. Choose a compatible provider; no call was submitted.';
  }
  if (code === 'speko_agent_not_found') {
    return 'The selected Speko agent is unavailable. Choose an active agent and try again; no call was submitted.';
  }
  if (code === 'speko_voice_not_found') {
    return 'The selected Speko voice is unavailable. Choose a voice from the current Speko catalogue and try again; no call was submitted.';
  }
  if (code.startsWith('speko_') && errorData.uncertain === false) {
    return 'Speko rejected the call setup before submission. Review the selected agent, voice, and provider settings, then try again.';
  }
  return null;
}

function getCallCancellationMessage({
  submissionStarted = false,
  callConfirmed = false,
  callReference = null,
  pendingAttemptPersisted = true,
} = {}) {
  if (!submissionStarted) return null;
  if (callConfirmed) {
    const reference = String(callReference || '').trim();
    return `The API confirmed that the call was accepted${reference ? ` (call reference: ${reference})` : ''}. Cancelling setup did not cancel the provider-side call; check call history for its status.`;
  }
  const base = 'Call setup was cancelled after submission began. The API/provider may still have accepted the call. Do not retry or create another call; check call history and have an administrator reconcile the outcome.';
  return pendingAttemptPersisted
    ? base
    : `${base} The bot could not durably save the pending-attempt block, so contact an administrator before starting another call.`;
}

module.exports = {
  isCallOutcomeUncertain,
  getCallFailureMessage,
  getCallCancellationMessage,
};
