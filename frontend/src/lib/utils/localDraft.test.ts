// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACCOUNT_KEY, accountLocalStorageKeysIn } from './accountLocalKeys';
import { clearLocalDrafts } from './localDraftErase';
import {
  clearLocalDraft,
  isDraftRecord,
  keepOrClearLocalDraft,
  loadLocalDraft,
  saveLocalDraft,
} from './localDraft';

const asText = (raw: unknown) => (isDraftRecord(raw) && typeof raw.text === 'string' ? raw : null);

function signIn(id: string): void {
  localStorage.setItem('canari_saved_user', id);
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  signIn('user-a');
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('local draft', () => {
  it('survives a reload: what was saved is read back', () => {
    saveLocalDraft('form-answers', 'f1', { text: 'hello' });
    // A reload keeps localStorage and nothing else: the read needs nothing from the page.
    expect(loadLocalDraft('form-answers', 'f1', asText)).toEqual({ text: 'hello' });
    expect(loadLocalDraft('form-answers', 'f2', asText)).toBeNull();
    expect(loadLocalDraft('post-edit', 'f1', asText)).toBeNull();
  });

  it('belongs to the account: another one reads nothing', () => {
    saveLocalDraft('post-edit', 'p1', { text: 'mine' });
    signIn('user-b');
    expect(loadLocalDraft('post-edit', 'p1', asText)).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY.localDraft('user-a', 'post-edit:p1'))).not.toBeNull();
  });

  it('is cleared on success, and an empty value leaves no draft', () => {
    saveLocalDraft('profile-bio', '', { text: 'x' });
    clearLocalDraft('profile-bio', '');
    expect(loadLocalDraft('profile-bio', '', asText)).toBeNull();
    keepOrClearLocalDraft('profile-bio', '', { text: 'y' }, true);
    expect(loadLocalDraft('profile-bio', '', asText)).toEqual({ text: 'y' });
    keepOrClearLocalDraft('profile-bio', '', { text: '' }, false);
    expect(loadLocalDraft('profile-bio', '', asText)).toBeNull();
  });

  it('drops an unreadable or foreign value and says so', () => {
    const key = ACCOUNT_KEY.localDraft('user-a', 'post-edit:p1');
    localStorage.setItem(key, '{nope');
    expect(loadLocalDraft('post-edit', 'p1', asText)).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    localStorage.setItem(key, JSON.stringify({ other: 1 }));
    expect(loadLocalDraft('post-edit', 'p1', asText)).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    expect(console.warn).toHaveBeenCalled();
  });

  it('touches nothing with nobody signed in', () => {
    localStorage.clear();
    saveLocalDraft('post-edit', 'p1', { text: 'x' });
    expect(localStorage.length).toBe(0);
  });

  it('is swept by the account deletion and by every sign-out', () => {
    saveLocalDraft('post-edit', 'p1', { text: 'a' });
    saveLocalDraft('form-answers', 'f1', { text: 'b' });
    expect(accountLocalStorageKeysIn(localStorage, 'user-a')).toHaveLength(2);
    signIn('user-b');
    saveLocalDraft('post-edit', 'p1', { text: 'c' });
    localStorage.setItem('unrelated', '1');
    expect(clearLocalDrafts()).toBe(3);
    expect(localStorage.length).toBe(2); // the saved user and the unrelated key
  });
});
