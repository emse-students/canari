// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getSeenUpTo = vi.fn();
const advanceSeenUpTo = vi.fn();
vi.mock('$lib/posts/api', () => ({
  getSeenUpTo: (...a: unknown[]) => getSeenUpTo(...a),
  advanceSeenUpTo: (...a: unknown[]) => advanceSeenUpTo(...a),
}));

import { ACCOUNT_KEY, accountLocalStorageKeysIn } from '$lib/utils/accountLocalKeys';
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

  it('hands the legacy per-device key to the FIRST account that reads it, and to no other', () => {
    localStorage.setItem(LEGACY_SEEN_KEY, '500');
    expect(readLocalSeenUpTo('u1')).toBe(500);
    expect(localStorage.getItem(LEGACY_SEEN_KEY)).toBeNull();
    expect(localStorage.getItem(seenKeyFor('u1'))).toBe('500');
    // A second account on the same device does not inherit the first one's instant.
    expect(readLocalSeenUpTo('u2')).toBe(0);
    localStorage.setItem(seenKeyFor('u1'), '900');
    expect(readLocalSeenUpTo('u1')).toBe(900);
  });

  it('keeps the per-account copy in the account key list a sign-out sweeps', () => {
    expect(seenKeyFor('u1')).toBe(ACCOUNT_KEY.feedSeenUpTo('u1'));
    localStorage.setItem(seenKeyFor('u1'), '5');
    localStorage.setItem(seenKeyFor('u2'), '6');
    expect(accountLocalStorageKeysIn(localStorage, 'u1')).toEqual([seenKeyFor('u1')]);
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

  it('keeps what the server answers to the seed push, so a clamped future date does not hide posts', async () => {
    localStorage.setItem(seenKeyFor('u1'), '9999999999999');
    getSeenUpTo.mockResolvedValue({ seenUpTo: null });
    advanceSeenUpTo.mockResolvedValue({ seenUpTo: 1234 });
    expect(await loadSeenUpTo('u1')).toBe(1234);
    expect(localStorage.getItem(seenKeyFor('u1'))).toBe('1234');
  });

  it('serves the device copy when the server does not answer', async () => {
    localStorage.setItem(seenKeyFor('u1'), '300');
    getSeenUpTo.mockRejectedValue(new Error('offline'));
    expect(await loadSeenUpTo('u1')).toBe(300);
  });

  it('is a debounce: a scroll that never pauses for the delay sends nothing until it does', async () => {
    const pusher = createSeenUpToPusher('u1', 1000);
    for (let t = 1; t <= 5; t++) {
      pusher.note(t);
      await vi.advanceTimersByTimeAsync(800);
    }
    expect(advanceSeenUpTo).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(advanceSeenUpTo).toHaveBeenCalledTimes(1);
    expect(advanceSeenUpTo).toHaveBeenCalledWith(5, { leaving: false });
  });

  it('does not lower the copy when the answer to an older push arrives after a newer note', async () => {
    const pusher = createSeenUpToPusher('u1', 1000);
    let answer: (v: { seenUpTo: number }) => void = () => {};
    advanceSeenUpTo.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    pusher.note(10);
    const inFlight = pusher.flush();
    pusher.note(20);
    answer({ seenUpTo: 10 });
    await inFlight;
    expect(localStorage.getItem(seenKeyFor('u1'))).toBe('20');
    // The newer date is still pending and goes out next.
    await pusher.flush();
    expect(advanceSeenUpTo).toHaveBeenLastCalledWith(20, { leaving: false });
  });

  it('asks a request sent as the page is left to outlive it', async () => {
    const pusher = createSeenUpToPusher('u1', 1000);
    pusher.note(7);
    await pusher.flush(true);
    expect(advanceSeenUpTo).toHaveBeenCalledWith(7, { leaving: true });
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
    expect(advanceSeenUpTo).toHaveBeenCalledWith(30, { leaving: false });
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
