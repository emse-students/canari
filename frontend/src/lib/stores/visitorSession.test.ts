// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VISITOR_CHOICE_KEY,
  adoptVisitorAnswer,
  bindMustPrecedePublishing,
  forgetVisitorAccount,
  hasDurableLocalState,
  isVisitorAccount,
  noteDeviceBound,
  rememberVisitorChoice,
  takeVisitorChoice,
  visitorAccountKey,
  visitorTakeoverKey,
} from './visitorSession';

/**
 * A PASSING-COMPUTER SIGN-IN (owner decision of 2026-12-03, docs/wiki/visitor-sign-in.md): the box is
 * a request carried across the MiConnect redirect and read ONCE; what the session IS comes from the
 * server's answer, and only that answer marks the account on this browser.
 */
afterEach(() => {
  // The answer is held in memory for the run: forgotten as the wipe forgets it.
  for (const account of ['alice', 'bob']) forgetVisitorAccount(account);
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
    expect(localStorage.getItem(visitorAccountKey('alice'))).toBe('1');
    adoptVisitorAnswer('alice', false);
    expect(isVisitorAccount('alice')).toBe(false);
  });

  it('two passing accounts keep a mark EACH - the second never overwrites the first (review of #4427)', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    adoptVisitorAnswer('alice', true);
    adoptVisitorAnswer('bob', true);
    expect(isVisitorAccount('alice')).toBe(true);
    expect(isVisitorAccount('bob')).toBe(true);
    forgetVisitorAccount('bob');
    expect(isVisitorAccount('alice')).toBe(true);
  });

  it('the in-memory answer decides even when the storage cannot be written', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    try {
      adoptVisitorAnswer('alice', true);
      expect(warn).toHaveBeenCalled();
      expect(isVisitorAccount('alice')).toBe(true);
      expect(bindMustPrecedePublishing('alice')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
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

describe('an ordinary sign-in that takes a passing device over (review of #4427)', () => {
  it('awaits the binding until it is written, across a reload', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    adoptVisitorAnswer('alice', true);
    adoptVisitorAnswer('alice', false);
    expect(isVisitorAccount('alice')).toBe(false);
    expect(localStorage.getItem(visitorTakeoverKey('alice'))).toBe('1');
    expect(bindMustPrecedePublishing('alice')).toBe(true);
    noteDeviceBound('alice');
    expect(bindMustPrecedePublishing('alice')).toBe(false);
  });

  it('an ordinary sign-in with no passing mark awaits nothing', () => {
    adoptVisitorAnswer('bob', false);
    expect(bindMustPrecedePublishing('bob')).toBe(false);
  });
});

describe('a browser that keeps the account durably (review of #4427)', () => {
  it("is the account's recorded device identity with no passing mark", () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(hasDurableLocalState('alice')).toBe(false);
    localStorage.setItem('mls_device_id_alice', 'web-a');
    expect(hasDurableLocalState('alice')).toBe(true);
    expect(hasDurableLocalState('bob')).toBe(false);
    adoptVisitorAnswer('alice', true);
    expect(hasDurableLocalState('alice')).toBe(false);
  });
});
