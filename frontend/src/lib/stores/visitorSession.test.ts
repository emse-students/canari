// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VISITOR_ACCOUNT_KEY,
  VISITOR_CHOICE_KEY,
  adoptVisitorAnswer,
  forgetVisitorAccount,
  isVisitorAccount,
  rememberVisitorChoice,
  takeVisitorChoice,
} from './visitorSession';

/**
 * A PASSING-COMPUTER SIGN-IN (owner decision of 2026-12-03, docs/wiki/visitor-sign-in.md): the box is
 * a request carried across the MiConnect redirect and read ONCE; what the session IS comes from the
 * server's answer, and only that answer marks the account on this browser.
 */
afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the choice made on the login page', () => {
  it('is read once: a second callback in the same tab starts from the box again', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    rememberVisitorChoice(true);
    expect(takeVisitorChoice()).toBe(true);
    expect(takeVisitorChoice()).toBe(false);
  });

  it('an unticked box removes an earlier choice, so an abandoned sign-in cannot leak it', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    rememberVisitorChoice(true);
    rememberVisitorChoice(false);
    expect(sessionStorage.getItem(VISITOR_CHOICE_KEY)).toBeNull();
    expect(takeVisitorChoice()).toBe(false);
  });

  it('a storage that throws reads as an ordinary sign-in, and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    });
    try {
      expect(takeVisitorChoice()).toBe(false);
      expect(warn).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the server's answer", () => {
  it('a visitor session marks exactly its account', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    adoptVisitorAnswer('alice', true);
    expect(isVisitorAccount('alice')).toBe(true);
    expect(isVisitorAccount('bob')).toBe(false);
    expect(isVisitorAccount(null)).toBe(false);
  });

  it("an ordinary sign-in of the same account clears its mark, another account's is kept", () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    adoptVisitorAnswer('alice', true);
    adoptVisitorAnswer('bob', false);
    expect(localStorage.getItem(VISITOR_ACCOUNT_KEY)).toBe('alice');
    adoptVisitorAnswer('alice', false);
    expect(isVisitorAccount('alice')).toBe(false);
  });

  it('the mark is forgotten only for the account it names', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    adoptVisitorAnswer('alice', true);
    forgetVisitorAccount('bob');
    expect(isVisitorAccount('alice')).toBe(true);
    forgetVisitorAccount('alice');
    expect(isVisitorAccount('alice')).toBe(false);
  });
});
