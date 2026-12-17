import { describe, expect, it, vi } from 'vitest';
import { LIVE_MANIFEST_POLL_MS, LIVE_POLL_MAX_MS, LIVE_POLL_MIN_MS } from './constants';
import { manifestPollMs } from './liveManifestPoll';

describe('manifestPollMs', () => {
  it('takes the interval the server tells', () => {
    expect(manifestPollMs({ pollAfterMs: 2_000 })).toBe(2_000);
  });

  it('uses the default for a server that tells none, or something that is not a number', () => {
    expect(manifestPollMs({})).toBe(LIVE_MANIFEST_POLL_MS);
    expect(manifestPollMs({ pollAfterMs: NaN })).toBe(LIVE_MANIFEST_POLL_MS);
    expect(manifestPollMs({ pollAfterMs: '1000' as unknown as number })).toBe(
      LIVE_MANIFEST_POLL_MS
    );
  });

  it('rounds a fractional value without warning (it is in bounds)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(manifestPollMs({ pollAfterMs: 1_500.4 })).toBe(1_500);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('holds a told value inside the bounds, and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(manifestPollMs({ pollAfterMs: 1 })).toBe(LIVE_POLL_MIN_MS);
    expect(manifestPollMs({ pollAfterMs: 600_000 })).toBe(LIVE_POLL_MAX_MS);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
