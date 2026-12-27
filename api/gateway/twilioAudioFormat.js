"use strict";

// Twilio's current media stream path sends 8-bit mu-law samples at 8 kHz
// directly to the WebSocket, so bytes per second equals samples per second.
const TWILIO_AUDIO_FORMAT = Object.freeze({
  encoding: "mulaw",
  sampleRate: 8000,
  container: "none",
  bytesPerSecond: 8000,
});

module.exports = { TWILIO_AUDIO_FORMAT };
