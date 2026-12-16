// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accountLocalStorageKeysIn } from '$lib/utils/accountLocalKeys';
import { clearLocalDrafts } from '$lib/utils/localDraftErase';
import { eraseMailLocalData } from './mailLocalData';
import {
  adoptKeptCopy,
  eraseMailLocalDrafts,
  keptCopyIsCurrent,
  mailDraftSlot,
  moveKeptCopy,
  mailDraftStoreFor,
  mailLocalDraftKeys,
  resealMailLocalDrafts,
  type MailLocalDraft,
} from './mailLocalDraft';

vi.mock('./mailWatchCursor', () => ({
  eraseNativeMailPassword: async () => {},
  forgetNativeMailWatch: async () => {},
}));

/** The mail being written is kept sealed and bound to its mailbox, restored after a reload, re-sealed and erased. */

const KEY_A = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)));
const KEY_B = btoa(String.fromCharCode(...new Uint8Array(32).fill(2)));
const USER = 'user-a';
const BOX = 'ada@etu.emse.fr';
const OTHER_BOX = 'shared@etu.emse.fr';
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

const storeFor = (key: string | null, mailbox = BOX, user = USER) =>
  mailDraftStoreFor(user, () => key, mailbox);

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('the mail kept on the device', () => {
  it('says the keeping ONCE per composition, never once per keystroke', async () => {
    const debug = vi.spyOn(console, 'debug');
    const kept = () =>
      debug.mock.calls.filter((c) => String(c.join(' ')).includes('kept on this device')).length;
    for (let i = 0; i < 5; i++) await storeFor(KEY_A).save('new:new', { ...DRAFT, text: 'k' + i });
    expect(kept()).toBe(1);
    // A cleared composition ends it: the next one is a new decision, said again.
    storeFor(KEY_A).clear('new:new');
    await storeFor(KEY_A).save('new:new', DRAFT);
    expect(kept()).toBe(2);
  });

  it('is stored sealed, restored after a reload, and opens under its key only', async () => {
    await storeFor(KEY_A).save('new:new', DRAFT);
    const [key] = mailLocalDraftKeys(USER);
    const raw = localStorage.getItem(key)!;
    expect(raw).not.toContain('Gala');
    expect(raw).not.toContain('bde@');
    // A reload keeps localStorage only: the read needs nothing else.
    expect(await storeFor(KEY_A).load('new:new')).toEqual(DRAFT);
    expect(await storeFor(KEY_B).load('new:new')).toBeNull();
    // An entry no key opens is removed, not retried forever.
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('keeps nothing while the session is locked', async () => {
    await storeFor(null).save('new:new', DRAFT);
    expect(mailLocalDraftKeys(USER)).toEqual([]);
    expect(await storeFor(null).load('new:new')).toBeNull();
  });

  it('is cleared when the server holds the mail, and is per slot', async () => {
    const s = storeFor(KEY_A);
    await s.save('new:new', DRAFT);
    await s.save('reply:m1', { ...DRAFT, subject: 'Re' });
    s.clear('new:new');
    expect(await s.load('new:new')).toBeNull();
    expect((await s.load('reply:m1'))?.subject).toBe('Re');
    const origin = { kind: 'reply', messageId: 'm1', messageIdHeader: null } as const;
    expect(mailDraftSlot('reply', { origin })).toBe('reply:m1');
    // A reply and a reply-all to one mail are two composers.
    expect(mailDraftSlot('reply_all', { origin })).not.toBe(mailDraftSlot('reply', { origin }));
    expect(mailDraftSlot('new', { origin: null })).toBe('new:new');
  });

  it('is never offered in another mailbox, even when its entry is copied there', async () => {
    await storeFor(KEY_A).save('new:new', DRAFT);
    expect(await storeFor(KEY_A, OTHER_BOX).load('new:new')).toBeNull();
    // The entry copied under the other mailbox's key: the sealed plaintext still names its own.
    const [key] = mailLocalDraftKeys(USER);
    const raw = localStorage.getItem(key)!;
    localStorage.setItem(key.replace(BOX, OTHER_BOX), raw);
    expect(await storeFor(KEY_A, OTHER_BOX).load('new:new')).toBeNull();
    expect(mailLocalDraftKeys(USER)).toEqual([key]);
  });

  it('follows a device key change', async () => {
    await storeFor(KEY_A).save('new:new', DRAFT);
    await resealMailLocalDrafts(USER, KEY_A, KEY_B, () => {});
    expect(await storeFor(KEY_B).load('new:new')).toEqual(DRAFT);
    // Idempotent: a change resumed after a kill leaves an entry already under the new key.
    await resealMailLocalDrafts(USER, KEY_A, KEY_B, () => {});
    expect(await storeFor(KEY_B).load('new:new')).toEqual(DRAFT);
  });

  it('is erased with the mailbox, at sign-out and by the account deletion', async () => {
    await storeFor(KEY_A).save('new:new', DRAFT);
    await storeFor(KEY_A, BOX, 'user-b').save('new:new', DRAFT);
    expect(accountLocalStorageKeysIn(localStorage, USER)).toEqual(mailLocalDraftKeys(USER));
    expect(eraseMailLocalData(USER)).toHaveLength(1);
    expect(mailLocalDraftKeys(USER)).toEqual([]);
    expect(mailLocalDraftKeys('user-b')).toHaveLength(1);
    await storeFor(KEY_A).save('new:new', DRAFT);
    expect(clearLocalDrafts()).toBe(2);
    expect(localStorage.length).toBe(0);
  });

  it('never lands after a mailbox sign-out that came while it was sealing', async () => {
    const pending = storeFor(KEY_A).save('new:new', DRAFT);
    eraseMailLocalDrafts(USER);
    await pending;
    expect(mailLocalDraftKeys(USER)).toEqual([]);
  });

  it('never lands after a Canari sign-out that came while it was sealing', async () => {
    const pending = storeFor(KEY_A).save('new:new', DRAFT);
    clearLocalDrafts();
    await pending;
    expect(localStorage.length).toBe(0);
  });

  it('never lands after the draft was cleared while it was sealing', async () => {
    const s = storeFor(KEY_A);
    const pending = s.save('new:new', DRAFT);
    s.clear('new:new');
    await pending;
    expect(mailLocalDraftKeys(USER)).toEqual([]);
  });

  it('a clear or a sign-out during a device key change leaves nothing written back', async () => {
    const s = storeFor(KEY_A);
    await s.save('new:new', DRAFT);
    const resealing = resealMailLocalDrafts(USER, KEY_A, KEY_B, () => {});
    s.clear('new:new');
    await resealing;
    expect(mailLocalDraftKeys(USER)).toEqual([]);
    await s.save('new:new', DRAFT);
    const again = resealMailLocalDrafts(USER, KEY_A, KEY_B, () => {});
    clearLocalDrafts();
    await again;
    expect(localStorage.length).toBe(0);
  });
});

describe('one composition, one draft', () => {
  const RESUMED = { origin: null, draftId: 'd-9' };

  it('a resumed draft has a slot of its own, named by the draft', () => {
    expect(mailDraftSlot('draft', RESUMED)).toBe('draft:d-9');
  });

  it('moves the kept copy of the SAME draft to the resumed slot and forgets the old one', async () => {
    const s = storeFor(KEY_A);
    await s.save('new:new', { ...DRAFT, draftId: 'd-9', text: 'newer than the server' });
    expect(await adoptKeptCopy(s, RESUMED)).toBe(true);
    expect((await s.load('draft:d-9'))?.text).toBe('newer than the server');
    expect(await s.load('new:new')).toBeNull();
  });

  it('never touches the kept copy of another composition', async () => {
    const s = storeFor(KEY_A);
    await s.save('new:new', { ...DRAFT, draftId: null });
    await s.save('reply:12', { ...DRAFT, draftId: 'other' });
    expect(await adoptKeptCopy(s, RESUMED)).toBe(false);
    expect(await s.load('new:new')).not.toBeNull();
    expect(await s.load('draft:d-9')).toBeNull();
  });

  it('leaves the old copy where it is when the new slot cannot be written', async () => {
    const s = storeFor(KEY_A);
    await s.save('new:new', { ...DRAFT, draftId: 'd-9' });
    const refusing = { ...s, save: async () => false };
    expect(await adoptKeptCopy(refusing, RESUMED)).toBe(false);
    expect(await s.load('new:new')).not.toBeNull();
  });
});

describe('a kept copy against a server draft edited elsewhere', () => {
  it('is current only for the same draft id, and the same base date when it has one', () => {
    const opened = { draftId: 'd-9', date: 500 };
    expect(keptCopyIsCurrent({ draftId: 'd-9', basedDate: 500 }, opened)).toBe(true);
    // The composer saved it itself since: nothing to compare, the id decides.
    expect(keptCopyIsCurrent({ draftId: 'd-9', basedDate: null }, opened)).toBe(true);
    expect(keptCopyIsCurrent({ draftId: 'd-9' }, opened)).toBe(true);
    // Saved elsewhere: another id. Edited in place: another date.
    expect(keptCopyIsCurrent({ draftId: 'd-8', basedDate: 500 }, opened)).toBe(false);
    expect(keptCopyIsCurrent({ draftId: 'd-9', basedDate: 400 }, opened)).toBe(false);
  });
});

describe('a save re-ids the draft: its kept copy follows', () => {
  it('moves the copy to the slot of the new id, with the new id and no base date', async () => {
    const s = storeFor(KEY_A);
    await s.save('draft:d-9', { ...DRAFT, draftId: 'd-9', basedDate: 500 });
    expect(
      await moveKeptCopy(s, 'draft:d-9', 'draft:d-10', { draftId: 'd-10', basedDate: null })
    ).toBe(true);
    expect(await s.load('draft:d-9')).toBeNull();
    expect(await s.load('draft:d-10')).toMatchObject({
      draftId: 'd-10',
      basedDate: null,
      text: DRAFT.text,
    });
  });

  it('does nothing for the same slot or an empty one, and keeps the old copy when the write fails', async () => {
    const s = storeFor(KEY_A);
    expect(await moveKeptCopy(s, 'draft:d-9', 'draft:d-9')).toBe(false);
    expect(await moveKeptCopy(s, 'draft:d-9', 'draft:d-10')).toBe(false);
    await s.save('draft:d-9', { ...DRAFT, draftId: 'd-9' });
    const refusing = { ...s, save: async () => false };
    expect(await moveKeptCopy(refusing, 'draft:d-9', 'draft:d-10')).toBe(false);
    expect(await s.load('draft:d-9')).not.toBeNull();
  });
});
