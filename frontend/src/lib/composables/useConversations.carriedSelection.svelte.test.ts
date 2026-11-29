// @vitest-environment happy-dom
/**
 * THE READER'S OWN PICK WINS OVER ANY SELECTION THEY DID NOT MAKE.
 *
 * A leader-tab reload writes the open conversation to `canari_pending_contact`; the reloaded page
 * applied it once the full history replay had ended - 18 s and 43 s after the reader had picked
 * another conversation and started typing in it (owner's web log of 1.8.3, 2026-11-28) - and
 * replaced it. These cases drive the REAL `selectConversation`, the REAL `notifNav` and the REAL
 * landing over one sessionStorage:
 * - a tap before the carried value lands drops it, and with no tap it lands the moment its row is
 *   seeded, long before the replay settles the map;
 * - a landing published before its row exists (a notification click, a salon tapped before it can
 *   open) drops it too, so the carried value can never select first and end the landing;
 * - a DM asked from a profile is dropped by a newer pick as well;
 * - a creation that awaits does not select over a pick made while it ran (`selectionTurn.ts`).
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

// The DM path itself, held open by the test: what is pinned is the selection that ends it.
const startConversation = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/chat/groupCreation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/chat/groupCreation')>();
  return { ...actual, startNewConversation: startConversation };
});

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
      selectionAbsent: () => convs.selectedContact === null,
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
    const lines = log.mock.calls.map((c: unknown[]) => String(c[0]));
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
    const lines = log.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(lines).toContain(`[SELECT] ${CARRIED.slice(0, 8)}... from=reload-restore`);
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
    const lines = log.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      lines.some((l: string) => l.includes('landing published first (from=notif-click)'))
    ).toBe(true);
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
  const DM = 'g-dm-being-created';
  const ctx = {
    storage: null,
    ensureMls: () => ({}),
    userId: 'me',
    deviceKeyB64: 'k',
    log: vi.fn(),
  } as never;

  /** The DM path, held until `release`; it selects its DM once released, as the real one does. */
  function heldDmPath() {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    startConversation.mockImplementation(
      async (_peer: string, deps: { selectConversation: (k: string) => void }) => {
        await gate;
        deps.selectConversation(DM);
        return { ok: true, key: DM };
      }
    );
    return () => release();
  }

  beforeEach(() => {
    sessionStorage.clear();
    notifNav.clear();
    startConversation.mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  it('selects what it created when the reader picked nothing meanwhile', async () => {
    const convs = useConversations();
    convs.conversations.set(DM, row(DM));
    const release = heldDmPath();
    const done = convs.startNewConversation('peer-user', ctx, { from: 'tap' });
    release();
    await done;
    expect(convs.selectedContact).toBe(DM);
  });

  it('does not select over a conversation the reader picked while it ran', async () => {
    const convs = useConversations();
    convs.conversations.set(DM, row(DM));
    convs.conversations.set(PICKED, row(PICKED));
    const release = heldDmPath();
    const done = convs.startNewConversation('peer-user', ctx, { from: 'tap' });
    convs.selectConversation(PICKED, 'tap');
    release();
    await done;
    expect(convs.selectedContact).toBe(PICKED);
  });

  it('does not select over a landing published while it ran', async () => {
    const convs = useConversations();
    convs.conversations.set(DM, row(DM));
    const release = heldDmPath();
    const done = convs.startNewConversation('peer-user', ctx, { from: 'tap' });
    notifNav.navigate(PICKED, 'notif-click');
    release();
    await done;
    expect(convs.selectedContact).toBeNull();
    expect(notifNav.pending).toBe(PICKED);
  });
});
