import { livePollAfterMs } from './live-poll-interval';
import { LIVE_POLL_TIERS, LIVE_SEAT_LEASE_MS } from './live.constants';

describe('the manifest poll interval the server tells', () => {
  it('is one second up to 100 viewers, then slower as the audience grows', () => {
    expect(livePollAfterMs(0)).toBe(1_000);
    expect(livePollAfterMs(24)).toBe(1_000);
    expect(livePollAfterMs(100)).toBe(1_000);
    expect(livePollAfterMs(101)).toBe(2_000);
    expect(livePollAfterMs(300)).toBe(2_000);
    expect(livePollAfterMs(301)).toBe(3_000);
    expect(livePollAfterMs(100_000)).toBe(3_000);
  });

  it('answers the fastest tier when the broadcaster count did not answer', () => {
    expect(livePollAfterMs(null)).toBe(1_000);
  });

  it('never exceeds what the seat lease renews on, many polls over', () => {
    for (const t of LIVE_POLL_TIERS) expect(t.ms * 5).toBeLessThan(LIVE_SEAT_LEASE_MS);
  });
});
