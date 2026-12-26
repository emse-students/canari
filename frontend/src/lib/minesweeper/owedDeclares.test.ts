// @vitest-environment happy-dom
/**
 * THE OWED DECLARATIONS (owner review, 2026-12-16): written before they are sent, cleared when settled, validated on
 * read like the tutorial progress, and bounded.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_OWED_DECLARES,
  loadOwedDeclares,
  oweDeclare,
  owedDeclaresKey,
  settleDeclare,
} from './owedDeclares';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('owed declarations', () => {
  it('keeps the figures of an owed loss summary, and drops one whose figures are not numbers', () => {
    setCurrentUserId('alice');
    const loss = { durationMs: 1, cellsOpened: 2, minesFound: 3, flagsPlaced: 4 };
    oweDeclare({ event: 'loss_summary', challengeId: 'c1', loss });
    expect(loadOwedDeclares()).toEqual([{ event: 'loss_summary', challengeId: 'c1', loss }]);
    const key = owedDeclaresKey() as string;
    localStorage.setItem(
      key,
      JSON.stringify([{ event: 'loss_summary', challengeId: 'c2', loss: { durationMs: 'x' } }])
    );
    expect(loadOwedDeclares()).toEqual([]);
    setCurrentUserId(null);
  });

  it('keeps each account its own debts: one account owed event is never read, or sent, as another', () => {
    setCurrentUserId('alice');
    oweDeclare({ event: 'legacy_entry' });
    expect(loadOwedDeclares()).toEqual([{ event: 'legacy_entry', challengeId: undefined }]);
    setCurrentUserId('bob');
    expect(loadOwedDeclares()).toEqual([]);
    setCurrentUserId('alice');
    expect(loadOwedDeclares()).toHaveLength(1);
    setCurrentUserId(null);
  });

  it('has no bucket without an account: nothing is written, the drop is logged', () => {
    setCurrentUserId(null);
    expect(owedDeclaresKey()).toBeNull();
    oweDeclare({ event: 'legacy_entry' });
    expect(vi.mocked(console.warn)).toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('keeps the expiry date of a challenge across a reload', () => {
    setCurrentUserId('alice');
    oweDeclare({ event: 'loss_note', challengeId: 'c1', until: 1234 });
    expect(loadOwedDeclares()).toEqual([{ event: 'loss_note', challengeId: 'c1', until: 1234 }]);
  });

  it('keeps one entry per event and challenge, and clears it when settled', () => {
    oweDeclare({ event: 'tutorial_done' });
    oweDeclare({ event: 'tutorial_done' });
    oweDeclare({ event: 'loss_note', challengeId: 'c1' });
    expect(loadOwedDeclares()).toHaveLength(2);
    settleDeclare({ event: 'tutorial_done' });
    expect(loadOwedDeclares()).toEqual([{ event: 'loss_note', challengeId: 'c1' }]);
    settleDeclare({ event: 'loss_note', challengeId: 'c1' });
    expect(localStorage.getItem(owedDeclaresKey()!)).toBeNull();
  });

  it('reads a stored value that is not what we wrote as none, and says so', () => {
    const warn = vi.mocked(console.warn);
    localStorage.setItem(owedDeclaresKey()!, '{not json');
    expect(loadOwedDeclares()).toEqual([]);
    localStorage.setItem(owedDeclaresKey()!, '{"a":1}');
    expect(loadOwedDeclares()).toEqual([]);
    localStorage.setItem(owedDeclaresKey()!, '[{"event":3},{"event":"og"}]');
    expect(loadOwedDeclares()).toEqual([{ event: 'og', challengeId: undefined }]);
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('is bounded: the oldest falls off, logged', () => {
    for (let i = 0; i < MAX_OWED_DECLARES + 2; i++)
      oweDeclare({ event: 'loss_note', challengeId: `c${i}` });
    const list = loadOwedDeclares();
    expect(list).toHaveLength(MAX_OWED_DECLARES);
    expect(list[0].challengeId).toBe('c2');
    expect(console.warn).toHaveBeenCalled();
  });
});
