import { describe, expect, it } from 'vitest';
import { FakeAdvertiser } from './advertiser.ts';

describe('FakeAdvertiser', () => {
  it('records each advertisement and the stop', async () => {
    const advertiser = new FakeAdvertiser();
    await advertiser.advertise(['19C8']);
    await advertiser.stop();
    expect(advertiser.sent.map((s) => s.uuids)).toEqual([['19C8'], null]);
  });

  it('rejects the next advertise when failNext is set and records nothing', async () => {
    const advertiser = new FakeAdvertiser();
    advertiser.failNext = true;
    await expect(advertiser.advertise(['19C8'])).rejects.toThrow('advertise failed');
    expect(advertiser.sent).toEqual([]);
  });
});
