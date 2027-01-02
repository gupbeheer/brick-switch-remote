import { PAIRING, packet } from '../../hardware/aSeries.ts';
import type { PacketQueue } from '../../hardware/packetQueue.ts';
import type { ScanPause } from '../../hardware/scanPause.ts';
import { BroadcastDriver } from '../broadcastDriver.ts';
import { ASERIES_INFO } from './info.ts';

export class ASeriesDriver extends BroadcastDriver {
  constructor(queue: PacketQueue, pause?: ScanPause) {
    super(queue, { info: ASERIES_INFO, label: 'A Series', outputs: ['A', 'B', 'C', 'D'], pairing: PAIRING, packet }, pause);
  }
}
