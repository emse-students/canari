// @vitest-environment happy-dom
/**
 * The ceiling of this account's own server read marks survives the session that saw it, is shared
 * by the tabs of one origin, and is never another account's (review of #2824, B).
 */
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import {
  holdReadForServerTime,
  noteServerTime,
  onFirstServerTime,
  readHeldForServerTime,
  releaseReadHeldForServerTime,
  resetServerClockForTests,
  serverTimeSeen,
} from './serverClock';
import { readBlockedByMissingServerTime, readMarkTarget } from './readState';
import type { ChatMessage } from '$lib/types';

const row = (id: string, serverAt: number): ChatMessage => ({
  id,
  senderId: 'peer',
  content: id,
  timestamp: new Date(serverAt - 100),
  serverTimestamp: serverAt,
  isOwn: false,
});

beforeEach(() => {
  localStorage.clear();
  resetServerClockForTests();
});

describe('serverClock', () => {
  it('an offline boot is bounded by what an earlier session was told', () => {
    noteServerTime('Alice', 5_000);
    resetServerClockForTests(); // the reload: memory is gone, the network is not back
    expect(serverTimeSeen('alice')).toBe(5_000);
    const msgs = [row('a', 4_000), row('b', 8_000)];
    expect(readMarkTarget(msgs, 0, false, serverTimeSeen('alice'))).toBe(5_000);
  });

  it('a follower tab that receives no frame is bounded by what the leader tab noted', () => {
    // This tab noted an old statement; the leader, same origin, noted a newer one since.
    noteServerTime('alice', 1_000);
    localStorage.setItem(ACCOUNT_KEY.serverClock('alice'), '9000');
    expect(serverTimeSeen('alice')).toBe(9_000);
  });

  it('only moves forward, ignores what is not a time, and is per account', () => {
    noteServerTime('alice', 5_000);
    noteServerTime('alice', 4_000);
    noteServerTime('alice', Number.NaN);
    noteServerTime('alice', undefined);
    expect(serverTimeSeen('alice')).toBe(5_000);
    expect(serverTimeSeen('bob')).toBe(0);
  });

  it('nothing known on this device: the server mark does not move', () => {
    expect(serverTimeSeen('alice')).toBe(0);
    expect(readMarkTarget([row('a', 4_000)], 300, false, serverTimeSeen('alice'))).toBe(300);
  });
});

describe('a read held for the first server time', () => {
  it('is held per account and conversation until released', () => {
    holdReadForServerTime('Alice', 'g-1');
    expect(readHeldForServerTime('alice', 'g-1')).toBe(true);
    expect(readHeldForServerTime('alice', 'g-2')).toBe(false);
    expect(readHeldForServerTime('bob', 'g-1')).toBe(false);
    releaseReadHeldForServerTime('alice', 'g-1');
    expect(readHeldForServerTime('alice', 'g-1')).toBe(false);
  });

  it('wakes its waiter once, on the first time stated, and never for a later one', () => {
    const wake = vi.fn();
    onFirstServerTime('alice', wake);
    noteServerTime('bob', 1_000);
    expect(wake).not.toHaveBeenCalled();
    noteServerTime('alice', 1_000);
    noteServerTime('alice', 2_000);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('a cancelled waiter is not woken, and a throwing one does not stop the others', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const cancelled = vi.fn();
    const after = vi.fn();
    onFirstServerTime('alice', cancelled)();
    onFirstServerTime('alice', () => {
      throw new Error('boom');
    });
    onFirstServerTime('alice', after);
    noteServerTime('alice', 1_000);
    expect(cancelled).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('the read mark applies once the clock is known: blocked before, moves after', () => {
    const msgs = [row('a', 4_000)];
    expect(readBlockedByMissingServerTime(msgs, 0, false, 0)).toBe(true);
    expect(readMarkTarget(msgs, 0, false, 0)).toBe(0);
    noteServerTime('alice', 5_000);
    expect(readBlockedByMissingServerTime(msgs, 0, false, serverTimeSeen('alice'))).toBe(false);
    expect(readMarkTarget(msgs, 0, false, serverTimeSeen('alice'))).toBe(4_000);
  });

  it('is not blocked when nothing foreign is unread, or for a salon', () => {
    expect(readBlockedByMissingServerTime([{ ...row('a', 4_000), isOwn: true }], 0, false, 0)).toBe(
      false
    );
    expect(readBlockedByMissingServerTime([row('a', 4_000)], 0, true, 0)).toBe(false);
  });
});
