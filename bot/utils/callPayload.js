const { randomUUID } = require('crypto');

function buildOutboundCallPayload({
  number,
  userChatId,
  customerName = null,
  payloadUpdates = {},
  provider,
  idempotencyKey = randomUUID(),
}) {
  return {
    ...payloadUpdates,
    number,
    user_chat_id: String(userChatId || ''),
    customer_name: customerName || null,
    idempotency_key: idempotencyKey,
    preferred_provider: String(provider || '').trim().toLowerCase(),
  };
}

module.exports = { buildOutboundCallPayload };
