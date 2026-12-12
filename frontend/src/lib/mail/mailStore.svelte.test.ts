// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeZimbra, zimbraBody, zimbraFault } from '../../test/mailFakes';
import { MailApi } from './mailApi';
import { MailError } from './mailErrors';
import { toggleUndoSteps } from './mailToggleUndo';
import { MailSession } from './mailSession';
import {
  ARCHIVE_FOLDER_NAME,
  conversationAfter,
  eligibilityOf,
  isArchiveFolder,
  MailStore,
} from './mailStore.svelte';
import { mailCopyFor, mailLocalCopyKeys } from './mailLocalCopy';
import { mailDraftStoreFor } from './mailLocalDraft';
import { MailOutbox, mailOutboxKeys } from './mailOutbox.svelte';
import type { MailConversation } from './mailTypes';
import { ZimbraSoapClient } from './soapClient';

/**
 * The store the screens read: the folder list and the inbox badge, a paged list where an older
 * answer never lands on a newer list, the selection and bulk actions applied in place, and an empty
 * store once the account is closed (D8) or signed out.
 */

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const ADDRESS = 'ada@etu.emse.fr';

function conv(id: string, flags: string) {
  return { id, su: `s${id}`, d: 1, n: 2, u: flags.includes('u') ? 1 : 0, f: flags, e: [] };
}

function setup(options: { archiveExists?: boolean } = {}) {
  let inboxUnread = 3;
  let archiveExists = options.archiveExists ?? false;
  let closed = false;
  let refuseFolderRead = false;
  /** The conversations the server holds as read (every other one is unread). */
  const read: string[] = [];
  /** Conversations deleted elsewhere (no longer listed) and a switch failing every search. */
  const gone: string[] = [];
  const failing = { search: false };
  /** The messages each conversation holds and the folder each is in (GetConvRequest). */
  const messages: Record<string, { id: string; l: string; f?: string }[]> = {
    c1: [
      { id: 'm1', l: '3' },
      { id: 'm2', l: '2' },
    ],
  };
  const zimbra = new FakeZimbra((r) => {
    const name = r.soap!.name;
    // An account the school deleted: its token stops working, and its own sign-in names it gone.
    if (closed) {
      return zimbraFault(
        name === 'AuthRequest' ? 'account.NO_SUCH_ACCOUNT' : 'service.AUTH_EXPIRED'
      );
    }
    if (name === 'AuthRequest')
      return zimbraBody({ AuthResponse: { authToken: [{ _content: 't' }] } });
    if (name === 'GetInfoRequest') return zimbraBody({ GetInfoResponse: { name: ADDRESS } });
    if (name === 'GetFolderRequest') {
      return zimbraBody({
        GetFolderResponse: {
          folder: [
            {
              id: '1',
              folder: [
                { id: '2', name: 'Inbox', n: 10, u: inboxUnread },
                { id: '3', name: 'Trash' },
                { id: '300', name: 'School' },
                ...(archiveExists ? [{ id: '412', name: 'Archives' }] : []),
              ],
            },
          ],
        },
      });
    }
    if (name === 'SearchRequest') {
      if (failing.search) return zimbraFault('service.FAILURE');
      const { query, offset } = r.soap!.element as { query: string; offset: number };
      const ids = (
        query.includes('"300"') ? ['x1'] : offset === 0 ? ['c1', 'c2'] : ['c2', 'c3']
      ).filter((id) => !gone.includes(id));
      return zimbraBody({
        SearchResponse: {
          c: ids.map((id) => conv(id, read.includes(id) ? '' : 'u')),
          more: offset === 0 && ids.length === 2,
        },
      });
    }
    if (name === 'CreateFolderRequest') {
      archiveExists = true;
      return zimbraBody({
        CreateFolderResponse: {
          folder: [{ id: '412', name: 'Archives', l: '1', view: 'message' }],
        },
      });
    }
    if (name === 'FolderActionRequest') {
      if (refuseFolderRead) return zimbraFault('service.FAILURE');
      read.push('c1', 'c2', 'c3');
      inboxUnread = 0;
      return zimbraBody({ FolderActionResponse: {} });
    }
    if (name === 'GetConvRequest') {
      const id = (r.soap!.element.c as { id: string }).id;
      const m = (messages[id] ?? [{ id: `m-${id}`, l: '2' }]).map((x, i) => ({ ...x, d: i + 1 }));
      return zimbraBody({ GetConvResponse: { c: [{ id, su: 's', m }] } });
    }
    if (name === 'MsgActionRequest') return zimbraBody({ MsgActionResponse: {} });
    if (name === 'ConvActionRequest') {
      const action = r.soap!.element.action as { op: string; id: string };
      if (action.op === 'read') read.push(...action.id.split(','));
      inboxUnread = 0;
      return zimbraBody({ ConvActionResponse: {} });
    }
    return zimbraBody({});
  });
  const session = new MailSession(new ZimbraSoapClient(zimbra.openStream), {
    userId: 'u',
    deviceKey: () => KEY,
    mailAddress: async () => ADDRESS,
    noSchoolAddress: async () => false,
  });
  const api = new MailApi(session);
  const store = new MailStore(api, session, 2);
  return {
    zimbra,
    session,
    api,
    store,
    close: () => (closed = true),
    refuseFolderRead: () => (refuseFolderRead = true),
    read,
    gone,
    failing,
    messages,
    setInboxUnread: (n: number) => (inboxUnread = n),
  };
}

beforeEach(() => localStorage.clear());

describe('MailStore', () => {
  it('keeps what the reader typed and the filter picked, and forgets them on a reset', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2', '(gala) is:unread', { search: 'gala', filter: 'unread' });
    expect(store.searchText).toBe('gala');
    expect(store.filter).toBe('unread');
    // A list opened without a search shows an empty field and the "all" pill.
    await store.openFolder('2');
    expect(store.searchText).toBe('');
    expect(store.filter).toBe('all');
    await store.openFolder('2', 'gala', { search: 'gala', filter: 'all' });
    store.reset();
    expect(store.searchText).toBe('');
    expect(store.filter).toBe('all');
  });

  it('follows the session, and reads D1 from the address it names', async () => {
    const { session, store } = setup();
    expect(store.sessionState.kind).toBe('signed_out');
    expect(store.eligibility).toBe('unknown');
    // Before any mail sign-in, from the Canari account's own address.
    await store.loadEligibility();
    expect(store.identityEligibility).toBe('eligible');
    expect(store.eligibility).toBe('eligible');
    await session.signIn(ADDRESS, 'pw', false);
    expect(store.sessionState.kind).toBe('ready');
    expect(store.eligibility).toBe('eligible');
    expect(
      eligibilityOf({ kind: 'needs_password', account: 'x@gmail.com', reason: 'not_remembered' })
    ).toBe('not_eligible');
  });

  it('loads the folders, the inbox badge, and the list page by page without duplicates', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    expect(store.inboxUnread).toBe(3);
    await store.openFolder('2');
    expect(store.currentFolder?.role).toBe('inbox');
    expect(store.conversations.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(store.hasMore).toBe(true);
    await store.loadMore();
    expect(store.conversations.map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
    expect(store.hasMore).toBe(false);
    await store.loadMore();
    expect(store.conversations).toHaveLength(3);
  });

  it('an answer for a list opened before the current one is dropped', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    const first = store.openFolder('2');
    const second = store.openFolder('300');
    await Promise.all([first, second]);
    expect(store.currentFolderId).toBe('300');
    expect(store.conversations.map((c) => c.id)).toEqual(['x1']);
  });

  it('a bulk action on the selection is ONE call, applied in place, then the badge reloads', async () => {
    const { zimbra, session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    store.selectAll();
    expect(store.selected).toEqual(['c1', 'c2']);
    const searches = zimbra.soapNames.filter((n) => n === 'SearchRequest').length;
    await store.act('read');
    // The counts are the server's: the listed rows are read again, never guessed.
    expect(zimbra.soapNames.filter((n) => n === 'SearchRequest').length).toBe(searches + 1);
    expect(store.conversations.every((c) => !c.flags.unread && c.unreadCount === 0)).toBe(true);
    expect(store.selected).toEqual([]);
    expect(store.inboxUnread).toBe(0);
    const actions = zimbra.requests.filter((r) => r.soap?.name === 'ConvActionRequest');
    expect(actions.map((r) => r.soap!.element.action)).toEqual([
      { op: 'read', id: 'c1,c2', tcon: '-tjsd' },
    ]);

    store.toggle('c1');
    store.toggle('c2');
    store.toggle('c2');
    expect(store.selected).toEqual(['c1']);
    await store.act('trash');
    expect(store.conversations.map((c) => c.id)).toEqual(['c2']);
    await store.act('flag', ['c2']);
    expect(store.conversations[0].flags.flagged).toBe(true);
    await store.act('move', ['c2'], '300');
    expect(store.conversations).toEqual([]);
  });

  it('the folder tree is loaded ONCE when the warm-up and the screen both ask; a reset loads it again (review of #4211, P3-11)', async () => {
    const { zimbra, session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    const folderLoads = () => zimbra.soapNames.filter((n) => n === 'GetFolderRequest').length;
    await Promise.all([store.ensureFolders(), store.ensureFolders()]);
    await store.ensureFolders();
    expect(folderLoads()).toBe(1);
    expect(store.inboxUnread).toBe(3);
    // A refresh always asks.
    await store.refreshFolders();
    expect(folderLoads()).toBe(2);
    await session.signOut();
    await session.signIn(ADDRESS, 'pw', false);
    await store.ensureFolders();
    expect(folderLoads()).toBe(3);
  });

  it('every applied action is told to its listeners, and a failed one is said by the press, not kept as the store error (review of #4211, P2-2, P3-7)', async () => {
    const { session, store, close } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    const told: string[] = [];
    const stop = store.onActed((op, ids) => told.push(`${op}:${ids.join(',')}`));
    await store.act('flag', ['c1']);
    await store.act('unflag', ['c1']);
    expect(told).toEqual(['flag:c1', 'unflag:c1']);
    stop();
    await store.act('flag', ['c1']);
    expect(told).toHaveLength(2);

    store.onActed((op) => told.push(op));
    close();
    await expect(store.act('trash', ['c2'])).rejects.toBeInstanceOf(MailError);
    expect(told).toHaveLength(2);
    // The screen toasts it once; nothing persistent is left to say it a second time.
    expect(store.error).toBeNull();
  });

  it('conversationAfter: an open thread takes the read and flag state of an action on it', () => {
    const message = (id: string, unread: boolean, flagged: boolean) =>
      ({ id, flags: { unread, flagged } }) as unknown as MailConversation['messages'][number];
    const open: MailConversation = {
      id: 'c1',
      subject: 's',
      messages: [message('m1', true, false), message('m2', false, false)],
    };
    const flagged = conversationAfter(open, 'flag');
    expect(flagged.messages.every((msg) => msg.flags.flagged)).toBe(true);
    expect(conversationAfter(flagged, 'unflag').messages.some((msg) => msg.flags.flagged)).toBe(
      false
    );
    expect(conversationAfter(open, 'read').messages.some((msg) => msg.flags.unread)).toBe(false);
    expect(conversationAfter(open, 'unread').messages.every((msg) => msg.flags.unread)).toBe(true);
    expect(conversationAfter(open, 'trash')).toBe(open);
  });

  it('a closed account empties the store (D8), and the failed action is typed', async () => {
    const { session, store, close } = setup();
    await session.signIn(ADDRESS, 'pw', true);
    await store.refreshFolders();
    await store.openFolder('2');
    close();
    await expect(store.act('trash', ['c1'])).rejects.toMatchObject({ kind: 'account_closed' });
    expect(store.sessionState.kind).toBe('closed');
    expect(store.folders).toEqual([]);
    expect(store.conversations).toEqual([]);
    expect(store.inboxUnread).toBe(0);
  });

  it('an action answered after the list changed, or a folder load after a reset, lands nothing (M11)', async () => {
    const { session, api, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    let fail!: (err: unknown) => void;
    const folders = vi
      .spyOn(api, 'folders')
      .mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const refreshing = store.refreshFolders();
    await session.signOut();
    fail(new MailError('not_signed_in', 'signed-out'));
    await refreshing;
    folders.mockRestore();
    expect(store.folders).toEqual([]);
    expect(store.error).toBeNull();

    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    const trashing = store.act('trash', ['c1']);
    await store.openFolder('300');
    await trashing;
    expect(store.conversations.map((c) => c.id)).toEqual(['x1']);
  });

  it('"Archiver" creates the Archives folder once, at the root, then moves into it', async () => {
    const { zimbra, session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    await store.archive(['c1']);
    const creates = zimbra.requests.filter((r) => r.soap?.name === 'CreateFolderRequest');
    expect(creates.map((r) => r.soap!.element.folder)).toEqual([
      { name: ARCHIVE_FOLDER_NAME, l: '1', view: 'message', fie: 1 },
    ]);
    expect(store.conversations.map((c) => c.id)).toEqual(['c2']);
    // The tree reloaded after the move: the folder is now in it, and the next archive reuses it.
    expect(store.folders.some(isArchiveFolder)).toBe(true);
    await store.archive(['c2']);
    expect(zimbra.soapNames.filter((n) => n === 'CreateFolderRequest')).toHaveLength(1);
    const moves = zimbra.requests
      .filter((r) => r.soap?.name === 'ConvActionRequest')
      .map((r) => r.soap!.element.action as { op: string; l?: string });
    expect(moves.map((a) => [a.op, a.l])).toEqual([
      ['move', '412'],
      ['move', '412'],
    ]);
  });

  it('"Archiver" reuses an Archives folder the mailbox already has', async () => {
    const { zimbra, session, store } = setup({ archiveExists: true });
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    await store.archive(['c1']);
    expect(zimbra.soapNames).not.toContain('CreateFolderRequest');
  });

  it('only a root-level user folder named Archives is the archive folder', () => {
    const folder = { name: 'archives', parentId: null, role: null };
    expect(isArchiveFolder(folder)).toBe(true);
    expect(isArchiveFolder({ ...folder, parentId: '2' })).toBe(false);
    expect(isArchiveFolder({ ...folder, role: 'inbox' as const })).toBe(false);
    expect(isArchiveFolder({ ...folder, name: 'Archive 2024' })).toBe(false);
  });

  it('the whole mailbox lists with no folder constraint, and loadMore waits for a list to be opened', async () => {
    const { zimbra, session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.loadMore();
    expect(zimbra.soapNames).not.toContain('SearchRequest');
    expect(store.opened).toBe(false);
    await store.openFolder(null, 'is:flagged');
    expect(store.opened).toBe(true);
    const search = zimbra.requests.find((r) => r.soap?.name === 'SearchRequest')!;
    expect((search.soap!.element as { query: string }).query).toBe('(is:flagged)');
  });

  it('a sign-out empties it too', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    await session.signOut();
    expect(store.conversations).toEqual([]);
    expect(store.currentFolderId).toBeNull();
  });
});

describe('MailStore - mark all read', () => {
  it('marks the folder read with ONE FolderActionRequest, and the counts follow', async () => {
    const { session, store, zimbra } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    expect(store.conversations.every((c) => c.unreadCount > 0)).toBe(true);
    expect(await store.markFolderRead()).toBe(true);
    const folderActions = zimbra.requests.filter((r) => r.soap?.name === 'FolderActionRequest');
    expect(folderActions).toHaveLength(1);
    expect(folderActions[0].soap!.element.action).toEqual({ op: 'read', id: '2' });
    expect(zimbra.soapNames).not.toContain('ConvActionRequest');
    expect(store.conversations.every((c) => c.unreadCount === 0)).toBe(true);
    expect(store.inboxUnread).toBe(0);
  });

  it('a refusal puts every row and the count back, and throws the typed failure', async () => {
    const { session, store, refuseFolderRead } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    refuseFolderRead();
    await expect(store.markFolderRead()).rejects.toBeInstanceOf(MailError);
    expect(store.conversations.every((c) => c.unreadCount > 0)).toBe(true);
    expect(store.inboxUnread).toBe(3);
  });

  it('is offered only when a whole folder is listed: not in a search, a filter or Suivis', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    expect(store.canMarkFolderRead).toBe(true);
    await store.openFolder('2', 'is:unread');
    expect(store.canMarkFolderRead).toBe(false);
    await store.openFolder(null, 'is:flagged');
    expect(store.canMarkFolderRead).toBe(false);
  });

  it('sends nothing for a search, or when everything is read already', async () => {
    const { session, store, zimbra } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2', 'gala');
    expect(await store.markFolderRead()).toBe(false);
    expect(zimbra.soapNames).not.toContain('FolderActionRequest');
  });

  it('a flag flips in place in a plain folder, and re-asks the server in a flagged search ("Suivis")', async () => {
    const { session, store, zimbra } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    const searches = () => zimbra.soapNames.filter((n) => n === 'SearchRequest').length;
    await store.openFolder('2');
    let before = searches();
    await store.act('flag', ['c1']);
    expect(store.conversations.find((c) => c.id === 'c1')?.flags.flagged).toBe(true);
    expect(searches()).toBe(before);
    await store.openFolder('2', 'is:flagged');
    before = searches();
    await store.act('unflag', ['c1']);
    expect(searches()).toBe(before + 1);
  });
});

describe('MailStore - the copy kept on the device (decision 14)', () => {
  /** A store wired to the sealed copy and the outbox, over the setup's fake mailbox. */
  function withLocal(base: ReturnType<typeof setup>) {
    const ready = () =>
      base.session.state.kind === 'ready' ? base.session.state.account.address : null;
    const outbox = new MailOutbox({
      userId: 'u',
      deviceKey: () => KEY,
      api: base.api,
      drafts: (mailbox) => mailDraftStoreFor('u', () => KEY, mailbox),
      queueMailbox: () => ready() ?? (store.deviceAccount ? ADDRESS : null),
      readyMailbox: ready,
      notReadyCause: () => 'transport',
    });
    const store: MailStore = new MailStore(base.api, base.session, 2, {
      copyFor: (mailbox) => mailCopyFor('u', () => KEY, mailbox),
      outbox,
    });
    return { store, outbox };
  }

  it('is drawn offline after a kill, and an action made there is owed, then replayed once', async () => {
    const first = setup();
    const online = withLocal(first);
    await first.session.signIn(ADDRESS, 'pw', true);
    await online.store.ensureFolders();
    await online.store.openFolder('2');
    await vi.waitFor(() => expect(mailLocalCopyKeys('u').length).toBeGreaterThanOrEqual(3));

    // Killed; the network is gone: a new page, no session, only the device.
    const second = setup();
    const offline = withLocal(second);
    expect(await offline.store.showDeviceCopy(ADDRESS)).toBe(true);
    await offline.store.ensureFolders();
    await offline.store.openFolder('2');
    expect(offline.store.folders.length).toBeGreaterThan(0);
    expect(offline.store.conversations.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(second.zimbra.soapNames).toEqual([]);

    expect(await offline.store.act('flag', ['c1'])).toBe('queued');
    expect(offline.store.conversations[0].flags.flagged).toBe(true);
    expect(mailOutboxKeys('u')).toHaveLength(1);
    expect(second.zimbra.soapNames).toEqual([]);

    // The network is back: the session opens, the copy gives way, the action is replayed ONCE.
    await second.session.signIn(ADDRESS, 'pw', true);
    expect(offline.store.deviceAccount).toBeNull();
    await offline.outbox.drain();
    await offline.outbox.drain();
    expect(second.zimbra.soapNames.filter((n) => n === 'ConvActionRequest')).toHaveLength(1);
    expect(mailOutboxKeys('u')).toEqual([]);
  });

  /** A device killed offline on the inbox: the rows come from the sealed copy, nothing is sent. */
  async function offlineInbox() {
    const first = setup();
    const online = withLocal(first);
    await first.session.signIn(ADDRESS, 'pw', true);
    await online.store.ensureFolders();
    await online.store.openFolder('2');
    await vi.waitFor(() => expect(mailLocalCopyKeys('u').length).toBeGreaterThanOrEqual(3));
    const second = setup();
    const offline = withLocal(second);
    expect(await offline.store.showDeviceCopy(ADDRESS)).toBe(true);
    await offline.store.ensureFolders();
    await offline.store.openFolder('2');
    return { ...offline, base: second };
  }

  it('an OFFLINE move is undone by cancelling its owed entry: nothing is ever sent, the row is back', async () => {
    const { store, base } = await offlineInbox();
    const result = await store.actSlotted('move', ['c1'], '3');
    expect(result.outcome).toBe('queued');
    expect(result.slot).not.toBeNull();
    expect(store.conversations.map((c) => c.id)).toEqual(['c2']);
    expect(mailOutboxKeys('u')).toHaveLength(1);

    const outcome = await store.undoQueuedMove({
      slot: result.slot!,
      ids: ['c1'],
      origin: '2',
      destinationRole: 'trash',
      moved: null,
    });
    expect(outcome).toBe('applied');
    expect(mailOutboxKeys('u')).toEqual([]);
    expect(store.conversations.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(base.zimbra.soapNames).toEqual([]);
  });

  it('an offline move already REPLAYED is undone by a move back to the folder it was listed in', async () => {
    const { store, outbox, base } = await offlineInbox();
    const result = await store.actSlotted('move', ['c1'], '3');
    await base.session.signIn(ADDRESS, 'pw', true);
    await outbox.drain();
    expect(mailOutboxKeys('u')).toEqual([]);
    const sent = () => base.zimbra.requests.filter((r) => r.soap?.name === 'ConvActionRequest');
    expect(sent()).toHaveLength(1);

    await store.undoQueuedMove({
      slot: result.slot!,
      ids: ['c1'],
      origin: '2',
      destinationRole: 'trash',
      moved: null,
    });
    expect(sent().map((r) => r.soap!.element.action)).toEqual([
      expect.objectContaining({ op: 'move', id: 'c1', l: '3' }),
      expect.objectContaining({ op: 'move', id: 'c1', l: '2' }),
    ]);
  });

  it('a move queued ONLINE (a transport failure) hands back its slot, and its undo cancels it', async () => {
    const { session, store, outbox, zimbra } = (() => {
      const base = setup();
      return { ...base, ...withLocal(base) };
    })();
    await session.signIn(ADDRESS, 'pw', true);
    await store.ensureFolders();
    await store.openFolder('2');
    vi.spyOn(store['api'], 'act').mockRejectedValueOnce(new MailError('transport', 'offline-test'));
    // The drain that follows the write fails too (the network is still down): the move stays owed.
    vi.spyOn(outbox, 'drain').mockResolvedValue(undefined);
    const result = await store.actSlotted('move', ['c1'], '3');
    expect(result.outcome).toBe('queued');
    expect(result.slot).not.toBeNull();
    expect(outbox.owesActions()).toBe(true);
    const before = zimbra.requests.filter((r) => r.soap?.name === 'ConvActionRequest').length;

    expect(
      await store.undoQueuedMove({
        slot: result.slot!,
        ids: ['c1'],
        origin: '2',
        destinationRole: 'trash',
        moved: [{ id: 'm1', folderId: '2' }],
      })
    ).toBe('applied');
    expect(outbox.owesActions()).toBe(false);
    expect(zimbra.requests.filter((r) => r.soap?.name === 'ConvActionRequest')).toHaveLength(
      before
    );
    expect(store.conversations.map((c) => c.id)).toContain('c1');
  });

  it('an action the server answered has no slot: its undo is the ordinary move back', async () => {
    const base = setup();
    const { store } = withLocal(base);
    await base.session.signIn(ADDRESS, 'pw', true);
    await store.ensureFolders();
    await store.openFolder('2');
    expect((await store.actSlotted('move', ['c1'], '3')).slot).toBeNull();
  });

  it('while an action is owed, a newer one goes BEHIND it: the older never lands last', async () => {
    const base = setup();
    const { store, outbox } = withLocal(base);
    await base.session.signIn(ADDRESS, 'pw', true);
    await store.openFolder('2');
    // An older action owed (the network stopped it), not yet replayed.
    await outbox.queueAction('flag', ['c1'], null, 'inbox');
    expect(await store.act('unflag', ['c1'])).toBe('applied');
    const ops = base.zimbra.requests
      .filter((r) => r.soap?.name === 'ConvActionRequest')
      .map((r) => (r.soap!.element.action as { op: string }).op);
    expect(ops).toEqual(['flag', '!flag']);
    expect(mailOutboxKeys('u')).toEqual([]);
    expect(outbox.owesActions()).toBe(false);
  });

  it('an action being sealed after a failed call is never overtaken by a newer press (SF2)', async () => {
    const base = setup();
    const { store } = withLocal(base);
    await base.session.signIn(ADDRESS, 'pw', true);
    await store.openFolder('2');
    const real = base.api.act.bind(base.api);
    const landed: string[] = [];
    let cut!: (e: unknown) => void;
    const act = vi.spyOn(base.api, 'act');
    // The first call hangs, then the connection drops under it; every later one lands.
    act.mockImplementationOnce(() => new Promise((_, reject) => (cut = reject)));
    act.mockImplementation(async (...args: Parameters<MailApi['act']>) => {
      landed.push(args[1]);
      return real(...args);
    });
    const older = store.act('flag', ['c1']);
    await vi.waitFor(() => expect(act).toHaveBeenCalledOnce());
    const newer = store.act('unflag', ['c1']);
    cut(new MailError('transport', 'socket-closed'));
    await Promise.all([older, newer]);
    expect(landed).toEqual(['flag', 'unflag']);
    expect(mailOutboxKeys('u')).toEqual([]);
  });

  it('a folder-wide read goes BEHIND an owed older action: the older never replays after it', async () => {
    const base = setup();
    const { store, outbox } = withLocal(base);
    await base.session.signIn(ADDRESS, 'pw', true);
    await store.openFolder('2');
    await outbox.queueAction('unread', ['c1'], null, 'inbox');
    expect(await store.markFolderRead()).toBe(true);
    const order = base.zimbra.requests
      .map((r) => r.soap?.name)
      .filter((n) => n === 'ConvActionRequest' || n === 'FolderActionRequest');
    expect(order).toEqual(['ConvActionRequest', 'FolderActionRequest']);
    expect(outbox.owesActions()).toBe(false);
  });

  it('a refused folder-wide read puts back only the rows it changed, and a reload mid-flight keeps them read', async () => {
    const base = setup();
    const { store } = withLocal(base);
    await base.session.signIn(ADDRESS, 'pw', true);
    await store.openFolder('2');
    let fail!: (e: unknown) => void;
    vi.spyOn(base.api, 'markFolderRead').mockImplementation(
      () => new Promise((_, reject) => (fail = reject))
    );
    const pending = store.markFolderRead();
    await vi.waitFor(() => expect(store.canMarkFolderRead).toBe(false));
    // A live reload answered while the request is out re-lists both rows as unread.
    await (store as unknown as { reloadListed(): Promise<void> }).reloadListed();
    expect(store.conversations.every((c) => c.unreadCount === 0)).toBe(true);
    // A row the reader flagged meanwhile keeps that newer state when the refusal rolls back.
    store.conversations = store.conversations.map((c) =>
      c.id === 'c1' ? { ...c, flags: { ...c.flags, flagged: true } } : c
    );
    fail(new MailError('transport', 'x'));
    await expect(pending).rejects.toBeInstanceOf(MailError);
    expect(store.conversations.find((c) => c.id === 'c1')?.flags.flagged).toBe(true);
    expect(store.conversations.every((c) => c.unreadCount > 0)).toBe(true);
  });

  it('owed actions that cannot be replayed now, with nothing queueable, refuse a new one as never sent (SF2)', async () => {
    const base = setup();
    const { store, outbox } = withLocal(base);
    await base.session.signIn(ADDRESS, 'pw', true);
    await store.openFolder('2');
    await outbox.queueAction('flag', ['c1'], null, 'inbox');
    vi.spyOn(outbox, 'canQueue').mockReturnValue(false);
    const act = vi.spyOn(base.api, 'act').mockRejectedValue(new MailError('transport', 'x'));
    await expect(store.act('unflag', ['c2'])).rejects.toMatchObject({ kind: 'not_sent' });
    // Only the owed one was tried: the new one never went direct ahead of it.
    expect(act.mock.calls.map((c) => c[1])).toEqual(['flag']);
  });

  it('a thread read offline is KEPT read: reopening it owes nothing more', async () => {
    const first = setup();
    const online = withLocal(first);
    await first.session.signIn(ADDRESS, 'pw', true);
    await online.store.ensureFolders();
    const flags = {
      unread: true,
      flagged: false,
      attachment: false,
      replied: false,
      forwarded: false,
      draft: false,
    };
    const conversation: MailConversation = {
      id: 'c1',
      subject: 'Partiel',
      messages: [
        {
          id: 'm1',
          conversationId: 'c1',
          folderId: '2',
          subject: 'Partiel',
          fragment: '',
          date: 0,
          from: null,
          to: [],
          flags,
          cc: [],
          replyTo: [],
          messageIdHeader: null,
          html: null,
          text: 'Salle 102',
          attachments: [],
        },
      ],
    };
    online.store.keepThread(conversation, first.session.generation);
    await vi.waitFor(async () => expect(await online.store.keptThread('c1')).not.toBeNull());

    const second = setup();
    const offline = withLocal(second);
    expect(await offline.store.showDeviceCopy(ADDRESS)).toBe(true);
    expect(await offline.store.act('read', ['c1'])).toBe('queued');
    await vi.waitFor(async () => {
      const kept = await offline.store.keptThread('c1');
      expect(kept!.messages.every((msg) => !msg.flags.unread)).toBe(true);
    });
  });

  it('the device copy shown offline clears the failure that led there (the banner says it)', async () => {
    const first = setup();
    const online = withLocal(first);
    await first.session.signIn(ADDRESS, 'pw', true);
    await vi.waitFor(() => expect(mailLocalCopyKeys('u').length).toBeGreaterThan(0));
    const second = setup();
    const offline = withLocal(second);
    offline.store.error = new MailError('transport', 'unreachable');
    expect(await offline.store.showDeviceCopy(ADDRESS)).toBe(true);
    expect(offline.store.error).toBeNull();
    expect(online.store.error).toBeNull();
  });

  it('shows nothing offline for a mailbox it holds no copy of', async () => {
    const { store } = withLocal(setup());
    expect(await store.showDeviceCopy(ADDRESS)).toBe(false);
    expect(store.offline).toBe(false);
  });

  it('a mailbox sign-out erases the copy and what is owed', async () => {
    const base = setup();
    const { store, outbox } = withLocal(base);
    await base.session.signIn(ADDRESS, 'pw', true);
    await store.ensureFolders();
    await vi.waitFor(() => expect(mailLocalCopyKeys('u').length).toBeGreaterThan(0));
    // Something IS owed when the sign-out comes: it must go too.
    await outbox.queueAction('flag', ['c1'], null, 'inbox');
    expect(mailOutboxKeys('u')).toHaveLength(1);
    await base.session.signOut();
    expect(mailLocalCopyKeys('u')).toEqual([]);
    expect(mailOutboxKeys('u')).toEqual([]);
  });
});

describe('THE LIVE LIST: refreshAfterChange', () => {
  const searches = (zimbra: { soapNames: string[] }) =>
    zimbra.soapNames.filter((n) => n === 'SearchRequest').length;

  it('reads the listed rows and the counts again: a flag change and the badge follow', async () => {
    const { session, store, zimbra, read, setInboxUnread } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.ensureFolders();
    await store.openFolder('2');
    expect(store.conversations.find((c) => c.id === 'c1')?.flags.unread).toBe(true);
    expect(store.inboxUnread).toBe(3);
    read.push('c1');
    setInboxUnread(2);
    const before = searches(zimbra);
    await store.refreshAfterChange();
    expect(searches(zimbra)).toBe(before + 1);
    expect(store.conversations.find((c) => c.id === 'c1')?.flags.unread).toBe(false);
    expect(store.inboxUnread).toBe(2);
  });

  it('a mailbox with no open list asks the server nothing', async () => {
    const { session, store, zimbra } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    const before = zimbra.soapNames.length;
    await store.refreshAfterChange();
    expect(zimbra.soapNames.length).toBe(before);
  });

  it('a burst of changes collapses into one refresh in flight plus ONE more, the last never missed', async () => {
    const { session, store, zimbra, read, setInboxUnread } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    const before = searches(zimbra);
    const first = store.refreshAfterChange();
    const second = store.refreshAfterChange();
    const third = store.refreshAfterChange();
    read.push('c2');
    setInboxUnread(1);
    await Promise.all([first, second, third]);
    expect(searches(zimbra)).toBe(before + 2);
    expect(store.conversations.find((c) => c.id === 'c2')?.flags.unread).toBe(false);
    expect(store.inboxUnread).toBe(1);
  });

  it('a LIVE refresh that fails keeps the good list and shows no error (a transport failure is not an answer)', async () => {
    const { session, store, failing } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    const listed = store.conversations.map((c) => c.id);
    failing.search = true;
    await store.refreshAfterChange();
    expect(store.error).toBeNull();
    expect(store.conversations.map((c) => c.id)).toEqual(listed);
  });

  it('a successful reload clears an error left by an earlier failed one', async () => {
    const { session, store, failing, read } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    failing.search = true;
    // A user action's reload is not background: its failure is shown.
    await store.act('read', ['c1']);
    expect(read).toContain('c1');
    expect(store.error).not.toBeNull();
    failing.search = false;
    await store.refreshAfterChange();
    expect(store.error).toBeNull();
  });

  it('a row deleted elsewhere leaves the selection with the reload', async () => {
    const { session, store, gone } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    store.toggle('c1');
    store.toggle('c2');
    gone.push('c1');
    await store.refreshAfterChange();
    expect(store.conversations.map((c) => c.id)).toEqual(['c2']);
    expect(store.selected).toEqual(['c2']);
  });
});

describe('MailStore - the usual tools (select all, ranges, empty, undo)', () => {
  it('selectAll selects the rows LISTED, and allSelected says so until one is unselected', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    expect(store.allSelected).toBe(false);
    store.selectAll();
    expect(store.selected).toEqual(['c1', 'c2']);
    expect(store.allSelected).toBe(true);
    store.toggle('c2');
    expect(store.allSelected).toBe(false);
    store.clearSelection();
    expect(store.selected).toEqual([]);
  });

  it('allSelected is false for an empty list', async () => {
    const { store } = setup();
    expect(store.allSelected).toBe(false);
  });

  it('selectRange adds the rows from the last toggled one, and is a toggle without an anchor', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    await store.loadMore();
    expect(store.conversations.map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
    // No anchor yet: a Shift+click is a plain toggle of that row.
    store.selectRange('c3');
    expect(store.selected).toEqual(['c3']);
    store.clearSelection();
    store.toggle('c1');
    store.selectRange('c3');
    expect(store.selected).toEqual(['c1', 'c2', 'c3']);
    // The anchor moved to c3: the next range runs from there, backwards too, with no duplicate.
    store.selectRange('c2');
    expect(store.selected).toEqual(['c1', 'c2', 'c3']);
  });

  it('emptyFolder empties the Trash with ONE FolderActionRequest and lists it again', async () => {
    const { session, store, zimbra } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('3');
    expect(await store.emptyFolder('3')).toBe(true);
    const folderActions = zimbra.requests.filter((r) => r.soap?.name === 'FolderActionRequest');
    expect(folderActions).toHaveLength(1);
    expect(folderActions[0].soap!.element.action).toEqual({
      op: 'empty',
      id: '3',
      recursive: true,
    });
    expect(zimbra.soapNames).not.toContain('ConvActionRequest');
  });

  it('emptyFolder sends nothing for the inbox or for a search of the Trash (an allowlist)', async () => {
    const { session, store, zimbra } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    expect(await store.emptyFolder('2')).toBe(false);
    await store.openFolder('3', 'gala');
    expect(await store.emptyFolder('3')).toBe(false);
    expect(zimbra.soapNames).not.toContain('FolderActionRequest');
  });

  it('emptyFolder sends nothing when the folder confirmed is no longer the one listed', async () => {
    const { session, store, zimbra } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('3');
    // The member confirmed the Trash, then the screen moved on to the inbox.
    await store.openFolder('2');
    expect(await store.emptyFolder('3')).toBe(false);
    expect(zimbra.soapNames).not.toContain('FolderActionRequest');
  });

  it('a refused emptyFolder throws the typed failure and leaves the list alone', async () => {
    const { session, store, refuseFolderRead } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('3');
    refuseFolderRead();
    await expect(store.emptyFolder('3')).rejects.toBeInstanceOf(MailError);
    expect(store.conversations.map((c) => c.id)).toEqual(['c1', 'c2']);
  });

  it('the undo of a trash moves back ONLY the messages that trash moved, by message id', async () => {
    const { session, store, zimbra } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    // c1 holds m1, trashed on an earlier day (still in the Trash), and m2, in the inbox now.
    const moved = await store.messagesToMove(['c1']);
    expect(moved).toEqual([{ id: 'm2', folderId: '2' }]);
    await store.act('trash', ['c1']);
    expect(await store.undoMove(moved!)).toBe('applied');
    const convActions = zimbra.requests.filter((r) => r.soap?.name === 'ConvActionRequest');
    // The trash is the only conversation-level action: the undo never names the conversation.
    expect(convActions).toHaveLength(1);
    const undo = zimbra.requests.filter((r) => r.soap?.name === 'MsgActionRequest');
    expect(undo.map((r) => r.soap!.element.action)).toEqual([{ op: 'move', id: 'm2', l: '2' }]);
    // The folder it returned to is read again from the server.
    expect(store.conversations.length).toBeGreaterThan(0);
  });

  it('messagesToMove: a conversation listed from the Trash takes its trashed messages along', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('3');
    expect(await store.messagesToMove(['c1'])).toEqual([
      { id: 'm2', folderId: '2' },
      { id: 'm1', folderId: '3' },
    ]);
  });

  it('messagesToMove resolves null when the messages cannot be read: no undo is guessed', async () => {
    const { session, store, zimbra } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    vi.spyOn(zimbra, 'openStream');
    const failing = vi
      .spyOn(store['api'], 'conversationMessages')
      .mockRejectedValueOnce(new MailError('transport', 'down'));
    expect(await store.messagesToMove(['c1'])).toBeNull();
    expect(failing).toHaveBeenCalledOnce();
  });

  it('a message already in the destination is not captured: the undo never drags it to the origin', async () => {
    const { session, store, zimbra, messages } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    // x1 was moved to School on an earlier day; x2 is in the inbox. Moving the conversation to
    // School moves x2 only (the server's move is a no-op for x1).
    messages.c2 = [
      { id: 'x1', l: '300' },
      { id: 'x2', l: '2' },
    ];
    const moved = await store.messagesToMove(['c2'], undefined, '300');
    expect(moved).toEqual([{ id: 'x2', folderId: '2' }]);
    await store.undoMove(moved!);
    const undo = zimbra.requests.filter((r) => r.soap?.name === 'MsgActionRequest');
    expect(undo.map((r) => r.soap!.element.action)).toEqual([{ op: 'move', id: 'x2', l: '2' }]);
  });

  it('a message from another folder goes back to ITS folder, one move per origin', async () => {
    const { session, store, zimbra, messages } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    messages.c2 = [
      { id: 'x2', l: '2' },
      { id: 'x3', l: '300' },
    ];
    const moved = await store.messagesToMove(['c2'], 'inbox', '3');
    // Newest first: the conversation lists x3 before x2.
    expect(moved).toEqual([
      { id: 'x3', folderId: '300' },
      { id: 'x2', folderId: '2' },
    ]);
    await store.undoMove(moved!);
    const undo = zimbra.requests.filter((r) => r.soap?.name === 'MsgActionRequest');
    expect(undo.map((r) => r.soap!.element.action)).toEqual([
      { op: 'move', id: 'x3', l: '300' },
      { op: 'move', id: 'x2', l: '2' },
    ]);
  });

  it('messagesToMove reads nothing offline: the action is only queued, no undo is offered', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    const read = vi.spyOn(store['api'], 'conversationMessages');
    vi.spyOn(store, 'offline', 'get').mockReturnValue(true);
    expect(await store.messagesToMove(['c1'])).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('messagesToMove reads a long selection a few conversations at a time', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    let inFlight = 0;
    let peak = 0;
    vi.spyOn(store['api'], 'conversationMessages').mockImplementation(async (id: string) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await Promise.resolve();
      inFlight--;
      return [{ id: `m-${id}`, folderId: '2' }] as never;
    });
    const ids = Array.from({ length: 20 }, (_, i) => `k${i}`);
    expect(await store.messagesToMove(ids)).toHaveLength(20);
    expect(peak).toBeLessThanOrEqual(6);
  });
});

describe('MailStore - select the whole folder', () => {
  it('counts the server pages, selects every conversation as a MODE, and leaves it on a toggle', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    store.selectAll();
    // 2 loaded, the server holds more: the banner is offered.
    expect(store.hasMore).toBe(true);
    expect(store.canSelectWhole).toBe(true);
    await store.selectWhole();
    expect(store.selected).toEqual(['c1', 'c2', 'c3']);
    expect(store.wholeTotal).toBe(3);
    expect(store.wholeSelected).toBe(true);
    expect(store.canSelectWhole).toBe(false);
    expect(store.wholeReading).toBeNull();
    store.toggle('c3');
    expect(store.wholeSelected).toBe(false);
  });

  it('is not offered when everything is loaded, or when the loaded rows are not all selected', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    expect(store.canSelectWhole).toBe(false);
    await store.loadMore();
    store.selectAll();
    expect(store.hasMore).toBe(false);
    expect(store.canSelectWhole).toBe(false);
  });

  it('clearing, selectAll and opening another folder leave the mode', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    store.selectAll();
    await store.selectWhole();
    store.clearSelection();
    expect(store.wholeTotal).toBeNull();
    store.selectAll();
    await store.selectWhole();
    store.selectAll();
    expect(store.wholeSelected).toBe(false);
    await store.selectWhole();
    await store.openFolder('300');
    expect(store.wholeTotal).toBeNull();
    expect(store.selected).toEqual([]);
  });

  it('a failed count selects nothing and rethrows the typed failure', async () => {
    const { session, store, failing } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.openFolder('2');
    store.selectAll();
    failing.search = true;
    await expect(store.selectWhole()).rejects.toBeInstanceOf(MailError);
    expect(store.selected).toEqual(['c1', 'c2']);
    expect(store.wholeTotal).toBeNull();
    expect(store.wholeReading).toBeNull();
  });

  it('actWhole runs the batches with progress, and a failed batch does not stop the rest', async () => {
    const { session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    const seen: string[][] = [];
    const outcome = await store.actWhole(
      async (batch) => {
        seen.push(batch);
        if (seen.length === 1) throw new Error('first');
      },
      ['a', 'b']
    );
    expect(seen).toEqual([['a', 'b']]);
    expect(outcome.failed).toHaveLength(1);
    expect(store.wholeProgress).toBeNull();
  });

  it('a press while a batched run is going is refused, and the folders reload ONCE after the run', async () => {
    const { zimbra, session, store } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.ensureFolders();
    const folderLoads = () => zimbra.soapNames.filter((n) => n === 'GetFolderRequest').length;
    const before = folderLoads();
    const ids = Array.from({ length: 450 }, (_, i) => `x${i}`);
    let second: Awaited<ReturnType<typeof store.actWhole>> | null = null;
    const sent: number[] = [];
    const first = await store.actWhole(async (batch) => {
      sent.push(batch.length);
      if (sent.length === 1) {
        // Mid-run: the bar is busy, a second run is refused and sends nothing.
        expect(store.wholeProgress).not.toBeNull();
        second = await store.actWhole(async (b) => void sent.push(b.length), ['y1']);
      }
      await store.act('read', batch);
    }, ids);
    expect(sent).toEqual([200, 200, 50]);
    expect(second).toEqual({ done: [], failed: [], stopped: null, notAttempted: ['y1'] });
    expect(first.done).toHaveLength(450);
    expect(store.wholeProgress).toBeNull();
    expect(folderLoads() - before).toBe(1);
  });

  it('archiving 450 conversations with no Archives folder creates it ONCE and sends three batches', async () => {
    const { zimbra, session, store } = setup({ archiveExists: false });
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    expect(store.folders.some(isArchiveFolder)).toBe(false);
    const ids = Array.from({ length: 450 }, (_, i) => `x${i}`);
    const outcome = await store.actWhole((batch) => store.archive(batch), ids);
    expect(outcome.done).toHaveLength(450);
    expect(outcome.failed).toEqual([]);
    expect(zimbra.soapNames.filter((n) => n === 'CreateFolderRequest')).toHaveLength(1);
    expect(zimbra.soapNames.filter((n) => n === 'ConvActionRequest')).toHaveLength(3);
  });
});

/**
 * EVERY SWIPE IS UNDOABLE (owner, 2026-12-10): for each action a row swipe can be set to, the swipe
 * as \`MailScreen\` runs it, then the undo it offers, puts the previous state back. The sequence below
 * is the screen's own (\`messagesToMove\` / \`messageStates\` before, \`act\`, then \`undoMove\` /
 * \`undoToggle\`).
 */
describe('the undo of each swipe action', () => {
  /** The message-level actions the server received, in order. */
  const msgActions = (zimbra: ReturnType<typeof setup>['zimbra']) =>
    zimbra.requests
      .filter((r) => r.soap?.name === 'MsgActionRequest')
      .map((r) => r.soap!.element.action);

  it('archive: the undo moves the message back to the folder it was listed in', async () => {
    const { session, store, zimbra } = setup({ archiveExists: true });
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    const moved = await store.messagesToMove(['c1'], undefined, '412');
    expect(await store.archive(['c1'])).toBe('applied');
    await store.undoMove(moved!);
    expect(msgActions(zimbra)).toEqual([{ op: 'move', id: 'm2', l: '2' }]);
  });

  it('unarchive: from the archive folder to the inbox, and the undo returns to the archive', async () => {
    const { session, store, zimbra, messages } = setup({ archiveExists: true });
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('412');
    messages.c1 = [{ id: 'm1', l: '412' }];
    const moved = await store.messagesToMove(['c1'], undefined, '2');
    await store.act('move', ['c1'], '2');
    await store.undoMove(moved!);
    expect(msgActions(zimbra)).toEqual([{ op: 'move', id: 'm1', l: '412' }]);
  });

  it('restore: from the Trash to the inbox, and the undo puts it back in the Trash', async () => {
    const { session, store, zimbra, messages } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('3');
    messages.c1 = [{ id: 'm1', l: '3' }];
    const moved = await store.messagesToMove(['c1'], undefined, '2');
    await store.act('move', ['c1'], '2');
    await store.undoMove(moved!);
    expect(msgActions(zimbra)).toEqual([{ op: 'move', id: 'm1', l: '3' }]);
  });

  it('delete (to the Trash) and move: the undo returns to the exact previous folder', async () => {
    const { session, store, zimbra, messages } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('300');
    messages.c1 = [{ id: 'm1', l: '300' }];
    const moved = await store.messagesToMove(['c1'], undefined, '3');
    await store.act('trash', ['c1']);
    await store.undoMove(moved!);
    expect(msgActions(zimbra)).toEqual([{ op: 'move', id: 'm1', l: '300' }]);
  });

  it('a swipe in the Suivis view: each message returns to its OWN folder', async () => {
    const { session, store, zimbra, messages } = setup({ archiveExists: true });
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    messages.c1 = [
      { id: 'm1', l: '300' },
      { id: 'm2', l: '2' },
    ];
    // listedRole null: no folder is listed.
    const moved = await store.messagesToMove(['c1'], null, '412');
    await store.act('move', ['c1'], '412');
    await store.undoMove(moved!);
    expect(msgActions(zimbra)).toEqual([
      { op: 'move', id: 'm2', l: '2' },
      { op: 'move', id: 'm1', l: '300' },
    ]);
  });

  /** Runs a toggle as the screen does and its undo, answers the message-level undo requests. */
  async function toggleThenUndo(
    op: 'read' | 'unread' | 'flag' | 'unflag',
    flags: { m1: string; m2: string }
  ) {
    const { session, store, zimbra, messages } = setup();
    await session.signIn(ADDRESS, 'pw', false);
    await store.refreshFolders();
    await store.openFolder('2');
    messages.c1 = [
      { id: 'm1', l: '2', f: flags.m1 },
      { id: 'm2', l: '2', f: flags.m2 },
    ];
    const before = await store.messageStates(['c1']);
    await store.act(op, ['c1']);
    const steps = toggleUndoSteps(op, ['c1'], before);
    await store.undoToggle(steps);
    return { steps, actions: msgActions(zimbra) };
  }

  it('mark read: the undo makes unread again exactly the messages that were unread', async () => {
    const { actions } = await toggleThenUndo('read', { m1: 'u', m2: '' });
    expect(actions).toEqual([{ op: '!read', id: 'm1' }]);
  });

  it('mark unread: the undo reads again the messages the toggle made unread', async () => {
    const { actions } = await toggleThenUndo('unread', { m1: '', m2: '' });
    expect(actions).toEqual([{ op: 'read', id: 'm2,m1' }]);
  });

  it('flag: the undo unflags the messages the toggle flagged, not the one already flagged', async () => {
    const { actions } = await toggleThenUndo('flag', { m1: 'f', m2: '' });
    expect(actions).toEqual([{ op: '!flag', id: 'm2' }]);
  });

  it('unflag: the undo flags again what was flagged', async () => {
    const { actions } = await toggleThenUndo('unflag', { m1: 'f', m2: 'f' });
    expect(actions).toEqual([{ op: 'flag', id: 'm2,m1' }]);
  });

  it('a toggle that changed nothing offers no undo', () => {
    const none = [{ id: 'm1', flags: { unread: false } }] as never;
    expect(toggleUndoSteps('read', ['c1'], none)).toEqual([]);
  });

  it('when the messages could not be read the undo is the conversation inverse', async () => {
    expect(toggleUndoSteps('read', ['c1'], null)).toEqual([
      { op: 'unread', ids: ['c1'], target: 'conversation' },
    ]);
    expect(toggleUndoSteps('flag', ['c1', 'c2'], null)).toEqual([
      { op: 'unflag', ids: ['c1', 'c2'], target: 'conversation' },
    ]);
  });
});
