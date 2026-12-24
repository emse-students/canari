import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isQuoteParentDeleted,
  markQuoteParentDeleted,
  resetDeletedQuoteParents,
  resolveDeletedQuoteParents,
  setDeletedParentLookup,
} from './deletedQuoteParents.svelte';

/**
 * A QUOTE FOLLOWS ITS PARENT'S CURRENT STATE: held row, a deletion keyed by id, or the store.
 */
beforeEach(() => resetDeletedQuoteParents());

describe('isQuoteParentDeleted', () => {
  it('live: a held parent that turns deleted flips the quote', () => {
    expect(isQuoteParentDeleted('c', 'p', { isDeleted: false })).toBe(false);
    expect(isQuoteParentDeleted('c', 'p', { isDeleted: true })).toBe(true);
  });

  it('a held live parent wins over a stale mark', () => {
    markQuoteParentDeleted('c', 'p');
    expect(isQuoteParentDeleted('c', 'p', { isDeleted: false })).toBe(false);
  });

  it('parent never loaded: a deletion keyed by id reaches the quote', () => {
    expect(isQuoteParentDeleted('c', 'p', undefined)).toBe(false);
    markQuoteParentDeleted('c', 'p');
    expect(isQuoteParentDeleted('c', 'p', undefined)).toBe(true);
  });

  it('is scoped to the conversation and ignores a quote with no parent id', () => {
    markQuoteParentDeleted('c', 'p');
    expect(isQuoteParentDeleted('other', 'p', undefined)).toBe(false);
    expect(isQuoteParentDeleted('c', undefined, undefined)).toBe(false);
  });

  it('reply to a reply: deleting the middle reply marks only quotes of it', () => {
    // C quotes B, B quotes A. B is deleted: C's quote flips, B's own quote of A does not.
    markQuoteParentDeleted('c', 'B');
    expect(isQuoteParentDeleted('c', 'B', undefined)).toBe(true);
    expect(isQuoteParentDeleted('c', 'A', { isDeleted: false })).toBe(false);
  });
});

describe('resolveDeletedQuoteParents - reload and late learning', () => {
  it('marks the parents the store holds as tombstones, and asks once per parent', async () => {
    const lookup = vi.fn(async (_c: string, ids: string[]) => ids.filter((i) => i === 'gone'));
    setDeletedParentLookup(lookup);

    await resolveDeletedQuoteParents('c', ['gone', 'alive']);
    await resolveDeletedQuoteParents('c', ['gone', 'alive']);

    expect(isQuoteParentDeleted('c', 'gone', undefined)).toBe(true);
    expect(isQuoteParentDeleted('c', 'alive', undefined)).toBe(false);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('a failing store read is logged and asked again next time', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const lookup = vi
      .fn<(c: string, ids: string[]) => Promise<string[]>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(['p']);
    setDeletedParentLookup(lookup);

    await resolveDeletedQuoteParents('c', ['p']);
    expect(err).toHaveBeenCalled();
    expect(isQuoteParentDeleted('c', 'p', undefined)).toBe(false);

    await resolveDeletedQuoteParents('c', ['p']);
    expect(isQuoteParentDeleted('c', 'p', undefined)).toBe(true);
    err.mockRestore();
  });
});
