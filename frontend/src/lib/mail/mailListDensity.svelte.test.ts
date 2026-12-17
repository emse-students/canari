// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAIL_PREVIEW_LINES,
  forgetMailPreviewLines,
  mailPreviewLines,
  parseMailPreviewLines,
  setMailPreviewLines,
} from './mailListDensity.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

function device(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  } as unknown as Storage;
}

describe('the per-device preview length', () => {
  it('reads one line (the row as it was) when nothing is stored', () => {
    expect(mailPreviewLines('fresh', device())).toBe(DEFAULT_MAIL_PREVIEW_LINES);
    expect(DEFAULT_MAIL_PREVIEW_LINES).toBe(1);
  });

  it('keeps a choice and writes it to the account key', () => {
    const store = device();
    setMailPreviewLines('u-set', 3, store);
    expect(mailPreviewLines('u-set', store)).toBe(3);
    expect(store.getItem(ACCOUNT_KEY.mailPreviewLines('u-set'))).toBe('3');
  });

  it('a stored read comes back on a new document, a junk value is the default', () => {
    const stored = device({ [ACCOUNT_KEY.mailPreviewLines('u-st')]: '2' });
    expect(mailPreviewLines('u-st', stored)).toBe(2);
    const junk = device({ [ACCOUNT_KEY.mailPreviewLines('u-junk')]: '9' });
    expect(mailPreviewLines('u-junk', junk)).toBe(1);
  });

  it('parses only the offered choices', () => {
    expect(parseMailPreviewLines('2')).toBe(2);
    expect(parseMailPreviewLines(3)).toBe(3);
    expect(parseMailPreviewLines('0')).toBeNull();
    expect(parseMailPreviewLines('x')).toBeNull();
    expect(parseMailPreviewLines(null)).toBeNull();
  });

  it('forgets an erased account, and follows a storage event of another tab', () => {
    const store = device();
    setMailPreviewLines('u-gone', 2, store);
    store.removeItem(ACCOUNT_KEY.mailPreviewLines('u-gone'));
    forgetMailPreviewLines('u-gone');
    expect(mailPreviewLines('u-gone', store)).toBe(1);

    const key = ACCOUNT_KEY.mailPreviewLines('u-tab');
    setMailPreviewLines('u-tab', 2);
    localStorage.setItem(key, '3');
    window.dispatchEvent(new StorageEvent('storage', { key }));
    expect(mailPreviewLines('u-tab')).toBe(3);
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    localStorage.removeItem(key);
    expect(mailPreviewLines('u-tab')).toBe(1);
  });
});
