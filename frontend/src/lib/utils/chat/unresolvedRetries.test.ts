// @vitest-environment happy-dom
import {
  UNRESOLVED_REPORT_RUNGS,
  clearUnresolvedPasses,
  noteUnresolvedPass,
  pruneUnresolvedPasses,
  readUnresolvedPasses,
} from './unresolvedRetries';
import { clearGroupNotReady, markGroupNotReady } from './notReadyRegistry';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * R-E9 AND R-E11: A RETRY THAT NEVER ENDS IS COUNTED, FROM DURABLE STATE, AND ONLY REPORTED.
 *
 * "Durable" is what is tested: every assertion reads the count back through storage alone (there is no
 * module state to lose, which is what a cold start does), and a count that a cold start would reset is
 * the defect these counters exist to avoid.
 */
let errors: ReturnType<typeof vi.spyOn>;
let warns: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  localStorage.clear();
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  warns = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('unresolvedRetries', () => {
  it('counts passes in storage, per user, per kind and per group', () => {
    expect(noteUnresolvedPass('u1', 'group-a', 'peer-unresolved')).toBe(1);
    expect(noteUnresolvedPass('u1', 'group-a', 'peer-unresolved')).toBe(2);
    expect(noteUnresolvedPass('u1', 'group-a', 'seat-unreadable')).toBe(1);
    expect(noteUnresolvedPass('u1', 'group-b', 'peer-unresolved')).toBe(1);
    expect(noteUnresolvedPass('u2', 'group-a', 'peer-unresolved')).toBe(1);
    expect(readUnresolvedPasses('u1', 'group-a', 'peer-unresolved')).toBe(2);
    expect(readUnresolvedPasses('u1', 'group-a', 'seat-unreadable')).toBe(1);
    expect(readUnresolvedPasses('u1', 'group-c', 'peer-unresolved')).toBe(0);
  });

  it('says nothing before the first rung and one accusing line at each rung', () => {
    for (let i = 1; i < UNRESOLVED_REPORT_RUNGS[0]!; i += 1) {
      noteUnresolvedPass('u1', 'group-a', 'seat-unreadable');
    }
    expect(errors).not.toHaveBeenCalled();
    noteUnresolvedPass('u1', 'group-a', 'seat-unreadable');
    expect(errors).toHaveBeenCalledTimes(1);
    const line = String(errors.mock.calls[0]![0]);
    expect(line).toContain('10 passes');
    expect(line).toContain('seat-unreadable');
    expect(line).toContain('group-a'.slice(0, 8));
    // The next pass is quiet again: a stuck group costs a line per rung, not a line per pass.
    noteUnresolvedPass('u1', 'group-a', 'seat-unreadable');
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it('keeps counting through a cold start: the count is the storage, nothing else', () => {
    for (let i = 0; i < 9; i += 1) noteUnresolvedPass('u1', 'group-a', 'peer-unresolved');
    // A cold start keeps localStorage and loses every module variable; re-importing models it.
    vi.resetModules();
    return import('./unresolvedRetries').then((fresh) => {
      expect(fresh.readUnresolvedPasses('u1', 'group-a', 'peer-unresolved')).toBe(9);
      fresh.noteUnresolvedPass('u1', 'group-a', 'peer-unresolved');
      expect(errors).toHaveBeenCalledTimes(1);
    });
  });

  it('clears one kind of one group, and says so when a stuck group got out', () => {
    for (let i = 0; i < 10; i += 1) noteUnresolvedPass('u1', 'group-a', 'peer-unresolved');
    noteUnresolvedPass('u1', 'group-a', 'seat-unreadable');
    clearUnresolvedPasses('u1', 'group-a', 'peer-unresolved');
    expect(readUnresolvedPasses('u1', 'group-a', 'peer-unresolved')).toBe(0);
    expect(readUnresolvedPasses('u1', 'group-a', 'seat-unreadable')).toBe(1);
    expect(String(warns.mock.calls.at(-1)![0])).toContain('left "peer-unresolved" after 10 passes');
    // A group that was never counted is cleared in silence.
    warns.mockClear();
    clearUnresolvedPasses('u1', 'group-z', 'peer-unresolved');
    expect(warns).not.toHaveBeenCalled();
  });

  it('restarts an unreadable count at zero and says so, instead of throwing or guessing', () => {
    localStorage.setItem(ACCOUNT_KEY.unresolvedPasses('u1', 'peer-unresolved:group-a'), 'banana');
    expect(noteUnresolvedPass('u1', 'group-a', 'peer-unresolved')).toBe(1);
    expect(String(warns.mock.calls[0]![0])).toContain('unreadable count');
  });

  it('is not counted, and says so, when the storage refuses the write', () => {
    const refusing = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    try {
      expect(noteUnresolvedPass('u1', 'group-a', 'peer-unresolved')).toBe(0);
    } finally {
      refusing.mockRestore();
    }
    expect(String(warns.mock.calls.at(-1)![0])).toContain('was not counted');
  });

  it('prunes the counts of groups that left the server list, for this user only', () => {
    noteUnresolvedPass('u1', 'group-a', 'peer-unresolved');
    noteUnresolvedPass('u1', 'group-b', 'seat-unreadable');
    noteUnresolvedPass('u2', 'group-b', 'seat-unreadable');
    expect(pruneUnresolvedPasses('u1', new Set(['group-a']))).toBe(1);
    expect(readUnresolvedPasses('u1', 'group-a', 'peer-unresolved')).toBe(1);
    expect(readUnresolvedPasses('u1', 'group-b', 'seat-unreadable')).toBe(0);
    expect(readUnresolvedPasses('u2', 'group-b', 'seat-unreadable')).toBe(1);
  });

  it('ends with the group leaving recovery (the not-ready marker is cleared)', () => {
    markGroupNotReady('u1', 'group-a');
    noteUnresolvedPass('u1', 'group-a', 'seat-unreadable');
    noteUnresolvedPass('u1', 'group-a', 'peer-unresolved');
    clearGroupNotReady('u1', 'group-a');
    expect(readUnresolvedPasses('u1', 'group-a', 'seat-unreadable')).toBe(0);
    expect(readUnresolvedPasses('u1', 'group-a', 'peer-unresolved')).toBe(0);
  });
});
