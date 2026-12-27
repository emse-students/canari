// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getSeenUpTo = vi.fn();
const advanceSeenUpTo = vi.fn();
vi.mock('$lib/posts/api', () => ({
  getSeenUpTo: (...a: unknown[]) => getSeenUpTo(...a),
  advanceSeenUpTo: (...a: unknown[]) => advanceSeenUpTo(...a),
}));

import {
  LEGACY_SEEN_KEY,
  createSeenUpToPusher,
  loadSeenUpTo,
  readLocalSeenUpTo,
  seenKeyFor,
} from './seenUpTo';

describe('seen up to, the device side', () => {
  beforeEach(() => {
    localStorage.clear();
    getSeenUpTo.mockReset();
    advanceSeenUpTo.mockReset().mockImplementation((v: number) => Promise.resolve({ seenUpTo: v }));
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('seeds an account from the legacy per-device key, scoped per account afterwards', () => {
    localStorage.setItem(LEGACY_SEEN_KEY, '500');
    expect(readLocalSeenUpTo('u1')).toBe(500);
    localStorage.setItem(seenKeyFor('u1'), '900');
    expect(readLocalSeenUpTo('u1')).toBe(900);
    expect(readLocalSeenUpTo('u2')).toBe(500);
  });

  it("takes the server's date when it is greater, so two devices agree", async () => {
    localStorage.setItem(seenKeyFor('u1'), '100');
    getSeenUpTo.mockResolvedValue({ seenUpTo: 700 });
    expect(await loadSeenUpTo('u1')).toBe(700);
    expect(localStorage.getItem(seenKeyFor('u1'))).toBe('700');
    expect(advanceSeenUpTo).not.toHaveBeenCalled();
  });

  it('pushes the device date up once when it is ahead of the server (first run after the update)', async () => {
    localStorage.setItem(seenKeyFor('u1'), '800');
    getSeenUpTo.mockResolvedValue({ seenUpTo: null });
    expect(await loadSeenUpTo('u1')).toBe(800);
    expect(advanceSeenUpTo).toHaveBeenCalledWith(800);
  });

  it('serves the device copy when the server does not answer', async () => {
    localStorage.setItem(seenKeyFor('u1'), '300');
    getSeenUpTo.mockRejectedValue(new Error('offline'));
    expect(await loadSeenUpTo('u1')).toBe(300);
  });

  it('batches a scroll into one request carrying the greatest date, and never sends it twice', async () => {
    const pusher = createSeenUpToPusher('u1', 1000);
    pusher.note(10);
    pusher.note(30);
    pusher.note(20);
    expect(localStorage.getItem(seenKeyFor('u1'))).toBe('30');
    expect(advanceSeenUpTo).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(advanceSeenUpTo).toHaveBeenCalledTimes(1);
    expect(advanceSeenUpTo).toHaveBeenCalledWith(30);
    await pusher.flush();
    expect(advanceSeenUpTo).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed send pending and retries it on the next flush', async () => {
    const pusher = createSeenUpToPusher('u1', 1000);
    advanceSeenUpTo.mockRejectedValueOnce(new Error('503'));
    pusher.note(40);
    await vi.advanceTimersByTimeAsync(1000);
    await pusher.flush();
    expect(advanceSeenUpTo).toHaveBeenCalledTimes(2);
  });
});
