// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accountLocalStorageKeysIn } from '../utils/accountLocalKeys';
import { DEFAULT_DIRECTORY_VIEW, readDirectoryView, rememberDirectoryView } from './viewPreference';

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

describe('the remembered directory view', () => {
  it('answers the list until a view is chosen', () => {
    expect(DEFAULT_DIRECTORY_VIEW).toBe('list');
    expect(readDirectoryView('u1')).toBe('list');
  });

  it('remembers the grid for this account only, and the list again after', () => {
    rememberDirectoryView('u1', 'grid');
    expect(readDirectoryView('u1')).toBe('grid');
    expect(readDirectoryView('u2')).toBe('list');
    rememberDirectoryView('u1', 'list');
    expect(readDirectoryView('u1')).toBe('list');
  });

  it('ignores a stored value it does not know', () => {
    rememberDirectoryView('u1', 'grid');
    const key = Object.keys(localStorage).find((k) => k.includes('directory_view'))!;
    localStorage.setItem(key, 'carousel');
    expect(readDirectoryView('u1')).toBe('list');
  });

  it('reads and writes nothing without an account', () => {
    rememberDirectoryView(null, 'grid');
    expect(localStorage.length).toBe(0);
    expect(readDirectoryView(null)).toBe('list');
  });

  it('survives a storage that throws, answering the default', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(readDirectoryView('u1')).toBe('list');
    expect(() => rememberDirectoryView('u1', 'grid')).not.toThrow();
  });
});

describe('signing out', () => {
  it('erases the remembered view of that account and no other', () => {
    rememberDirectoryView('u1', 'grid');
    rememberDirectoryView('u2', 'grid');
    for (const key of accountLocalStorageKeysIn(localStorage, 'u1')) localStorage.removeItem(key);
    expect(readDirectoryView('u1')).toBe('list');
    expect(readDirectoryView('u2')).toBe('grid');
  });
});
