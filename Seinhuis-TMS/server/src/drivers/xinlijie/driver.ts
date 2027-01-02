import { PAIRING, packet } from '../../hardware/xinlijie.ts';
import type { PacketQueue } from '../../hardware/packetQueue.ts';
import type { ScanPause } from '../../hardware/scanPause.ts';
import { BroadcastDriver } from '../broadcastDriver.ts';
import { XINLIJIE_INFO } from './info.ts';

export class XinlijieDriver extends BroadcastDriver {
  constructor(queue: PacketQueue, pause?: ScanPause) {
    super(queue, { info: XINLIJIE_INFO, label: 'Xinlijie', outputs: ['A', 'B', 'C', 'D'], pairing: PAIRING, packet }, pause);
  }
}
