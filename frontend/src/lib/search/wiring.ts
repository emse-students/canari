/**
 * THE REAL SOURCES OF EACH SECTION, wired once for an open search. Kept apart from `providers.ts` so
 * the providers stay testable with plain functions, and so ONE place names what the search reads.
 *
 * A list the server sends (the association directory, the agenda, the managed forms) is read ONCE per
 * opening of the search and matched on the device at every keystroke after that: the words never go
 * to the server for those sections, and the server is asked once, not once per letter.
 */
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { searchDirectory } from '$lib/profile/api';
import { listBlockedUsers } from '$lib/users/blocks';
import {
  listAggregatedCalendarFeed,
  listAssociationDirectory,
  type AssociationCalendarFeedEvent,
} from '$lib/associations/api';
import { getForms } from '$lib/forms/api';
import { searchComments, searchPosts } from '$lib/posts/api';
import { listSpaces } from '$lib/bookings/api';
import { settingsSearchIndex } from '$lib/settings/settingsSections';
import { globalChannels, globalConvs, globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { getSavedUserId } from '$lib/stores/user';
import {
  canRepresentThePeer,
  selfConversationLabels,
  selfConversationTitle,
} from '$lib/utils/chat/conversations';
import {
  mergeHeldConversations,
  openHeldConversation,
  readStoredConversations,
  type HeldConversation,
} from '$lib/utils/chat/heldConversations';
import { openChannelConversation } from '$lib/utils/chat/notificationRouting';
import { appendLog } from '$lib/utils/sessionLog';
import {
  discardLocalMessageIndex,
  openLocalMessageIndex,
  type LocalMessageIndex,
} from './localMessageIndex';
import {
  associationsProvider,
  commentsProvider,
  communitiesProvider,
  discussionsProvider,
  eventsProvider,
  formsProvider,
  peopleProvider,
  discussionPeopleProvider,
  roomsProvider,
  settingsProvider,
} from './providers';
import type { SearchProvider } from './types';
import type { PostsSearch } from './universalSearch.svelte';

/** `load`, asked once: every caller joins the first read, and a failed read is asked again. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    pending ??= load().catch((e: unknown) => {
      pending = null;
      throw e;
    });
    return pending;
  };
}

/** What an open search is handed: its providers, the posts reader, and how to close it. */
export interface UniversalSearchWiring {
  providers: SearchProvider[];
  posts: PostsSearch;
  /** Drops the decrypted message index and everything read for this opening. */
  close: () => void;
}

/** The Discussions provider wired to the device, and how to drop what it read. */
export interface DiscussionsWiring {
  provider: SearchProvider;
  /**
   * The people with no direct conversation yet, present only when the caller can start one
   * (`startDirect`): the chat list's search offers them under the conversations.
   */
  people?: SearchProvider | null;
  /** Drops the decrypted message index. */
  close: () => void;
}

/**
 * THE ONE WIRING OF THE DISCUSSIONS SEARCH, shared by the universal search and the chat sidebar's
 * filter field (owner, 2026-12-08): names and message words are matched by the same provider, on
 * the device. `onStoreChanged` is called when the local message index holds something new.
 */
export function wireDiscussionsSearch(
  onStoreChanged: () => void,
  startDirect?: (peerId: string) => void,
  openInPlace?: (id: string, messageId?: string) => boolean
): DiscussionsWiring {
  console.debug('[SEARCH] wiring the discussions search');
  // THE ACCOUNT IS READ LAZILY: the search can mount before the session id is known, and the first
  // id seen afterwards is the account that opened it (a later, different one reads nothing - see
  // `messageIndex`). Capturing it once at mount left the stored rows and the index disabled for good.
  let owner = '';
  const uid = (): string => {
    owner ||= globalSession.userId ?? getSavedUserId() ?? '';
    return owner;
  };
  let storedRows: { uid: string; rows: Promise<HeldConversation[]> } | null = null;
  const stored = (): Promise<HeldConversation[]> => {
    const id = uid();
    if (!id) return Promise.resolve([]);
    if (storedRows?.uid !== id) storedRows = { uid: id, rows: readStoredConversations(id) };
    return storedRows.rows;
  };

  const conversations = async (): Promise<HeldConversation[]> =>
    mergeHeldConversations({
      stored: await stored(),
      live: globalSession.isLoggedIn ? globalConvs.conversations.entries() : null,
      uid: uid(),
      liveAuthoritative: globalSession.isLoggedIn && globalConvs.conversationsRestored,
    });

  let index: LocalMessageIndex | null = null;
  const messageIndex = (): LocalMessageIndex | null => {
    // THE SEARCH BELONGS TO THE ACCOUNT THAT OPENED IT: if another one is signed in now, it reads
    // nothing (and `openLocalMessageIndex` never hands one account's index to another).
    const signedIn = globalSession.userId ?? getSavedUserId() ?? '';
    const storage = globalSession.storage;
    const key = globalSession.deviceKeyB64;
    const id = uid();
    if (!id || signedIn !== id || !storage || !key) return null;
    if (index?.isDiscarded) index = null;
    index ??= openLocalMessageIndex(
      id,
      {
        conversationIds: async () => (await conversations()).map((c) => c.meta.id),
        readPage: (id, limit, before) => storage.getMessagesPage(id, key, limit, before),
        readMessagesByIds: async (id, ids) => [
          ...(await storage.getMessagesByIds(id, ids, key)).rows.values(),
        ],
      },
      appendLog,
      onStoreChanged
    );
    return index;
  };

  const selfLabels = (): string[] => selfConversationLabels(selfConversationTitle('', uid()));

  const provider = discussionsProvider({
    conversations,
    index: messageIndex,
    selfLabels,
    // A chat page already open selects the conversation itself; only when it cannot does the ask
    // go through the landing (`openHeldConversation`), which a page already on /chat never re-runs.
    open: (id, messageId) => {
      if (!openInPlace?.(id, messageId)) openHeldConversation(id, messageId);
    },
  });

  // Warm the message index as the search opens: ONE batch of the most recent messages, so the first
  // words typed find something already read. It reads no further until a query asks for more.
  void messageIndex()
    ?.advance()
    .catch((e: unknown) => console.error(`[SEARCH] the local index did not open: ${String(e)}`));

  const people = startDirect
    ? discussionPeopleProvider({
        searchDirectory,
        directPeers: async () =>
          (await conversations())
            // THE SAME PREDICATE AS `startNewConversation`: a retired (`removed`) DM is not one.
            .filter((c) => c.conversationType === 'direct' && canRepresentThePeer(c.meta))
            .map((c) => c.contactId),
        blocked: async () => (await listBlockedUsers()).map((b) => b.userId),
        selfId: uid,
        start: startDirect,
      })
    : null;

  return {
    provider,
    people,
    close: () => {
      discardLocalMessageIndex('search closed');
      index = null;
    },
  };
}

/**
 * Wires every section for one opening of the search. `onStoreChanged` is called when the local
 * message index holds something new - it read further, or read a store write (the Discussions
 * section runs again);
 * `onOpenEvent` opens an event's sheet over the search.
 */
export function wireUniversalSearch(opts: {
  onStoreChanged: () => void;
  onOpenEvent: (event: AssociationCalendarFeedEvent) => void;
}): UniversalSearchWiring {
  const discussions = wireDiscussionsSearch(opts.onStoreChanged);

  const providers: SearchProvider[] = [
    peopleProvider({ searchDirectory }),
    discussions.provider,
    communitiesProvider({
      workspaces: () => globalChannels.channelWorkspaces,
      open: (channelConversationId) => {
        if (channelConversationId) void openChannelConversation(channelConversationId);
        else void goto(resolve('/communities'));
      },
    }),
    associationsProvider({ directory: once(() => listAssociationDirectory()) }),
    commentsProvider({ searchComments }),
    eventsProvider({
      agenda: (() => {
        let read: (() => Promise<AssociationCalendarFeedEvent[]>) | null = null;
        return (window: { from: string; to: string }) => {
          read ??= once(() => listAggregatedCalendarFeed({ ...window, occurrences: true }));
          return read();
        };
      })(),
      now: () => new Date(),
      open: opts.onOpenEvent,
    }),
    roomsProvider({ spaces: once(() => listSpaces()) }),
    formsProvider({ forms: once(() => getForms()) }),
    settingsProvider({ index: settingsSearchIndex }),
  ];

  return {
    providers,
    posts: (criteria, page) => searchPosts(criteria, page),
    close: discussions.close,
  };
}
