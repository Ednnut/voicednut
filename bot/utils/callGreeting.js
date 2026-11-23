const RECIPIENT_NAME_TOKEN = /\{\{?(?:recipient_name|customer_name|victim_name|name)\}\}?/gi;
const OPENING_GREETING_TOKEN = /^(?:hello|hi|hey|good\s+(?:morning|afternoon|evening))\b[^.!?\n]{0,100}\{\{?(?:recipient_name|customer_name|victim_name|name)\}\}?/i;
const OPENING_GREETING_WITH_NAME = /^(?:hello|hi|hey)\s+([^,!.?\n]{1,60})[,!.?]\s*/iu;
const GENERIC_OPENING_GREETING = /^(?:hello|hi|hey)(?:\s+there)?[,!.?]?\s*/i;
const NON_NAME_GREETING_TEXT = /^(?:this is|i am|i'm|we are|we're|my name is|welcome|our team)\b/i;

function sanitizeRecipientName(rawName) {
  const name = String(rawName || '')
    .replace(/[^\p{L}\p{M}0-9\s'’\-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return name || null;
}

function buildPersonalizedFirstMessage(baseMessage, recipientName, personaLabel) {
  const name = sanitizeRecipientName(recipientName);
  const rawMessage = String(baseMessage || '').trim();
  if (!name) return rawMessage || baseMessage;

  const hasNameTokenInGreeting = OPENING_GREETING_TOKEN.test(rawMessage);
  RECIPIENT_NAME_TOKEN.lastIndex = 0;
  const substituted = rawMessage.replace(RECIPIENT_NAME_TOKEN, name);
  if (hasNameTokenInGreeting) return substituted;
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const alreadyPersonalizedGreeting = new RegExp(
    `^(?:hello|hi|hey)\\s+${escapedName}[,!.?]?\\s*`,
    'iu',
  );
  if (alreadyPersonalizedGreeting.test(substituted)) return substituted;

  if (!substituted) {
    const brandLabel = String(personaLabel || 'our team').replace(/[\r\n]+/g, ' ').trim();
    return `Hello ${name}! Welcome to ${brandLabel || 'our team'}.`;
  }

  const namedGreetingMatch = substituted.match(OPENING_GREETING_WITH_NAME);
  const existingNamedGreeting = namedGreetingMatch &&
    !NON_NAME_GREETING_TEXT.test(namedGreetingMatch[1].trim())
    ? namedGreetingMatch
    : null;
  const genericGreeting = existingNamedGreeting || substituted.match(GENERIC_OPENING_GREETING);
  const remainder = genericGreeting
    ? substituted.slice(genericGreeting[0].length).trim()
    : substituted;
  const openingRemainder = remainder
    ? `${remainder.charAt(0).toLocaleUpperCase()}${remainder.slice(1)}`
    : '';
  return `Hello ${name}!${openingRemainder ? ` ${openingRemainder}` : ''}`;
}

module.exports = { sanitizeRecipientName, buildPersonalizedFirstMessage };
