// @vitest-environment happy-dom
/**
 * Backing out of a conversation ENDS the landing that opened it - whichever way you back out.
 *
 * There are two, and only one of them said so. The in-app back control goes through
 * `goBackToMenu`, whose own comment gives the reason: "Backing out of the thread ends any landing,
 * or the target would be re-selected instantly." The HARDWARE Back press does not go through it at
 * all - it pops the history overlay, and the overlay's close callback is what runs. That callback
 * deselected the conversation and left the landing pending, so the landing effect put the target
 * straight back.
 *
 * MEASURED ON AN ANDROID HANDSET 2026-09-21, after a notification tap: the first Back press left
 * the app in the foreground still showing the conversation, and the second exited. From the outside
 * the first press looked like it had done nothing at all.
 */

// This file imports nothing statically - every module it needs arrives through `vi.mock` or a
// dynamic `import`, for the isolation reasons given below. Without this line TypeScript reads
// it as a SCRIPT rather than a module, and a top-level `await` is then an error that only
// `svelte-check` reports - `vitest` and `oxlint` both run the file happily.
export {};

/**
 * The overlay stack is replaced rather than driven, for two reasons: `isMobileOverlayLayout` asks a
 * real media query that no test viewport answers the way a phone does, and the close callback is
 * otherwise reachable only by dispatching a `popstate` - which would test the browser, not this.
 * Capturing the callback IS capturing what the Back button invokes.
 */
const pushed: Array<() => void> = [];
const { pushHistoryOverlay } = vi.hoisted(() => ({ pushHistoryOverlay: vi.fn() }));

vi.mock('$lib/utils/historyOverlayStack', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/historyOverlayStack')>();
  return { ...actual, isMobileOverlayLayout: () => true, pushHistoryOverlay };
});

// Same isolation reasoning as the other composable tests: `useConversations` is reachable from the
// global chat singleton's own module-scope instantiation, so importing it directly closes a cycle.
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

const { useConversations } = await import('./useConversations.svelte');
const { notifNav } = await import('$lib/stores/notifNav.svelte');

const GROUP_ID = 'e4c1f0aa-0000-4000-8000-000000000001';
const KEY = 'SWIPE-CHECK';

beforeEach(() => {
  vi.clearAllMocks();
  pushed.length = 0;
  pushHistoryOverlay.mockImplementation((close: () => void) => pushed.push(close));
  notifNav.clear();
});

/** A composable holding one conversation, keyed by its display name as a group always is. */
function withConversation() {
  const convs = useConversations();
  convs.conversations.set(KEY, {
    id: GROUP_ID,
    name: KEY,
    messages: [],
  } as never);
  return convs;
}

describe('backing out of a notification landing', () => {
  it('ends the landing when the HARDWARE Back press closes the conversation', () => {
    const convs = withConversation();
    notifNav.navigate(GROUP_ID, 'tap');
    convs.selectConversation(KEY, 'tap');

    // The landing is still pending while the conversation is displayed: the target is held until it
    // has been SEEN, not until it has been selected once.
    expect(notifNav.pending).toBe(GROUP_ID);
    expect(pushed).toHaveLength(1);

    // This is the Back press. Without the fix the landing survives it and re-selects the target on
    // the effect's very next pass, so the press looks inert on the screen.
    pushed[0]();

    expect(convs.selectedContact).toBeNull();
    expect(notifNav.pending).toBeNull();
  });

  it('agrees with the in-app back control, which is the point', () => {
    // The two exits must not disagree: that they did is the whole defect. This pins them together
    // rather than pinning each one's behaviour separately, so a change to one that forgets the
    // other fails here.
    const viaOverlay = withConversation();
    notifNav.navigate(GROUP_ID, 'tap');
    viaOverlay.selectConversation(KEY, 'tap');
    pushed[0]();
    const afterOverlay = { selected: viaOverlay.selectedContact, pending: notifNav.pending };

    pushed.length = 0;
    const viaControl = withConversation();
    notifNav.navigate(GROUP_ID, 'tap');
    viaControl.selectConversation(KEY, 'tap');
    viaControl.goBackToMenu();

    expect(afterOverlay).toEqual({
      selected: viaControl.selectedContact,
      pending: notifNav.pending,
    });
  });

  it('both exits end the salon selection: the history close (Back, the iOS swipe) as the in-app back', () => {
    // The salon row stayed highlighted after a Back: only the in-app back cleared the selection.
    const viaOverlay = withConversation();
    const leftByOverlay = vi.fn();
    viaOverlay.onThreadLeft(leftByOverlay);
    viaOverlay.selectConversation(KEY, 'tap');
    pushed[0]();
    expect(leftByOverlay).toHaveBeenCalledTimes(1);

    const viaControl = withConversation();
    const leftByControl = vi.fn();
    viaControl.onThreadLeft(leftByControl);
    viaControl.selectConversation(KEY, 'tap');
    viaControl.goBackToMenu();
    expect(leftByControl).toHaveBeenCalledTimes(1);
  });

  it('leaves a landing for a DIFFERENT target alone', () => {
    // `endLandingUnlessTarget` is not "clear the landing", it is "clear it unless this IS it". A
    // landing published for a conversation nobody has opened yet must survive backing out of the
    // one on screen, or a tap arriving mid-gesture would be swallowed.
    const convs = withConversation();
    const other = 'b1b1b1b1-0000-4000-8000-000000000002';
    convs.selectConversation(KEY, 'tap');
    notifNav.navigate(other, 'tap');

    pushed[0]();

    expect(notifNav.pending).toBe(other);
  });
});

describe('a navigation out of the thread carries the conversation on the entry it leaves', () => {
  /** What `beforeNavigate` does to the overlay a thread owns: closes it with the reason `navigation`. */
  const drain = (close: unknown) =>
    (close as (reason: 'navigation' | 'back') => void)('navigation');

  it('records the open conversation on the current entry when a navigation drains the overlay', async () => {
    const { arriveAtEntry, memoryOf, resetEntryMemory } =
      await import('$lib/navigation/historyEntry');
    resetEntryMemory();
    const state = { 'sveltekit:metadata': { navigationIndex: 4 } };
    const { key } = arriveAtEntry(state);
    const convs = withConversation();
    convs.selectConversation(KEY, 'tap');

    drain(pushed[0]);

    expect(convs.selectedContact).toBeNull();
    expect(memoryOf(key)?.conversation).toBe(KEY);
  });

  it("records nothing for the reader's own Back, which is meant to land on the list", async () => {
    const { arriveAtEntry, memoryOf, resetEntryMemory } =
      await import('$lib/navigation/historyEntry');
    resetEntryMemory();
    const { key } = arriveAtEntry({ 'sveltekit:metadata': { navigationIndex: 5 } });
    const convs = withConversation();
    convs.selectConversation(KEY, 'tap');

    pushed[0]();

    expect(memoryOf(key)?.conversation).toBeUndefined();
  });
});

describe('a landing that selects BEFORE the arrival is read (owner report, 2026-12-04)', () => {
  it('still carries the conversation through the navigation out and the Back that returns', async () => {
    const { arriveAtEntry, memoryOf, resetEntryMemory } =
      await import('$lib/navigation/historyEntry');
    const { takeConversationToReopen } = await import('$lib/navigation/reopenConversation');
    const real = await vi.importActual<typeof import('$lib/utils/historyOverlayStack')>(
      '$lib/utils/historyOverlayStack'
    );
    real.clearHistoryOverlayStack();
    resetEntryMemory();
    // The router's own entry is under the pointer, and NO arrival has been read yet.
    history.replaceState({ 'sveltekit:metadata': { navigationIndex: 7 } }, '', '/chat');
    pushHistoryOverlay.mockImplementation(real.pushHistoryOverlay);

    const convs = withConversation();
    // The landing's selection: opens the thread overlay (no metadata on its entry)...
    convs.selectConversation(KEY, 'share');
    expect(real.historyOverlayStackDepth()).toBe(1);
    // ...and only then does `afterNavigate` read the state.
    const { key } = arriveAtEntry();
    expect(key).toBe(7);

    // A post opened from the thread: the layout's `beforeNavigate` drains the stack.
    real.drainHistoryOverlayStack();
    const memory = memoryOf(key);
    expect(memory?.conversation).toBe(KEY);

    // The Back that returns to the entry reopens it, once.
    expect(
      takeConversationToReopen(
        memory,
        'popstate',
        'chat',
        (n) => n === KEY,
        () => false
      )
    ).toBe(KEY);
    expect(memoryOf(key)?.conversation).toBeUndefined();
    real.clearHistoryOverlayStack();
  });
});

describe('a landing routed from another open conversation survives its own navigation (owner report, 2026-12-09)', () => {
  const OTHER = 'b1b1b1b1-0000-4000-8000-000000000002';

  /** The REAL overlay stack and its REAL drain, which the layout's `beforeNavigate` runs. */
  async function realStack() {
    const real = await vi.importActual<typeof import('$lib/utils/historyOverlayStack')>(
      '$lib/utils/historyOverlayStack'
    );
    real.clearHistoryOverlayStack();
    pushHistoryOverlay.mockImplementation(real.pushHistoryOverlay);
    return real;
  }

  function withTwo() {
    const convs = withConversation();
    convs.conversations.set('OTHER', { id: OTHER, name: 'OTHER', messages: [] } as never);
    return convs;
  }

  it('keeps a landing EN ROUTE when its own route request drains the open thread', async () => {
    // Resume with conversation A open, tap on B in another tab: the landing routes (`goto`),
    // `beforeNavigate` drains the overlay of A, and that drain used to end the landing.
    const real = await realStack();
    const convs = withTwo();
    convs.selectConversation(KEY, 'tap');
    notifNav.navigate(OTHER, 'deep-link');
    notifNav.markRoutingStarted(notifNav.landing); // the landing effect, right before its `goto`
    expect(notifNav.routing).toBe(true);

    real.drainHistoryOverlayStack();

    expect(convs.selectedContact).toBeNull();
    expect(notifNav.pending).toBe(OTHER);
    real.clearHistoryOverlayStack();
  });

  it("ends a landing still waiting for its arrival when the READER's tab tap drains the thread", async () => {
    // Cold start, the landing's own `goto` settled, the arrival not yet reached (`enRoute` still
    // true): a tab the reader taps now is NOT the landing's navigation, and keeping the landing
    // would route the reader straight back to the target.
    const real = await realStack();
    const convs = withTwo();
    convs.selectConversation(KEY, 'tap');
    notifNav.navigate(OTHER, 'deep-link');
    notifNav.markRoutingStarted(notifNav.landing);
    notifNav.markRoutingSettled(notifNav.landing);
    expect(notifNav.enRoute).toBe(true);
    expect(notifNav.routing).toBe(false);

    real.drainHistoryOverlayStack();

    expect(notifNav.pending).toBeNull();
    real.clearHistoryOverlayStack();
  });

  it('ends an ARRIVED landing when the reader navigates away by hand: no replay on a return', async () => {
    const real = await realStack();
    const convs = withTwo();
    notifNav.navigate(OTHER, 'deep-link');
    notifNav.markArrived();
    convs.selectConversation('OTHER', 'deep-link');
    expect(notifNav.pending).toBe(OTHER);

    real.drainHistoryOverlayStack();

    expect(notifNav.pending).toBeNull();
    expect(notifNav.enRoute).toBe(false);
    real.clearHistoryOverlayStack();
  });

  it('ends a landing the reader replaced by hand before walking away', async () => {
    // A landing that never resolved, then the reader opens a thread themselves and leaves.
    const real = await realStack();
    const convs = withTwo();
    notifNav.navigate('c3c3c3c3-0000-4000-8000-000000000003', 'deep-link');
    convs.selectConversation(KEY, 'tap');
    expect(notifNav.pending).toBeNull();

    real.drainHistoryOverlayStack();

    expect(notifNav.pending).toBeNull();
    real.clearHistoryOverlayStack();
  });

  it("still ends the landing on the reader's own Back (the hardware press)", () => {
    const convs = withConversation();
    notifNav.navigate(GROUP_ID, 'tap');
    convs.selectConversation(KEY, 'tap');

    pushed[0]();

    expect(notifNav.pending).toBeNull();
  });
});
