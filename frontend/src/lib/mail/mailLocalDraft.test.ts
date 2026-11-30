// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_KEY, accountLocalStorageKeysIn } from '$lib/utils/accountLocalKeys';
import { clearLocalDrafts } from '$lib/utils/localDraftErase';
import { eraseMailLocalData } from './mailLocalData';
import {
  clearMailLocalDraft,
  loadMailLocalDraft,
  mailDraftSlot,
  resealMailLocalDrafts,
  saveMailLocalDraft,
  type MailLocalDraft,
} from './mailLocalDraft';

vi.mock('./mailWatchCursor', () => ({
  eraseNativeMailPassword: async () => {},
  forgetNativeMailWatch: async () => {},
}));

/** The mail being written is kept sealed, restored after a reload, re-sealed and erased with the account. */

const KEY_A = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)));
const KEY_B = btoa(String.fromCharCode(...new Uint8Array(32).fill(2)));
const USER = 'user-a';
const DRAFT: MailLocalDraft = {
  to: [{ address: 'bde@etu.emse.fr', name: 'BDE' }],
  cc: [],
  bcc: [],
  subject: 'Gala secret',
  text: 'Rendez-vous samedi, a 20h.',
  origin: null,
  draftId: null,
  suid: 'suid-1',
};

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('the mail kept on the device', () => {
  it('is stored sealed, restored after a reload, and opens under its key only', async () => {
    await saveMailLocalDraft(USER, KEY_A, 'new', DRAFT);
    const raw = localStorage.getItem(ACCOUNT_KEY.mailLocalDraft(USER, 'new'))!;
    expect(raw).not.toContain('Gala');
    expect(raw).not.toContain('bde@');
    // A reload keeps localStorage only: the read needs nothing else.
    expect(await loadMailLocalDraft(USER, KEY_A, 'new')).toEqual(DRAFT);
    expect(await loadMailLocalDraft(USER, KEY_B, 'new')).toBeNull();
    // An entry no key opens is removed, not retried forever.
    expect(localStorage.getItem(ACCOUNT_KEY.mailLocalDraft(USER, 'new'))).toBeNull();
  });

  it('is cleared when the server holds the mail, and is per slot', async () => {
    await saveMailLocalDraft(USER, KEY_A, 'new', DRAFT);
    await saveMailLocalDraft(USER, KEY_A, 'reply:m1', { ...DRAFT, subject: 'Re' });
    clearMailLocalDraft(USER, 'new');
    expect(await loadMailLocalDraft(USER, KEY_A, 'new')).toBeNull();
    expect((await loadMailLocalDraft(USER, KEY_A, 'reply:m1'))?.subject).toBe('Re');
    expect(
      mailDraftSlot({ origin: { kind: 'reply', messageId: 'm1', messageIdHeader: null } })
    ).toBe('reply:m1');
    expect(mailDraftSlot({ origin: null })).toBe('new');
  });

  it('follows a device key change', async () => {
    await saveMailLocalDraft(USER, KEY_A, 'new', DRAFT);
    await resealMailLocalDrafts(USER, KEY_A, KEY_B, () => {});
    expect(await loadMailLocalDraft(USER, KEY_B, 'new')).toEqual(DRAFT);
    // Idempotent: a change resumed after a kill leaves an entry already under the new key.
    await resealMailLocalDrafts(USER, KEY_A, KEY_B, () => {});
    expect(await loadMailLocalDraft(USER, KEY_B, 'new')).toEqual(DRAFT);
  });

  it('is erased with the mailbox, at sign-out and by the account deletion', async () => {
    await saveMailLocalDraft(USER, KEY_A, 'new', DRAFT);
    await saveMailLocalDraft('user-b', KEY_A, 'new', DRAFT);
    expect(accountLocalStorageKeysIn(localStorage, USER)).toEqual([
      ACCOUNT_KEY.mailLocalDraft(USER, 'new'),
    ]);
    expect(eraseMailLocalData(USER)).toEqual([ACCOUNT_KEY.mailLocalDraft(USER, 'new')]);
    expect(localStorage.getItem(ACCOUNT_KEY.mailLocalDraft('user-b', 'new'))).not.toBeNull();
    await saveMailLocalDraft(USER, KEY_A, 'new', DRAFT);
    expect(clearLocalDrafts()).toBe(2);
    expect(localStorage.length).toBe(0);
  });
});
