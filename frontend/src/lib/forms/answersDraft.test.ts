// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ userId: 'user-a' as string | null }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => session.userId }));

import { clearLocalDrafts } from '$lib/utils/localDraftErase';
import type { FormItem } from './api';
import { clearAnswersDraft, keepAnswersDraft, loadAnswersDraft } from './answersDraft';
import { commentKey, otherKey } from './answerText';

const ITEMS = [
  { id: 'q1', type: 'single_choice', options: [{ id: 'red' }, { id: 'blue' }] },
  { id: 'q2', type: 'multiple_choice', options: [{ id: 'a' }, { id: 'b' }] },
  { id: 'q3', type: 'text', options: [] },
] as unknown as FormItem[];
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));
const EMPTY = { q1: '', q2: [] as string[], q3: '' };

beforeEach(() => {
  session.userId = 'user-a';
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the answers draft of a form', () => {
  it('is kept sealed and a reload restores it, over the form as it is now', async () => {
    await keepAnswersDraft('f1', EMPTY, { ...EMPTY, q1: 'blue', q2: ['a'], q3: 'my address' }, KEY);
    let stored = '';
    for (let i = 0; i < localStorage.length; i++) {
      stored += localStorage.getItem(localStorage.key(i)!);
    }
    expect(stored).not.toContain('my address');
    const now = { q1: '', q2: [] as string[], q3: '', q4: '' };
    expect(await loadAnswersDraft('f1', ITEMS, now, KEY)).toEqual({
      q1: 'blue',
      q2: ['a'],
      q3: 'my address',
      q4: '',
    });
  });

  it('restores a cleared answer as unanswered, and keeps nothing once all is cleared', async () => {
    // Ticked and kept, then cleared with "Effacer ma reponse" while another answer stays typed.
    await keepAnswersDraft('f1', EMPTY, { ...EMPTY, q1: 'blue', q3: 'x' }, KEY);
    await keepAnswersDraft('f1', EMPTY, { ...EMPTY, q1: '', q3: 'x' }, KEY);
    expect(await loadAnswersDraft('f1', ITEMS, EMPTY, KEY)).toEqual({ ...EMPTY, q1: '', q3: 'x' });
    // Everything cleared: the draft is forgotten, not restored as the old tick.
    await keepAnswersDraft('f1', EMPTY, { ...EMPTY, q1: 'blue' }, KEY);
    await keepAnswersDraft('f1', EMPTY, EMPTY, KEY);
    expect(await loadAnswersDraft('f1', ITEMS, EMPTY, KEY)).toBeNull();
  });

  it('adopts only a stored value of the same shape, for a question that still exists', async () => {
    await keepAnswersDraft(
      'f1',
      EMPTY,
      {
        q1: ['wrong shape'],
        q2: ['a'],
        gone: 'x',
        [commentKey('q2')]: 'c',
      } as never,
      KEY
    );
    expect(await loadAnswersDraft('f1', ITEMS, EMPTY, KEY)).toEqual({
      ...EMPTY,
      q2: ['a'],
      [commentKey('q2')]: 'c',
    });
  });

  it('drops a choice the form no longer offers', async () => {
    await keepAnswersDraft(
      'f1',
      EMPTY,
      {
        ...EMPTY,
        q1: 'green',
        q2: ['a', 'removed'],
        [otherKey('q1')]: 'x',
      },
      KEY
    );
    const back = await loadAnswersDraft('f1', ITEMS, EMPTY, KEY);
    expect(back?.q1).toBe('');
    expect(back?.q2).toEqual(['a']);
  });

  it('keeps nothing for untouched answers, and forgets the draft once sent', async () => {
    await keepAnswersDraft('f1', EMPTY, EMPTY, KEY);
    expect(await loadAnswersDraft('f1', ITEMS, EMPTY, KEY)).toBeNull();
    await keepAnswersDraft('f1', EMPTY, { ...EMPTY, q3: 'typed' }, KEY);
    expect(await loadAnswersDraft('f1', ITEMS, EMPTY, KEY)).not.toBeNull();
    clearAnswersDraft('f1');
    expect(await loadAnswersDraft('f1', ITEMS, EMPTY, KEY)).toBeNull();
  });

  it('is per form and per account', async () => {
    await keepAnswersDraft('f1', EMPTY, { ...EMPTY, q3: 'mine' }, KEY);
    expect(await loadAnswersDraft('f2', ITEMS, EMPTY, KEY)).toBeNull();
    session.userId = 'user-b';
    expect(await loadAnswersDraft('f1', ITEMS, EMPTY, KEY)).toBeNull();
  });

  it('is gone after a sign-out, even one that came while it was sealing', async () => {
    const pending = keepAnswersDraft('f1', EMPTY, { ...EMPTY, q3: 'late' }, KEY);
    clearLocalDrafts();
    await pending;
    expect(localStorage.length).toBe(0);
  });
});
