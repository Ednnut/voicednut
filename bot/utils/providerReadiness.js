function buildCallReadinessMap(status = {}) {
  const callReadiness = status.providers?.call?.readiness || {};
  const spekoReady = typeof callReadiness.speko === 'boolean'
    ? callReadiness.speko
    : typeof status.speko_ready === 'boolean'
      ? status.speko_ready
      : null;
  return {
    twilio: typeof callReadiness.twilio === 'boolean' ? callReadiness.twilio : !!status.twilio_ready,
    plivo: typeof callReadiness.plivo === 'boolean' ? callReadiness.plivo : !!status.plivo_ready,
    vonage: typeof callReadiness.vonage === 'boolean' ? callReadiness.vonage : !!status.vonage_ready,
    speko: spekoReady,
  };
}

function getProviderReadiness(status = {}, channel, provider) {
  const normalizedProvider = String(provider || '').toLowerCase();
  const readiness = status.providers?.[channel]?.readiness || {};
  if (typeof readiness[normalizedProvider] === 'boolean') {
    return readiness[normalizedProvider];
  }
  if (channel === 'call') {
    const callReadiness = buildCallReadinessMap(status);
    if (typeof callReadiness[normalizedProvider] === 'boolean') {
      return callReadiness[normalizedProvider];
    }
  }
  return null;
}

module.exports = { buildCallReadinessMap, getProviderReadiness };
