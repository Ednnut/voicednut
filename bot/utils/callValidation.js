'use strict';

function isE164(value) {
  return /^\+[1-9]\d{1,14}$/.test(String(value || '').trim());
}

function isValidTimezone(value) {
  if (!value) return true;
  try {
    new Intl.DateTimeFormat('en', { timeZone: String(value) });
    return true;
  } catch (_) {
    return false;
  }
}

function getCallingHoursWarning(timezone, now = new Date()) {
  if (!isValidTimezone(timezone)) {
    return { warning: true, message: 'Timezone is invalid.' };
  }
  if (!timezone) return { warning: true, message: 'Timezone unknown; confirm local calling hours.' };
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      hour12: false,
      weekday: 'short',
    }).formatToParts(now);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value);
    const weekday = parts.find((part) => part.type === 'weekday')?.value;
    const allowed = weekday !== 'Sat' && weekday !== 'Sun' && hour >= 8 && hour < 21;
    return allowed
      ? { warning: false, message: 'Within suggested 08:00–21:00 calling hours.' }
      : { warning: true, message: 'Outside suggested 08:00–21:00 local calling hours.' };
  } catch (_) {
    return { warning: true, message: 'Could not verify local calling hours.' };
  }
}

module.exports = { isE164, isValidTimezone, getCallingHoursWarning };
