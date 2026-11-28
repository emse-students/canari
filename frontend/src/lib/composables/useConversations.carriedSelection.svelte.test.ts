// @vitest-environment happy-dom
/**
 * THE READER'S OWN SELECTION WINS OVER THE ONE CARRIED ACROSS A RELOAD.
 *
 * A leader-tab reload writes the open conversation to `canari_pending_contact`; the reloaded page
 * applied it once the full history replay had ended - 18 s and 43 s after the reader had picked
 * another conversation and started typing in it (owner's web log of 1.8.3, 2026-11-28) - and
 * replaced it. These cases drive the REAL `selectConversation` and the REAL landing over one
 * sessionStorage: a tap before the carried value lands drops it, and with no tap it lands the
 * moment its row is seeded, long before the replay settles the map.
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

const { useConversations } = await import('./useConversations.svelte');
const { landPendingChatOpening } = await import('$lib/utils/chat/pendingChatOpening');
const { PENDING_CONTACT_KEY, rememberSelectionForReload, setSelectionProvider } =
  await import('$lib/utils/chat/selectionAcrossReload');

const CARRIED = 'g-carried-before-reload';
const PICKED = 'g-picked-after-reload';
const row = (id: string) => ({ id, name: id, messages: [] }) as never;

/** The reloaded chat page: a fresh map, the restore not settled, and its landing wired as the app does. */
function reloadedPage() {
  const convs = useConversations();
  let settled = false;
  const land = () =>
    landPendingChatOpening({
      storage: sessionStorage,
      userId: 'me',
      sourcesSettled: () => settled,
      hasConversation: (key) => convs.conversations.has(key),
      selectionAbsent: () => convs.selectedContact === null,
      selectConversation: (key, from) => convs.selectConversation(key, from),
      startDirectConversation: async () => ({ ok: true, key: null }),
      onRefused: () => {},
      log: () => {},
    });
  return {
    convs,
    land,
    /** Phase 1 of the restore: every row exists, the history replay has not started. */
    seedRows: () => {
      convs.conversations.set(CARRIED, row(CARRIED));
      convs.conversations.set(PICKED, row(PICKED));
    },
    /** The end of the replay (`[RESTORE] unread census`): the map is authoritative. */
    settle: () => {
      settled = true;
    },
  };
}

/** The leading tab before its reload: `CARRIED` is open, and the reload carries it. */
function reloadWith(open: string) {
  setSelectionProvider(() => open);
  rememberSelectionForReload(() => {});
}

describe('a selection carried across a leader-tab reload', () => {
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    sessionStorage.clear();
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
});
