import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  holdOwnMembershipCommit,
  resetOwnMembershipCommitForTest,
  untilOwnMembershipCommitSettled,
} from './ownMembershipCommit';

afterEach(() => {
  resetOwnMembershipCommitForTest();
  vi.restoreAllMocks();
});

/** Whether a promise has settled, read after the microtask queue drained. */
async function settled(p: Promise<void>): Promise<boolean> {
  let done = false;
  void p.then(() => (done = true));
  for (let i = 0; i < 10; i++) await Promise.resolve();
  return done;
}

describe('own membership commit hold', () => {
  it('resolves at once when nothing is owed', async () => {
    expect(await settled(untilOwnMembershipCommitSettled('g1'))).toBe(true);
  });

  it('waits until the hold is lowered, and only for its own group', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const lower = holdOwnMembershipCommit('g1');
    const waiting = untilOwnMembershipCommitSettled('g1');
    expect(await settled(waiting)).toBe(false);
    expect(await settled(untilOwnMembershipCommitSettled('g2'))).toBe(true);
    lower();
    expect(await settled(waiting)).toBe(true);
  });

  it('waits for every overlapping hold, and lowering twice is harmless', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const a = holdOwnMembershipCommit('g1');
    const b = holdOwnMembershipCommit('g1');
    const waiting = untilOwnMembershipCommitSettled('g1');
    a();
    a();
    expect(await settled(waiting)).toBe(false);
    b();
    expect(await settled(waiting)).toBe(true);
  });

  it('a test reset wakes the waiters parked on a hold', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    holdOwnMembershipCommit('g1');
    const waiting = untilOwnMembershipCommitSettled('g1');
    expect(await settled(waiting)).toBe(false);
    resetOwnMembershipCommitForTest();
    expect(await settled(waiting)).toBe(true);
  });
});
