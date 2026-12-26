import { describe, expect, it } from 'vitest';
import { newSwitch } from './config.ts';
import { parseClientMessage } from './protocol.ts';

const messages = [
  { type: 'auth', pin: '1234' },
  { type: 'setSpeed', trainId: 't1', percent: -40 },
  { type: 'stopAll' },
  { type: 'throwSwitch', switchId: 's1', position: 'turn' },
  { type: 'pairBox', boxId: 'b1' },
  { type: 'scanHubs' },
  { type: 'connectHub', hubId: 'h1' },
  { type: 'saveTrain', train: { id: 't1', name: 'Red', hubId: 'h1', port: 'A' } },
  { type: 'deleteTrain', id: 't1' },
  { type: 'saveSwitch', switch: newSwitch('s1', 'b1', 'A') },
  { type: 'deleteSwitch', id: 's1' },
  { type: 'saveBox', box: { id: 'b1', name: 'Box', kind: 'aseries' } },
  { type: 'deleteBox', id: 'b1' },
  { type: 'setPin', pin: '1234' },
  { type: 'setPin', pin: null },
  { type: 'dismissError', index: 0 },
];

describe('parseClientMessage', () => {
  it.each(messages)('accepts $type', (message) => {
    expect(parseClientMessage(JSON.stringify(message))).toEqual(message);
  });

  it.each([
    ['not JSON', 'nope{', 'not JSON'],
    ['not an object', '[1]', 'not an object'],
    ['null', 'null', 'not an object'],
    ['no type', '{}', 'unknown type'],
    ['an unknown type', '{"type":"reboot"}', 'unknown type'],
    ['an inherited name as type', '{"type":"toString"}', 'unknown type'],
    ['a missing field', '{"type":"setSpeed","trainId":"t1"}', 'percent'],
    ['a wrong field type', '{"type":"setSpeed","trainId":"t1","percent":"50"}', 'percent'],
    ['a bad position', '{"type":"throwSwitch","switchId":"s1","position":"left"}', 'position'],
    ['a train that is no object', '{"type":"saveTrain","train":"t1"}', 'train'],
    ['a switch without id', '{"type":"saveSwitch","switch":{}}', 'switch'],
    ['a missing pin', '{"type":"setPin"}', 'pin'],
  ])('rejects %s', (_, raw, reason) => {
    expect(() => parseClientMessage(raw)).toThrow(reason);
  });

  it('rejects a message over 16 KB', () => {
    const raw = JSON.stringify({ type: 'auth', pin: 'é'.repeat(8192) });
    expect(() => parseClientMessage(raw)).toThrow('too large');
  });
});
