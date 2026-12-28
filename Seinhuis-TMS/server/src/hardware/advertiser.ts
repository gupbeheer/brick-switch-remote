// Sends lists of service UUIDs as Bluetooth advertisements.
export interface Radio {
  // Resolves once the packet is on the air; replaces what was there.
  advertise(uuids: readonly string[]): Promise<void>;
  // Only on a shared radio: whether the last packet has to keep coming back.
  keep?(on: boolean): void;
}

export interface Advertiser extends Radio {
  stop(): Promise<void>;
}

// For tests: records what would have been sent.
export class FakeAdvertiser implements Advertiser {
  sent: Array<{ at: number; uuids: string[] | null }> = [];
  failNext = false;

  async advertise(uuids: readonly string[]): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('advertise failed');
    }
    this.sent.push({ at: Date.now(), uuids: [...uuids] });
  }

  async stop(): Promise<void> {
    this.sent.push({ at: Date.now(), uuids: null });
  }
}
