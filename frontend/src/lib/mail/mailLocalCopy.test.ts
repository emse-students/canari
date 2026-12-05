// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accountLocalStorageKeysIn } from '$lib/utils/accountLocalKeys';
import { clearLocalDrafts } from '$lib/utils/localDraftErase';
import { eraseMailLocalData } from './mailLocalData';
import {
  MAIL_COPY_LIST_SIZE,
  MAIL_COPY_THREAD_MAX_CHARS,
  MAIL_COPY_BUDGET_CHARS,
  mailCopyFor,
  mailLocalCopyKeys,
  resealMailLocalCopy,
} from './mailLocalCopy';
import type { ConversationSummary, MailConversation, MailMessage } from './mailTypes';

vi.mock('./mailWatchCursor', () => ({
  eraseNativeMailPassword: async () => {},
  forgetNativeMailWatch: async () => {},
}));

/** The mailbox kept on the device (decision 14): sealed, bound to its mailbox, bounded, erased, re-sealed. */

const KEY_A = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const KEY_B = btoa(String.fromCharCode(...new Uint8Array(32).fill(6)));
const USER = 'user-a';
const BOX = 'ada@etu.emse.fr';

const flags = {
  unread: true,
  flagged: false,
  attachment: false,
  replied: false,
  forwarded: false,
  draft: false,
};

function row(id: string): ConversationSummary {
  return {
    id,
    subject: `Partiel ${id}`,
    fragment: 'Salle 102',
    date: 0,
    messageCount: 1,
    unreadCount: 1,
    senders: [{ address: 'prof@emse.fr', name: 'Prof' }],
    flags,
  };
}

function thread(id: string, text = 'Le partiel est en salle 102.'): MailConversation {
  const msg: MailMessage = {
    id: `m-${id}`,
    conversationId: id,
    folderId: '2',
    subject: 'Partiel',
    fragment: '',
    date: 0,
    from: { address: 'prof@emse.fr', name: 'Prof' },
    to: [],
    flags,
    cc: [],
    replyTo: [],
    messageIdHeader: null,
    html: null,
    text,
    attachments: [],
  };
  return { id, subject: 'Partiel', messages: [msg] };
}

const copy = (key: string | null = KEY_A, mailbox = BOX) => mailCopyFor(USER, () => key, mailbox);

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('the copy of the mailbox on the device', () => {
  it('is SEALED: nothing of a mail is readable in storage, and only its key opens it', async () => {
    await copy().saveList('2', [row('c1')]);
    await copy().saveThread(thread('c1'));
    for (const key of mailLocalCopyKeys(USER)) {
      const raw = localStorage.getItem(key)!;
      expect(raw).not.toContain('Partiel');
      expect(raw).not.toContain('salle');
      expect(raw).not.toContain('prof@');
    }
    expect(await copy().loadList('2')).toEqual([row('c1')]);
    expect(await copy().loadThread('c1')).toEqual(thread('c1'));
    expect(await copy(KEY_B).loadList('2')).toBeNull();
    // The device locked: nothing read, nothing written.
    expect(await copy(null).loadThread('c1')).toBeNull();
  });

  it('opens only for the mailbox it was kept for', async () => {
    await copy().saveAccount({ address: BOX, displayName: 'Ada', aliases: [] });
    expect(await copy(KEY_A, 'shared@etu.emse.fr').loadAccount()).toBeNull();
  });

  it('keeps the latest conversations of a folder, at most the page size', async () => {
    const many = Array.from({ length: MAIL_COPY_LIST_SIZE + 10 }, (_, i) => row(`c${i}`));
    await copy().saveList('2', many);
    expect(await copy().loadList('2')).toHaveLength(MAIL_COPY_LIST_SIZE);
  });

  it('keeps the threads opened within the budget, the oldest-opened leaving first', async () => {
    // Five such threads fit the budget sealed, six do not.
    const big = 'x'.repeat(100_000);
    expect(5 * 100_000 * 1.4).toBeLessThan(MAIL_COPY_BUDGET_CHARS);
    expect(6 * 100_000 * 1.4).toBeGreaterThan(MAIL_COPY_BUDGET_CHARS);
    for (const id of ['t1', 't2', 't3', 't4', 't5']) await copy().saveThread(thread(id, big));
    // Re-opened: t1 is now the newest-opened, t2 the oldest.
    await copy().saveThread(thread('t1', big));
    await copy().saveThread(thread('t6', big));
    expect(await copy().loadThread('t2')).toBeNull();
    for (const id of ['t1', 't3', 't4', 't5', 't6']) {
      expect(await copy().loadThread(id)).not.toBeNull();
    }
    expect(mailLocalCopyKeys(USER).filter((k) => k.includes(':thread:'))).toHaveLength(5);
  });

  it('ONE budget for the whole copy: threads leave first, then lists; the account and the tree stay', async () => {
    const used = () =>
      mailLocalCopyKeys(USER).reduce((sum, k) => sum + localStorage.getItem(k)!.length, 0);
    await copy().saveAccount({ address: BOX, displayName: 'Ada', aliases: [] });
    await copy().saveFolders([]);
    await copy().saveThread(thread('t1', 'x'.repeat(100_000)));
    // Lists of long rows: each first page ~150 000 characters sealed.
    const fat = (i: number) =>
      Array.from({ length: MAIL_COPY_LIST_SIZE }, (_, j) => ({
        ...row(`f${i}-${j}`),
        fragment: 'y'.repeat(2_000),
      }));
    for (let i = 0; i < 6; i++) await copy().saveList(`folder-${i}`, fat(i));
    expect(used()).toBeLessThanOrEqual(MAIL_COPY_BUDGET_CHARS);
    // The thread went first, then the oldest lists; the newest list, the account and the tree stay.
    expect(await copy().loadThread('t1')).toBeNull();
    expect(await copy().loadList('folder-5')).toHaveLength(MAIL_COPY_LIST_SIZE);
    expect(await copy().loadAccount()).not.toBeNull();
    expect(await copy().loadFolders()).toEqual([]);
  });

  it('a thread acted on offline is kept as acted on (read once, never owed twice)', async () => {
    await copy().saveThread(thread('t1'));
    await copy().updateThreads(['t1'], (c) => ({
      ...c,
      messages: c.messages.map((msg) => ({ ...msg, flags: { ...msg.flags, unread: false } })),
    }));
    expect((await copy().loadThread('t1'))!.messages[0].flags.unread).toBe(false);
  });

  it('does not keep one thread over the cap', async () => {
    await copy().saveThread(thread('huge', 'x'.repeat(MAIL_COPY_THREAD_MAX_CHARS + 1)));
    expect(mailLocalCopyKeys(USER)).toEqual([]);
  });

  it('drops a thread deleted for good', async () => {
    await copy().saveThread(thread('t1'));
    copy().dropThreads(['t1']);
    expect(await copy().loadThread('t1')).toBeNull();
  });

  it('is erased with a closed mailbox (D8), at every Canari sign-out, and by the account deletion', async () => {
    await copy().saveFolders([]);
    await copy().saveThread(thread('t1'));
    expect(accountLocalStorageKeysIn(localStorage, USER).sort()).toEqual(
      mailLocalCopyKeys(USER).sort()
    );
    expect(eraseMailLocalData(USER)).toEqual(expect.arrayContaining(mailLocalCopyKeys(USER)));
    expect(mailLocalCopyKeys(USER)).toEqual([]);

    await copy().saveThread(thread('t1'));
    clearLocalDrafts();
    expect(mailLocalCopyKeys(USER)).toEqual([]);
  });

  it('a write in flight when the sign-out sweeps never lands after it', async () => {
    const pending = copy().saveThread(thread('t1'));
    clearLocalDrafts();
    await pending;
    expect(mailLocalCopyKeys(USER)).toEqual([]);
  });

  it('is re-sealed by a device key change', async () => {
    await copy().saveList('2', [row('c1')]);
    await resealMailLocalCopy(USER, KEY_A, KEY_B, () => {});
    expect(await copy(KEY_B).loadList('2')).toEqual([row('c1')]);
  });
});
