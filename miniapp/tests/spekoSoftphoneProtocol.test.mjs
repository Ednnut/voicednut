import assert from 'node:assert/strict';
import test from 'node:test';
import { getDtmfCode, parseSpekoDataMessage } from '../softphone/spekoSoftphoneProtocol.mjs';

const encode = (message) => new TextEncoder().encode(JSON.stringify(message));

test('parses incoming human calls and only includes an object caller', () => {
  assert.deepEqual(parseSpekoDataMessage('speko.human_call', encode({
    type: 'incoming_call', callId: 'call-1', controlId: 'control-1', caller: { name: 'Operator' },
  })), {
    type: 'incoming_call', callId: 'call-1', controlId: 'control-1', caller: { name: 'Operator' },
  });
  assert.deepEqual(parseSpekoDataMessage('speko.human_call', encode({
    type: 'incoming_call', callId: 'call-1', controlId: 'control-1', caller: 'invalid',
  })), { type: 'incoming_call', callId: 'call-1', controlId: 'control-1' });
});

test('normalizes call events and parses DTMF press messages', () => {
  assert.deepEqual(parseSpekoDataMessage('speko.human_call', encode({
    type: 'call_event', event: { callId: 'call-2' },
  })), { type: 'call_event', eventType: 'Call updated', callId: 'call-2' });
  assert.deepEqual(parseSpekoDataMessage('speko.call_control', encode({
    type: 'dtmf.press', digits: '12#',
  })), { type: 'dtmf.press', digits: '12#' });
});

test('rejects unsupported topics, malformed payloads, and incomplete messages', () => {
  assert.equal(parseSpekoDataMessage('other.topic', encode({ type: 'dtmf.press', digits: '1' })), null);
  assert.equal(parseSpekoDataMessage('speko.call_control', new Uint8Array([0xff])), null);
  assert.equal(parseSpekoDataMessage('speko.call_control', encode({ type: 'dtmf.press', digits: 1 })), null);
  assert.equal(parseSpekoDataMessage('speko.human_call', encode({ type: 'incoming_call', callId: 'call-1' })), null);
});

test('maps supported DTMF symbols and rejects unknown symbols', () => {
  assert.equal(getDtmfCode('0'), 0);
  assert.equal(getDtmfCode('#'), 11);
  assert.equal(getDtmfCode('a'), 12);
  assert.equal(getDtmfCode('D'), 15);
  assert.equal(getDtmfCode('x'), undefined);
});
