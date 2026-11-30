// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearAnswersDraft, keepAnswersDraft, loadAnswersDraft } from './answersDraft';
import { commentKey, otherKey } from './answerText';

const EMPTY = { q1: '', q2: [] as string[], q3: {} as Record<string, string> };

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  localStorage.setItem('canari_saved_user', 'user-a');
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the answers draft of a form', () => {
  it('a reload restores what was typed, over the form as it is now', () => {
    keepAnswersDraft('f1', EMPTY, { ...EMPTY, q1: 'blue', q2: ['a'], [otherKey('q1')]: 'x' });
    // The page is gone: only the device remains. The form has since lost q3 and gained q4.
    const now = { q1: '', q2: [] as string[], q4: '' };
    expect(loadAnswersDraft('f1', now)).toEqual({
      q1: 'blue',
      q2: ['a'],
      q4: '',
      [otherKey('q1')]: 'x',
    });
  });

  it('adopts only a stored value of the same shape, for a question that still exists', () => {
    keepAnswersDraft('f1', EMPTY, {
      q1: ['wrong shape'],
      q2: ['ok'],
      gone: 'x',
      [commentKey('q2')]: 'c',
    });
    expect(loadAnswersDraft('f1', EMPTY)).toEqual({
      ...EMPTY,
      q2: ['ok'],
      [commentKey('q2')]: 'c',
    });
  });

  it('keeps nothing for untouched answers, and forgets the draft once sent', () => {
    keepAnswersDraft('f1', EMPTY, EMPTY);
    expect(loadAnswersDraft('f1', EMPTY)).toBeNull();
    keepAnswersDraft('f1', EMPTY, { ...EMPTY, q1: 'typed' });
    expect(loadAnswersDraft('f1', EMPTY)).not.toBeNull();
    clearAnswersDraft('f1');
    expect(loadAnswersDraft('f1', EMPTY)).toBeNull();
  });

  it('is per form and per account', () => {
    keepAnswersDraft('f1', EMPTY, { ...EMPTY, q1: 'mine' });
    expect(loadAnswersDraft('f2', EMPTY)).toBeNull();
    localStorage.setItem('canari_saved_user', 'user-b');
    expect(loadAnswersDraft('f1', EMPTY)).toBeNull();
  });
});
