// @vitest-environment happy-dom
/**
 * THE READER'S NEWEST GESTURE WINS OVER ANY SELECTION THEY DID NOT MAKE.
 *
 * A leader-tab reload writes the open conversation to `canari_pending_contact`; the reloaded page
 * applied it once the full history replay had ended - 18 s and 43 s after the reader had picked
 * another conversation and started typing in it (owner's web log of 1.8.3, 2026-11-28) - and
 * replaced it. These cases drive the REAL `selectConversation`, the REAL `notifNav`, the REAL
 * creation entry points and the REAL landing over one sessionStorage:
 * - a tap before the carried value lands drops it, and with no tap it lands the moment its row is
 *   seeded, long before the replay settles the map;
 * - a landing published before its row exists (a notification click, a salon tapped before it can
 *   open) drops it too, so the carried value can never select first and end the landing;
 * - a DM asked from a profile is dropped by a newer pick as well;
 * - a creation (a DM, a group, "Mes notes", on a leading or a follower tab) does not select over a
 *   gesture made while it ran - and a RESTORE, which is no gesture, never makes it give up.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

// The creation paths themselves, held open by the tests: what is pinned is the selection that
// ends them, made through the callback the composable hands them - as the real ones do.
const creation = vi.hoisted(() => ({
  startConversation: vi.fn(),
  createGroup: vi.fn(),
  createSelf: vi.fn(),
}));
vi.mock('$lib/utils/chat/groupCreation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/chat/groupCreation')>();
  return {
    ...actual,
    startNewConversation: creation.startConversation,
    createNewGroup: creation.createGroup,
    createSelfConversation: creation.createSelf,
  };
});

// Which side of the tab election this page is on, and the leader's answer to a handed-over
// creation - held by the test.
const tab = vi.hoisted(() => ({
  leadership: 'leader' as 'leader' | 'follower',
  delegate: vi.fn(),
}));
vi.mock('$lib/mls-client/tabLeader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/tabLeader')>()),
  getTabLeadership: () => tab.leadership,
}));
vi.mock('$lib/utils/chat/tabCommitDelegation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/tabCommitDelegation')>()),
  delegateCommitToLeader: tab.delegate,
}));

const { useConversations } = await import('./useConversations.svelte');
const { landPendingChatOpening, requestDirectConversationWith, PENDING_DIRECT_PEER_KEY } =
  await import('$lib/utils/chat/pendingChatOpening');
const {
  PENDING_CONTACT_KEY,
  claimCarriedConversationForThisLoad,
  rememberSelectionForReload,
  setSelectionProvider,
} = await import('$lib/utils/chat/selectionAcrossReload');
const { notifNav } = await import('$lib/stores/notifNav.svelte');

const CARRIED = 'g-carried-before-reload';
const PICKED = 'g-picked-after-reload';
const CREATED = 'g-being-created';
const row = (id: string) => ({ id, name: id, messages: [] }) as never;

/** The reloaded chat page: a fresh map, the restore not settled, and its landing wired as the app does. */
function reloadedPage() {
  const convs = useConversations();
  let settled = false;
  const startDirect = vi.fn(async () => ({ ok: true as const, key: null }));
  const land = () =>
    landPendingChatOpening({
      storage: sessionStorage,
      userId: 'me',
      sourcesSettled: () => settled,
      hasConversation: (key) => convs.conversations.has(key),
      selectedKey: () => convs.selectedContact,
      selectConversation: (key, from) => convs.selectConversation(key, from),
      startDirectConversation: startDirect,
      onRefused: () => {},
      log: () => {},
    });
  return {
    convs,
    land,
    startDirect,
    /** Phase 1 of the restore: every row exists, the history replay has not started. */
    seedRows: (...keys: string[]) => {
      for (const key of keys.length ? keys : [CARRIED, PICKED]) {
        convs.conversations.set(key, row(key));
      }
    },
    /** The end of the replay (`[RESTORE] unread census`): the map is authoritative. */
    settle: () => {
      settled = true;
    },
  };
}

/** The leading tab before its reload: `open` is open, the reload carries it, the next load claims it. */
function reloadWith(open: string) {
  setSelectionProvider(() => open);
  rememberSelectionForReload(() => {});
  claimCarriedConversationForThisLoad();
}

const selectLines = (log: ReturnType<typeof vi.spyOn>) =>
  log.mock.calls
    .map((c: unknown[]) => String(c[0]))
    .filter((l: string) => l.startsWith('[SELECT] '));

describe('a selection carried across a leader-tab reload', () => {
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    sessionStorage.clear();
    notifNav.clear();
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('is dropped by a tap made before the replay ends: the tap wins', async () => {
    reloadWith(CARRIED);
    const page = reloadedPage();
    page.seedRows();

    // The reader picks another conversation before the carried one has landed.
    page.convs.selectConversation(PICKED, 'tap');
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBeNull();

    // Every later run of the landing - the map changing, the replay settling - opens nothing.
    await page.land();
    page.settle();
    await page.land();
    expect(page.convs.selectedContact).toBe(PICKED);
    const lines = selectLines(log);
    expect(lines).toContain(`[SELECT] ${PICKED.slice(0, 8)}... from=tap`);
    expect(lines.some((l: string) => l.includes('carried restore') && l.includes('dropped'))).toBe(
      true
    );
  });

  it('lands as soon as its row is seeded, without waiting for the replay', async () => {
    reloadWith(CARRIED);
    const page = reloadedPage();

    // No row yet, map not settled: nothing opens and nothing is consumed.
    expect(await page.land()).toBeNull();
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).not.toBeNull();

    page.seedRows();
    await page.land();
    expect(page.convs.selectedContact).toBe(CARRIED);
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBeNull();
    expect(selectLines(log)).toContain(`[SELECT] ${CARRIED.slice(0, 8)}... from=reload-restore`);
  });

  it('never ends a landing published before its target row exists: the landing survives', async () => {
    reloadWith(CARRIED);
    const page = reloadedPage();

    // A notification click (or a salon tapped before it can open) right after the reload: its row
    // is not in the map yet, so it has not selected - and `selectedContact` is still null.
    notifNav.navigate(PICKED, 'notif-click');
    page.seedRows(CARRIED);
    await page.land();

    expect(page.convs.selectedContact).toBeNull();
    expect(notifNav.pending).toBe(PICKED);
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBeNull();
    expect(
      selectLines(log).some((l: string) => l.includes('landing published first (from=notif-click)'))
    ).toBe(true);
  });

  it('survives a second reload made before it could land (a promotion during the login)', () => {
    reloadWith(CARRIED);
    // The new load is promoted before any row is seeded: nothing is selected yet.
    setSelectionProvider(() => '');
    rememberSelectionForReload(() => {});
    claimCarriedConversationForThisLoad();
    expect(JSON.parse(sessionStorage.getItem(PENDING_CONTACT_KEY) ?? 'null')).toMatchObject({
      kind: 'restore',
      key: CARRIED,
    });
  });
});

describe('a DM asked from a profile', () => {
  beforeEach(() => {
    sessionStorage.clear();
    notifNav.clear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('is dropped by a pick made while the map settles: the DM never opens over it', async () => {
    const page = reloadedPage();
    page.seedRows(PICKED);
    requestDirectConversationWith('me', 'peer-user', sessionStorage);

    // The person waits for the settled map; the reader picks meanwhile.
    expect(await page.land()).toBeNull();
    page.convs.selectConversation(PICKED, 'tap');
    expect(sessionStorage.getItem(PENDING_DIRECT_PEER_KEY)).toBeNull();

    page.settle();
    expect(await page.land()).toBeNull();
    expect(page.startDirect).not.toHaveBeenCalled();
    expect(page.convs.selectedContact).toBe(PICKED);
  });
});

describe('a creation that awaits', () => {
  // An MLS copy holding no group: the history a selection asks for stops at "not held here".
  const ctx = {
    storage: null,
    ensureMls: () => ({
      getLocalGroups: () => [CREATED],
      getGroupMemberIdentities: async () => ['me:dev-1'],
    }),
    userId: 'me',
    deviceKeyB64: 'k',
    log: vi.fn(),
  } as never;

  /** A creation path held until `release`; once released it selects what it made, as the real one does. */
  function held(path: ReturnType<typeof vi.fn>) {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    path.mockImplementation(async (...args: unknown[]) => {
      const deps = args.find(
        (a): a is { selectConversation: (k: string) => void } =>
          typeof a === 'object' && a !== null && 'selectConversation' in a
      );
      await gate;
      deps?.selectConversation(CREATED);
      return { ok: true, key: CREATED };
    });
    return () => release();
  }

  /** The leader's answer to a handed-over creation, held until `release`. */
  function heldLeader() {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    tab.delegate.mockImplementation(async () => {
      await gate;
      return { status: 'done', value: { ok: true, key: CREATED } };
    });
    return () => release();
  }

  /** The four ways a reader starts a creation, each the real entry point. */
  const starts = {
    'a DM': (c: ReturnType<typeof useConversations>) =>
      c.startNewConversation('peer-user', ctx, { from: 'tap' }),
    'a group': (c: ReturnType<typeof useConversations>) => c.createNewGroup('Les Canaris', ctx),
    '"Mes notes"': (c: ReturnType<typeof useConversations>) => c.openSelfConversation(ctx),
  };
  const paths = {
    'a DM': creation.startConversation,
    'a group': creation.createGroup,
    '"Mes notes"': creation.createSelf,
  };

  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    sessionStorage.clear();
    notifNav.clear();
    tab.leadership = 'leader';
    for (const p of Object.values(paths)) p.mockReset();
    tab.delegate.mockReset();
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  function freshConvs() {
    const convs = useConversations();
    for (const key of [CREATED, PICKED, CARRIED]) convs.conversations.set(key, row(key));
    return convs;
  }

  for (const [name, start] of Object.entries(starts)) {
    const path = paths[name as keyof typeof paths];

    describe(name, () => {
      it('selects what it created when the reader made no newer gesture', async () => {
        const convs = freshConvs();
        const release = held(path);
        const done = start(convs);
        release();
        await done;
        expect(convs.selectedContact).toBe(CREATED);
      });

      it('does not select over a conversation the reader tapped while it ran', async () => {
        const convs = freshConvs();
        const release = held(path);
        const done = start(convs);
        convs.selectConversation(PICKED, 'tap');
        release();
        await done;
        expect(convs.selectedContact).toBe(PICKED);
      });

      it('does not select over a landing published while it ran', async () => {
        const convs = freshConvs();
        const release = held(path);
        const done = start(convs);
        notifNav.navigate(PICKED, 'notif-click');
        release();
        await done;
        expect(convs.selectedContact).toBeNull();
        expect(notifNav.pending).toBe(PICKED);
      });

      it('is NOT made to give up by a restore landing while it ran: a restore is no gesture', async () => {
        const convs = freshConvs();
        const release = held(path);
        const done = start(convs);
        convs.selectConversation(CARRIED, 'reload-restore');
        release();
        await done;
        expect(convs.selectedContact).toBe(CREATED);
      });

      it('on a follower tab, waits for the leader and still yields to a tap made meanwhile', async () => {
        tab.leadership = 'follower';
        const convs = freshConvs();
        const release = heldLeader();
        const done = start(convs);
        convs.selectConversation(PICKED, 'tap');
        release();
        await done;
        expect(tab.delegate).toHaveBeenCalledTimes(1);
        expect(convs.selectedContact).toBe(PICKED);
      });

      it('on a follower tab, selects what the leader created when nothing newer came', async () => {
        tab.leadership = 'follower';
        const convs = freshConvs();
        const release = heldLeader();
        const done = start(convs);
        release();
        await done;
        expect(convs.selectedContact).toBe(CREATED);
      });
    });
  }

  it('drops the carried restore at the press, so it cannot land during the creation', async () => {
    reloadWith(CARRIED);
    const page = reloadedPage();
    page.seedRows(CARRIED, CREATED);
    const release = held(creation.startConversation);
    const done = page.convs.startNewConversation('peer-user', ctx, { from: 'tap' });
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBeNull();
    await page.land();
    release();
    await done;
    expect(page.convs.selectedContact).toBe(CREATED);
  });

  it('"Mes notes" already held opens once - one selection line, never a second from the page', async () => {
    const convs = useConversations();
    convs.conversations.set(CREATED, {
      ...(row(CREATED) as object),
      conversationType: 'self',
    } as never);
    await convs.openSelfConversation(ctx);
    expect(convs.selectedContact).toBe(CREATED);
    expect(
      selectLines(log).filter((l: string) => l.startsWith(`[SELECT] ${CREATED.slice(0, 8)}`))
    ).toHaveLength(1);
  });
});
