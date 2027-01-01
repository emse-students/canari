/**
 * A MOUNTED `MainChatPage`, for the tests that must exercise how the page WIRES its collaborators
 * (what it hands a composable, what it calls on the selection) rather than read its source.
 *
 * The page's dependencies are mocked at their module seams, once, here:
 * - the chat singleton (`globalChatSingleton.svelte`) is replaced by {@link ChatPageFakes}: reactive
 *   `$state` fakes holding the fields a test drives, every call recorded in `calls`;
 * - the page's children (sidebar, thread, panels, dialogs) are the empty stub: they draw nothing, so
 *   their own dependencies need no mock;
 * - the services the page reaches at initialisation are inert.
 *
 * A test file imports this module FIRST, then calls {@link mountMainChatPage}; the page itself is
 * imported dynamically so every `vi.mock` below is registered before its graph loads. Anything the
 * fakes do not hold reads as `undefined`: add the field to {@link makeChatPageFakes} when a new test
 * needs it, with the behaviour that test is about.
 *
 * Reference: docs/wiki/frontend/testing-mounted-pages.md.
 */
import { flushSync, mount, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { vi } from 'vitest';
import type { SelectionCause } from '$lib/utils/chat/selectionCause';
import { notifNav } from '$lib/stores/notifNav.svelte';
import { landingPreviewDiscardReason } from '$lib/utils/chat/landingPreviewDiscard';

vi.mock('$lib/stores/globalChatSingleton.svelte', async () => {
  const { chatPageFakes } = await import('./mainChatPageHarness.svelte');
  return {
    get globalSession() {
      return chatPageFakes().session;
    },
    get globalConvs() {
      return chatPageFakes().convs;
    },
    get globalMessaging() {
      return chatPageFakes().messaging;
    },
    get globalChannels() {
      return chatPageFakes().channels;
    },
    get globalNotifs() {
      return chatPageFakes().notifs;
    },
    appendLog: vi.fn(),
  };
});
for (const child of [
  'sidebar/Sidebar',
  'chat/ChannelMembersList',
  'chat/ChatGroupPanel',
  'chat/ChannelSettingsPanel',
  'chat/ConversationMediaPanel',
  'chat/ConversationSidePanel',
  'chat/ChatArea',
  'chat/MessagingSyncOverlay',
  'chat/ForwardMessageModal',
  'chat/HistoryGrantDialog',
]) {
  vi.doMock(`$lib/components/${child}.svelte`, () => import('./stubs/EmptyStub.svelte'));
}

/** One call a fake received, in order. */
interface RecordedCall {
  target: 'convs' | 'channels' | 'messaging' | 'session' | 'notifs';
  method: string;
  args: unknown[];
}

/** The fakes the mocked chat singleton hands the page. */
export interface ChatPageFakes {
  session: Record<string, unknown>;
  convs: Record<string, unknown>;
  messaging: Record<string, unknown>;
  /** The drafts by conversation key, as the composer keeps them. */
  drafts: SvelteMap<string, string>;
  /** MLS comes up: `isLoggedIn` turns true. */
  goLive(): void;
  /** The session ends: `isLoggedIn` turns false. */
  endSession(): void;
  /** The login names the account. */
  setUserId(id: string): void;
  channels: Record<string, unknown>;
  notifs: Record<string, unknown>;
  /** Every method call the page made on a fake, in order. */
  calls: RecordedCall[];
  /** The conversation map the page reads (`convs.conversations`), seeded by the test. */
  conversations: SvelteMap<string, { id: string }>;
  /** The selections the page made, with the cause it named. */
  selections: Array<[string, SelectionCause]>;
}

let current: ChatPageFakes | null = null;

/** The fakes of the page being mounted; throws when no harness is active. */
export function chatPageFakes(): ChatPageFakes {
  if (!current) throw new Error('mainChatPageHarness: no page is mounted');
  return current;
}

/**
 * The methods the page calls on each singleton while it initialises or is driven. Each is a
 * recorded no-op answering `undefined` unless the fake defines it; a plain field the fakes do not
 * hold reads `undefined`. Add a name here when the page starts calling a new one.
 */
const NOOP_METHODS: Record<RecordedCall['target'], string[]> = {
  convs: [
    'beginConversationSource',
    'closeSidePanel',
    'discardLandingPreview',
    'endConversationSource',
    'forgetUnconfirmedSalonDraws',
    'invalidateChannelHistoryCache',
    'invalidateRestores',
    'loadAndRestoreConversations',
    'loadGroupMembers',
    'startHistoryOfferReads',
    'toggleSidePanel',
  ],
  channels: ['markAllCommunitiesRead', 'markCommunityRead'],
  messaging: ['bulkIngestObserver'],
  session: ['attemptReconnect', 'ensureMls'],
  notifs: ['dismissConversationReactions', 'playReadTone'],
};

/** Wraps a fake so the {@link NOOP_METHODS} of its singleton exist and record their calls. */
function recordingFake(
  target: RecordedCall['target'],
  base: Record<string, unknown>,
  calls: RecordedCall[]
): Record<string, unknown> {
  for (const method of NOOP_METHODS[target]) {
    if (method in base) continue;
    Object.defineProperty(base, method, {
      value: (...args: unknown[]) => void calls.push({ target, method, args }),
    });
  }
  return base;
}

/** What a test may set when it starts the harness. */
export interface MainChatPageOptions {
  /** The session is live (default true). */
  loggedIn?: boolean;
  /** `handleSendChat` queues the text and never settles its delivery. */
  deliveryNeverSettles?: boolean;
  /** `localReady` with no live session: the list draws read-only (`loggedIn: false` too). */
  localReady?: boolean;
  /** The notification landing's target drawn from the store before the session (F1). */
  landingPreviewKey?: string | null;
  /** The local load has answered (default true); false holds the sidebar's empty state. */
  localListAnswered?: boolean;
  /** The signed-in user id (default `me`). */
  userId?: string;
  /** Conversations already in the map, as `[key, row]`. */
  conversations?: Array<[string, { id: string }]>;
  /** Whether the conversation sources have settled (default false). */
  settled?: boolean;
}

/** Builds the fakes; reactive where the page reads them in an effect. */
function makeChatPageFakes(options: MainChatPageOptions = {}): ChatPageFakes {
  const calls: RecordedCall[] = [];
  const selections: Array<[string, SelectionCause]> = [];
  const conversations = new SvelteMap<string, { id: string }>(options.conversations ?? []);
  const drafts = new SvelteMap<string, string>();
  const state = $state({
    loggedIn: options.loggedIn ?? true,
    userId: options.userId ?? 'me',
    localReady: options.localReady ?? false,
    settled: options.settled ?? false,
    selected: null as string | null,
    landingKey: (options.landingPreviewKey ?? null) as string | null,
    holds: [] as ReadonlyArray<string | null>,
    channelSelected: null as string | null,
  });
  const session = recordingFake(
    'session',
    {
      get isLoggedIn() {
        return state.loggedIn;
      },
      get isLocalReady() {
        return state.loggedIn || state.localReady;
      },
      get userId() {
        return state.userId;
      },
      isWsConnected: false,
      isMessagingInitializing: false,
    },
    calls
  );
  const convs = recordingFake(
    'convs',
    {
      conversations,
      get conversationSourcesSettled() {
        return state.settled;
      },
      get selectedContact() {
        return state.selected;
      },
      get currentConvo() {
        return state.selected ? (conversations.get(state.selected) ?? null) : null;
      },
      get landingPreviewKey() {
        return state.landingKey;
      },
      // THE LANDING'S OWN BOOKKEEPING, as `useConversations` does it: a selection of another
      // conversation ends the landing (`endLandingUnlessTarget`), and `discardLandingPreview` takes
      // the preview row off the map. The background service's discard effect is reproduced in
      // `mountMainChatPage` from the same decision function the real service uses.
      get landingHoldTargets() {
        return state.holds;
      },
      noteLandingHolds(targets: ReadonlyArray<string | null>) {
        state.holds = targets;
      },
      discardLandingPreview(reason: string) {
        calls.push({ target: 'convs', method: 'discardLandingPreview', args: [reason] });
        const key = state.landingKey;
        if (key === null) return;
        state.landingKey = null;
        conversations.delete(key);
        if (state.selected === key) state.selected = null;
      },
      localListAnswered: options.localListAnswered ?? true,
      setReadMarkGate(_gate: () => boolean) {},
      acknowledgeRead(key: string) {
        calls.push({ target: 'convs', method: 'acknowledgeRead', args: [key] });
      },
      // Read by the page's mention roster as soon as a thread is open.
      groupMembers: [],
      selectConversation(key: string, from: SelectionCause) {
        calls.push({ target: 'convs', method: 'selectConversation', args: [key, from] });
        selections.push([key, from]);
        // `endLandingUnlessTarget`: opening anything but the landing's target ends the landing.
        const pending = notifNav.pending;
        if (pending && pending !== key) notifNav.clear();
        state.selected = key;
      },
      async loadHistoryForConversation(...args: unknown[]) {
        calls.push({ target: 'convs', method: 'loadHistoryForConversation', args });
      },
      // The tile tap's open: the full load once MLS is ready, the stored page alone before it.
      async openConversationThread(name: string, id: string, ctx: unknown, mlsReady: boolean) {
        calls.push({
          target: 'convs',
          method: 'openConversationThread',
          args: [name, id, ctx, mlsReady],
        });
        if (mlsReady) {
          calls.push({
            target: 'convs',
            method: 'loadHistoryForConversation',
            args: [name, id, ctx],
          });
        }
      },
      async startNewConversation(...args: unknown[]) {
        calls.push({ target: 'convs', method: 'startNewConversation', args });
        return { ok: true, key: null };
      },
    },
    calls
  );
  const channels = recordingFake(
    'channels',
    {
      channelWorkspaces: [],
      workspacesOwner: null,
      get selectedChannelConversationId() {
        return state.channelSelected;
      },
      set selectedChannelConversationId(key: string | null) {
        calls.push({ target: 'channels', method: 'selectedChannelConversationId=', args: [key] });
        state.channelSelected = key;
      },
    },
    calls
  );
  return {
    session,
    convs,
    messaging: recordingFake(
      'messaging',
      {
        // The composer's drafts, and the send the held text finally reaches.
        draftFor: (key: string | null | undefined) => (key ? (drafts.get(key) ?? '') : ''),
        setDraft(key: string | null | undefined, text: string) {
          calls.push({ target: 'messaging', method: 'setDraft', args: [key, text] });
          if (key) drafts.set(key, text);
        },
        async handleFilesSelected(...args: unknown[]) {
          calls.push({ target: 'messaging', method: 'handleFilesSelected', args });
        },
        async sendVoiceNote(...args: unknown[]) {
          calls.push({ target: 'messaging', method: 'sendVoiceNote', args });
        },
        async handleSendChat(...args: unknown[]) {
          calls.push({ target: 'messaging', method: 'handleSendChat', args });
          if (options.deliveryNeverSettles) {
            // A salon text offline: durable at once, its delivery never answered.
            (args[2] as { onEnqueued?: () => void } | undefined)?.onEnqueued?.();
            return new Promise<boolean>(() => {});
          }
          return true;
        },
        // Read by the thread's props once a conversation is open.
        messageReactions: { of: () => [] },
        replyFor: () => null,
        pendingMediaFilesFor: () => [],
        photoHdFor: () => false,
        videoPreparation: null,
        // The unsent ledger holds nothing from a previous page life.
        // A late writer answers the function that restores a text; here it only records the call.
        lateDraftWriter(...args: unknown[]) {
          calls.push({ target: 'messaging', method: 'lateDraftWriter', args });
          const key = args[0] as string | null | undefined;
          return (text: string) => {
            if (key) drafts.set(key, text);
          };
        },
        async resumeUnsentSends(...args: unknown[]) {
          calls.push({ target: 'messaging', method: 'resumeUnsentSends', args });
          return [];
        },
      },
      calls
    ),
    channels,
    notifs: recordingFake('notifs', {}, calls),
    calls,
    conversations,
    selections,
    drafts,
    goLive() {
      state.loggedIn = true;
    },
    endSession() {
      state.loggedIn = false;
    },
    setUserId(id: string) {
      state.userId = id;
    },
  } as ChatPageFakes;
}

/** A mounted page and the handles a test drives it with. */
export interface MountedChatPage {
  fakes: ChatPageFakes;
  /** Seeds a conversation row, as the catch-up does. */
  seedConversation(key: string): void;
  /** Flushes effects, then the microtasks an async landing needs. */
  settle(): Promise<void>;
  /**
   * Unmounts the page and THROWS when the page raised an error nobody caught while it was mounted
   * (an effect calling a seam the fakes lack): a missing fake fails the test that met it.
   */
  unmount(): void;
  /**
   * Destroys the page alone, the singletons staying as they are in the app: for what the page does on
   * its way out. `unmount` is still owed afterwards.
   */
  destroyPage(): void;
}

/**
 * Loads the page's module graph (the cold part, ~10 s to a minute under load) ahead of the first
 * case: call it from a `beforeAll` with its own generous timeout.
 */
export async function preloadMainChatPage(): Promise<void> {
  current = makeChatPageFakes();
  try {
    await import('$lib/components/MainChatPage.svelte');
  } finally {
    current = null;
  }
}

/**
 * Mounts the real `MainChatPage` on the mocked singleton. The caller's file must run under
 * `// @vitest-environment happy-dom` and import this module before anything of the app.
 */
export async function mountMainChatPage(
  options: MainChatPageOptions = {}
): Promise<MountedChatPage> {
  const fakes = makeChatPageFakes(options);
  current = fakes;
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown) => void unhandled.push(error);
  process.on('unhandledRejection', onUnhandled);
  process.on('uncaughtException', onUnhandled);
  const { default: MainChatPage } = await import('$lib/components/MainChatPage.svelte');
  // A landing preview is a notification landing still pending, as in the app.
  if (options.landingPreviewKey) notifNav.navigate(options.landingPreviewKey, 'notif-click');
  // The background service's discard effect (`ChatBackgroundService.svelte`), by the same decision.
  const stopDiscardEffect = $effect.root(() => {
    $effect(() => {
      const reason = landingPreviewDiscardReason({
        previewed: fakes.convs.landingPreviewKey as string | null,
        loggedIn: fakes.session.isLoggedIn as boolean,
        pending: notifNav.pending,
        heldTargets: fakes.convs.landingHoldTargets as ReadonlyArray<string | null>,
      });
      if (reason !== null) (fakes.convs.discardLandingPreview as (r: string) => void)(reason);
    });
  });
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(MainChatPage, { target, props: { routeMode: 'chat' } });
  flushSync();
  let destroyed = false;
  const destroyPage = () => {
    if (destroyed) return;
    destroyed = true;
    void unmount(instance);
  };
  return {
    fakes,
    seedConversation: (key) => fakes.conversations.set(key, { id: key }),
    settle: async () => {
      flushSync();
      await Promise.resolve();
      await Promise.resolve();
      // One macrotask turn: Node reports an unhandled rejection only after the microtasks drain.
      await new Promise<void>((done) => setImmediate(done));
    },
    destroyPage,
    unmount: () => {
      stopDiscardEffect();
      notifNav.clear();
      destroyPage();
      target.remove();
      current = null;
      process.off('unhandledRejection', onUnhandled);
      process.off('uncaughtException', onUnhandled);
      if (unhandled.length > 0) {
        throw new Error(
          `MainChatPage raised ${unhandled.length} unhandled error(s): ${unhandled.map(String).join(' | ')}`
        );
      }
    },
  };
}
