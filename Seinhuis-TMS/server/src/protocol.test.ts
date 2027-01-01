import { describe, expect, it } from 'vitest';
import { emptyLayout } from './layout/layout.ts';
import { parseClientMessage } from './protocol.ts';

const messages = [
  { type: 'auth', pin: '1234' },
  { type: 'setSpeed', trainId: 't1', percent: -40 },
  { type: 'stopAll' },
  { type: 'throwSwitch', switchId: 's1', position: 'turn' },
  { type: 'setSwitchPosition', switchId: 's1', position: 'turn' },
  { type: 'saveTrain', train: { id: 't1', name: 'Red', deviceId: 'd1', settings: { port: 'A' } } },
  { type: 'deleteTrain', id: 't1' },
  { type: 'saveSwitch', switch: { id: 's1', name: 'Yard', deviceId: 'b1', settings: { index: 0 } } },
  { type: 'deleteSwitch', id: 's1' },
  { type: 'saveDevice', device: { id: 'b1', name: 'Box', driver: 'aseries', settings: {} } },
  { type: 'deleteDevice', id: 'b1' },
  { type: 'deviceAction', deviceId: 'b1', action: 'pair' },
  { type: 'driverAction', driver: 'poweredUp', action: 'scan' },
  { type: 'saveDriverSettings', driver: 'mqtt', settings: { boardPassword: 'abcdefgh' } },
  { type: 'setPin', pin: '1234' },
  { type: 'setPin', pin: null },
  { type: 'dismissError', index: 0 },
  { type: 'saveLayout', layout: emptyLayout(), baseVersion: 0 },
  { type: 'setManualSwitch', x: 2, y: 3, position: 'turn' },
  { type: 'setLight', lightId: 'l1', on: true },
  { type: 'setLight', lightId: 'l1', on: false },
  { type: 'setSignal', signalId: 'g1', aspect: 'stop' },
  { type: 'setSignal', signalId: 'g1', aspect: 'go' },
  { type: 'setSignal', signalId: 'g1', aspect: 'caution' },
  { type: 'saveLight', light: { id: 'l1', name: 'Lamp', deviceId: 'd1', settings: { port: 'B' }, follow: { kind: 'manual' } } },
  { type: 'deleteLight', id: 'l1' },
  { type: 'saveSignal', signal: { id: 'g1', name: 'Exit', lights: { stop: 'l1' }, mode: 'manual', rules: [] } },
  { type: 'deleteSignal', id: 'g1' },
  { type: 'placeTrain', trainId: 't1', blockId: 'k1', x: 2, y: 3, toward: 6 },
  { type: 'unplaceTrain', trainId: 't1' },
  { type: 'startPlan', trainId: 't1' },
  { type: 'pausePlan', trainId: 't1' },
  { type: 'resumePlan', trainId: 't1' },
  { type: 'stopPlan', trainId: 't1' },
  { type: 'savePlan', plan: { trainId: 't1', steps: [{ kind: 'reverse' }], repeat: true } },
  { type: 'deletePlan', trainId: 't1' },
  { type: 'calibrate', trainId: 't1', mark: 'start' },
  { type: 'calibrate', trainId: 't1', mark: 'passing' },
  { type: 'calibrate', trainId: 't1', mark: 'atStop' },
  { type: 'calibrate', trainId: 't1', mark: 'stop' },
  { type: 'confirmManualSwitch', trainId: 't1' },
  { type: 'saveEngineSettings', marginMs: 2000 },
  { type: 'setSpeedUp', factor: 1 },
  { type: 'setSpeedUp', factor: 10 },
  { type: 'estimateTimings', trainId: 't1', cellsPerSecond: 2 },
  { type: 'estimateTimings', trainId: 't1', cellsPerSecond: 0.1 },
  { type: 'saveSensor', sensor: { id: 'g1', name: 'Gate', deviceId: 'm1', settings: { debounceMs: 2000 } } },
  { type: 'deleteSensor', id: 'g1' },
  { type: 'acceptSuggestion', trainId: 't1' },
  { type: 'dismissSuggestion', trainId: 't1' },
  { type: 'adjustTiming', trainId: 't1', timing: { blockId: 'k1', kind: 'stop', from: '3,2,2', to: null }, byMs: -50 },
  { type: 'setSpeedError', trainId: 't1', percent: -20 },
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
    ['a layout without baseVersion', '{"type":"saveLayout","layout":{}}', 'baseVersion'],
    ['a baseVersion that is no number', '{"type":"saveLayout","layout":{},"baseVersion":"0"}', 'baseVersion'],
    ['a missing layout', '{"type":"saveLayout","baseVersion":0}', 'layout'],
    ['a fractional x', '{"type":"setManualSwitch","x":1.5,"y":0,"position":"turn"}', 'x'],
    ['a y that is no number', '{"type":"setManualSwitch","x":1,"y":"0","position":"turn"}', 'y'],
    ['a bad manual position', '{"type":"setManualSwitch","x":1,"y":0,"position":null}', 'position'],
    ['a device without id', '{"type":"saveDevice","device":{}}', 'device'],
    ['a device id that is no text', '{"type":"deleteDevice","id":1}', 'id'],
    ['a device action without action', '{"type":"deviceAction","deviceId":"b1"}', 'action'],
    ['a driver action without driver', '{"type":"driverAction","action":"scan"}', 'driver'],
    ['driver settings that are no object', '{"type":"saveDriverSettings","driver":"mqtt","settings":"x"}', 'settings'],
    ['a light state that is no boolean', '{"type":"setLight","lightId":"l1","on":"yes"}', 'setLight: missing or invalid on'],
    ['a light without lightId', '{"type":"setLight","on":true}', 'setLight: missing or invalid lightId'],
    ['an unknown aspect', '{"type":"setSignal","signalId":"g1","aspect":"red"}', 'setSignal: missing or invalid aspect'],
    ['a signal without signalId', '{"type":"setSignal","aspect":"go"}', 'setSignal: missing or invalid signalId'],
    ['a light without id', '{"type":"saveLight","light":{}}', 'saveLight: missing or invalid light'],
    ['a signal without id', '{"type":"saveSignal","signal":{}}', 'saveSignal: missing or invalid signal'],
    ['a light id that is no text', '{"type":"deleteLight","id":1}', 'deleteLight: missing or invalid id'],
    ['a signal id that is missing', '{"type":"deleteSignal"}', 'deleteSignal: missing or invalid id'],
    ['a bad mark', '{"type":"calibrate","trainId":"t1","mark":"halfway"}', 'calibrate: missing or invalid mark'],
    ['a toward over 7', '{"type":"placeTrain","trainId":"t1","blockId":"k1","x":2,"y":3,"toward":8}', 'placeTrain: missing or invalid toward'],
    ['a fractional toward', '{"type":"placeTrain","trainId":"t1","blockId":"k1","x":2,"y":3,"toward":1.5}', 'placeTrain: missing or invalid toward'],
    ['a toward that is a direction name', '{"type":"placeTrain","trainId":"t1","blockId":"k1","x":2,"y":3,"toward":"north"}', 'placeTrain: missing or invalid toward'],
    ['a placeTrain without blockId', '{"type":"placeTrain","trainId":"t1","x":2,"y":3,"toward":0}', 'placeTrain: missing or invalid blockId'],
    ['a plan without trainId', '{"type":"savePlan","plan":{"steps":[]}}', 'savePlan: missing or invalid plan'],
    ['a plan that is no object', '{"type":"savePlan","plan":"t1"}', 'savePlan: missing or invalid plan'],
    ['a margin that is no number', '{"type":"saveEngineSettings","marginMs":"2000"}', 'saveEngineSettings: missing or invalid marginMs'],
    ['a startPlan without trainId', '{"type":"startPlan"}', 'startPlan: missing or invalid trainId'],
    ['a speed-up that is no number', '{"type":"setSpeedUp","factor":"5"}', 'setSpeedUp: missing or invalid factor'],
    ['a speed-up that is not offered', '{"type":"setSpeedUp","factor":3}', 'setSpeedUp: missing or invalid factor'],
    ['a missing speed-up', '{"type":"setSpeedUp"}', 'setSpeedUp: missing or invalid factor'],
    ['an estimate without trainId', '{"type":"estimateTimings","cellsPerSecond":2}', 'estimateTimings: missing or invalid trainId'],
    ['cells per second that are no number', '{"type":"estimateTimings","trainId":"t1","cellsPerSecond":"2"}', 'estimateTimings: missing or invalid cellsPerSecond'],
    ['missing cells per second', '{"type":"estimateTimings","trainId":"t1"}', 'estimateTimings: missing or invalid cellsPerSecond'],
    ['a speed error that is text', '{"type":"setSpeedError","trainId":"t1","percent":"20"}', 'setSpeedError: missing or invalid percent'],
    ['a speed error without trainId', '{"type":"setSpeedError","percent":20}', 'setSpeedError: missing or invalid trainId'],
    ['a sensor without id', '{"type":"saveSensor","sensor":{"name":"Gate"}}', 'saveSensor: missing or invalid sensor'],
    ['a sensor id that is no text', '{"type":"deleteSensor","id":1}', 'deleteSensor: missing or invalid id'],
    ['a suggestion without trainId', '{"type":"acceptSuggestion"}', 'acceptSuggestion: missing or invalid trainId'],
    ['an adjustment without a time', '{"type":"adjustTiming","trainId":"t1","byMs":50}', 'adjustTiming: missing or invalid timing'],
    ['an adjustment by half a millisecond', '{"type":"adjustTiming","trainId":"t1","timing":{},"byMs":0.5}', 'adjustTiming: missing or invalid byMs'],
    ['a dismissal without trainId', '{"type":"dismissSuggestion"}', 'dismissSuggestion: missing or invalid trainId'],
  ])('rejects %s', (_, raw, reason) => {
    expect(() => parseClientMessage(raw)).toThrow(reason);
  });

  it.each(['pairBox', 'scanHubs', 'connectHub', 'saveBox', 'deleteBox'])('no longer knows %s', (type) => {
    expect(() => parseClientMessage(JSON.stringify({ type, boxId: 'b1', hubId: 'h1', id: 'b1', box: { id: 'b1' } })))
      .toThrow('unknown type');
  });

  it('accepts a saveLayout with a full 64 x 64 layout', () => {
    const positions = Array.from({ length: 64 * 64 }, (_, i) => ({ x: i % 64, y: Math.floor(i / 64) }));
    const layout = {
      version: 0,
      width: 64,
      height: 64,
      cells: positions.map((p) => ({ ...p, kind: 'crossingDiagonal', rotation: 7 })),
      blocks: [{ id: 'k1', name: 'All', color: '#e6194b', speedClass: 'normal', cells: positions, stopPoints: [] }],
    };
    const message = { type: 'saveLayout', layout, baseVersion: 0 };
    expect(parseClientMessage(JSON.stringify(message))).toEqual(message);
  });

  it('accepts a message of 1 MiB and refuses one byte more', () => {
    const empty = JSON.stringify({ type: 'auth', pin: '' });
    // Two bytes per character: the limit counts bytes.
    const room = 1024 * 1024 - empty.length;
    const pin = 'é'.repeat(Math.floor(room / 2)) + 'x'.repeat(room % 2);
    expect(parseClientMessage(JSON.stringify({ type: 'auth', pin })).type).toBe('auth');
    expect(() => parseClientMessage(JSON.stringify({ type: 'auth', pin: `${pin}x` }))).toThrow('message too large');
  });
});
