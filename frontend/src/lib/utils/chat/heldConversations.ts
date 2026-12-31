/**
 * THE DIRECT AND GROUP CONVERSATIONS THIS DEVICE HOLDS, as rows a list outside the chat page draws:
 * the posts page's mini panel and the universal search's Discussions section read the SAME rows, so
 * a conversation is never named one way in one and another way in the other.
 *
 * Two sources, merged by one rule: the stored conversation rows (`IStorage.getConversations`, read
 * before the session is live, so a cold page is not empty) and the live conversation map. Once the
 * live map is authoritative (`conversationsRestored`) it is the sole source of membership, so a
 * deletion disappears at once instead of being resurrected from the stored snapshot. Salons are not
 * here: they are not stored on the device (`community-open-budget.md`).
 */
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { getStorage, type ConversationMeta } from '$lib/db';
import type { Conversation } from '$lib/types';
import { isDeletedAccountHere } from '$lib/utils/deletedAccountMarker';
import {
  compareConversationRecency,
  conversationRecency,
  type RecencyFields,
  resolveStoredConversationPresentation,
  resolveConversationListPresentation,
} from '$lib/utils/chat/conversations';
import { isChannelConversationId } from '$lib/utils/chat/channelCrypto';
import { isHiddenFromList, loadHiddenUnopenable } from '$lib/utils/chat/noHolder.svelte';
import { loadKindRewriteRefused } from '$lib/utils/chat/kindRewriteRefused.svelte';
import { previewContentOf } from '$lib/utils/chat/listPreview';
import { chatDeepLinkRoute } from '$lib/utils/chat/notificationRouting';
import { noteReaderGesture } from '$lib/utils/chat/readerGesture';
import { clearMessageJump, requestMessageJump } from '$lib/utils/chat/pendingMessageJump';
import { requestConversationOpening } from '$lib/utils/chat/selectionAcrossReload';

/** One conversation as a list outside the chat page draws it. */
export interface HeldConversation {
  meta: ConversationMeta;
  contactId: string;
  displayName: string;
  /** See `ConversationListPresentation.displayNameResolved` - false means it is a placeholder. */
  displayNameResolved: boolean;
  /** See `ConversationListPresentation.unnamedGroup`: the avatar draws member faces. */
  unnamedGroup: boolean;
  conversationType: 'direct' | 'group' | 'self';
  isReady: boolean;
  unreadCount: number;
  imageMediaId: string | null;
  lastMessageContent?: string;
  /** Newest message time (ms), for the tile's relative time. */
  lastActivityAt?: number;
  /** What the ONE list order reads (`compareConversationRecency`): the live row, or the stored one's facts. */
  order: RecencyFields & { id: string };
}

/** A stored conversation row, named as the conversation list names it. */
function heldConversationFromMeta(meta: ConversationMeta, uid: string): HeldConversation {
  const pres = resolveStoredConversationPresentation(meta, uid);
  return {
    meta,
    contactId: pres.contactId,
    displayName: pres.displayName,
    displayNameResolved: pres.displayNameResolved,
    unnamedGroup: pres.unnamedGroup === true,
    conversationType: pres.conversationType,
    isReady: meta.lifecycle === 'active',
    unreadCount: 0,
    imageMediaId: null,
    // A stored row holds no messages: the server's fact decides its tier, as for a live stub.
    order: {
      id: meta.id,
      messages: [],
      lastMessageAt: meta.updatedAt,
      startedAt: meta.startedAt,
      admittedAt: meta.admittedAt,
      serverLastMessageAt: meta.serverLastMessageAt,
      // A legacy meta (no field) keeps its stored position, as `restoredConversationRow` does.
      hasRealMessage: meta.hasRealMessage ?? true,
    },
  };
}

/** A live conversation, its stored row (`baseline`) filling what the live one does not carry yet. */
function heldConversationFromLive(
  key: string,
  conv: Conversation,
  uid: string,
  baseline?: HeldConversation
): HeldConversation {
  const pres = resolveConversationListPresentation(
    {
      id: conv.id,
      name: conv.name,
      contactName: conv.contactName,
      conversationType: conv.conversationType,
      directPeerId: conv.directPeerId,
      metaName: baseline?.meta.name,
      nameAt: conv.nameAt ?? baseline?.meta.nameAt ?? null,
      // ONLY A 1:1's PREVIOUS LABEL IS A FALLBACK. A group's baseline label may be a COMPUTED one
      // (the generic word, drawn before its tree was read): fed back in as a name it would win
      // over the members' first names for the whole session. `metaName` already carries the
      // stored name of a named group.
      fallbackDisplayName:
        baseline?.conversationType === 'direct' ? baseline.displayName : undefined,
    },
    uid
  );
  return {
    meta: {
      id: key,
      name: conv.name,
      lifecycle: conv.lifecycle,
      updatedAt: conversationRecency(conv) || (baseline?.meta.updatedAt ?? 0),
      awaitingAdmission: conv.awaitingAdmission === true,
    },
    contactId: pres.contactId,
    displayName: pres.displayName,
    displayNameResolved: pres.displayNameResolved,
    unnamedGroup: pres.unnamedGroup === true,
    conversationType: pres.conversationType,
    isReady: conv.lifecycle === 'active',
    unreadCount: conv.unreadCount ?? baseline?.unreadCount ?? 0,
    imageMediaId: conv.imageMediaId ?? baseline?.imageMediaId ?? null,
    // Only device lines loaded: the baseline's preview, never an empty row.
    lastMessageContent:
      (conv.messages?.length > 0 ? previewContentOf(conv.messages) : undefined) ??
      baseline?.lastMessageContent,
    lastActivityAt:
      conv.messages?.length > 0 ? conversationRecency(conv) : baseline?.lastActivityAt,
    order: conv,
  };
}

/**
 * The stored rows and the live map merged, most recent first. `live` is null when no session is
 * live; `liveAuthoritative` is the live map's `conversationsRestored`.
 */
export function mergeHeldConversations(input: {
  stored: readonly HeldConversation[];
  live: Iterable<[string, Conversation]> | null;
  uid: string;
  liveAuthoritative: boolean;
}): HeldConversation[] {
  const byId = new Map<string, HeldConversation>();
  if (!input.liveAuthoritative) {
    for (const item of input.stored) byId.set(item.meta.id, item);
  }
  if (input.live) {
    for (const [key, conv] of input.live) {
      if (isChannelConversationId(key) || isChannelConversationId(conv.id)) continue;
      byId.set(key, heldConversationFromLive(key, conv, input.uid, byId.get(key)));
    }
  }
  return [...byId.values()].sort((a, b) => compareConversationRecency(a.order, b.order));
}

/**
 * The direct and group conversations the store of `uid` holds, most recent first, named for a list.
 * Empty, with a warning, for an account this device deleted (opening its store would re-create it).
 *
 * IT DOES NOT CLOSE THE STORE, DELIBERATELY: `SqliteStorage.close()` closes the plugin's POOL for
 * that path, and the pool is shared with the chat session running behind the page - a reader would
 * be tearing down the writer's handle. The lifetime belongs to whoever opened the session.
 */
export async function readStoredConversations(uid: string): Promise<HeldConversation[]> {
  // A KILL BEFORE `clearAuth()` LEAVES THE SAVED USER AT A DELETED ACCOUNT, and a page can run with
  // no login: opening its store would re-create `CanariDB_<id>` behind the owed wipe.
  if (isDeletedAccountHere(uid)) {
    console.warn(
      `[CONV] ${uid.slice(0, 8)} was deleted from this device - its stored conversations are not opened`
    );
    return [];
  }
  // ASK THE RUNTIME WHICH STORE THIS DEVICE HAS: on a phone the message store is SQLite, and
  // building an IndexedDB store directly read an unrelated database and CREATED it (Pixel 6a,
  // 2026-08-28: 5.9 MB of `CanariDB_<userId>` that nothing on that platform deletes).
  const storage = await getStorage(uid);
  // No `.sort()`: `getConversations` answers most-recently-updated first, on both backends
  // (`db/conversationOrder.test.ts`).
  const convos = await storage.getConversations();
  loadHiddenUnopenable(uid);
  // The heals this device ended on a refused kind are read with the rows, so a reload shows the notice.
  loadKindRewriteRefused(uid);
  return convos
    .filter((meta) => !isChannelConversationId(meta.id))
    .filter((meta) => !isHiddenFromList(meta.id, meta.lifecycle))
    .map((meta) => heldConversationFromMeta(meta, uid));
}

/**
 * Opens a conversation the chat page ALREADY holds, from the chat page's own sidebar, exactly as a
 * tile tap does (`select` is the page's tap selection): no pending ask is written and no navigation
 * is made. `openHeldConversation` cannot serve here: it hands the ask to the NEXT landing of the
 * chat page, and the page already being on `/chat` there is none until the reader leaves and comes
 * back - so the tap did nothing visible, and the ask replayed on a later navigation
 * (`[SELECT] ... from=pending-open` after a tab switch, 2026-12-09, 1.9.2). The tap selection also
 * drops a carried ask (`selectionAcrossReload.dropCarriedConversation`), so nothing older replays.
 *
 * `messageId` (a message hit) is asked for the entry this selection makes, as in `openHeldConversation`.
 *
 * @returns false when the page does not hold the conversation: the caller then falls back to
 * `openHeldConversation`.
 */
export function openConversationInPlace(
  id: string,
  messageId: string | undefined,
  page: { has: (id: string) => boolean; select: (id: string) => void }
): boolean {
  if (!page.has(id)) {
    console.debug(
      `[OPEN] ${id.slice(0, 8)}... is not held by this page: the ask goes through the landing`
    );
    return false;
  }
  console.debug(`[OPEN] ${id.slice(0, 8)}... opened in place from the search`);
  if (messageId) requestMessageJump(id, messageId);
  else clearMessageJump();
  page.select(id);
  return true;
}

/**
 * Opens a held conversation (or a salon row of the mini panel) on its page: the reader's gesture first (an older landing, a carried
 * restore or a running creation gives way to it, `readerGesture.ts`), then the ask is written and
 * `/chat` is reached. The posts mini panel's row and the universal search's Discussions hit are the
 * same press.
 *
 * `messageId`, when given (a universal-search message hit), makes the conversation open AT that
 * message instead of at its end (`pendingMessageJump.ts`).
 */
export function openHeldConversation(id: string, messageId?: string): void {
  noteReaderGesture({ label: `${id.slice(0, 8)}...`, from: 'pending-open', releaseLanding: true });
  // A plain open cancels an older, unlanded ask: the reader's newest press is the only one.
  if (messageId) requestMessageJump(id, messageId);
  else clearMessageJump();
  requestConversationOpening(id, sessionStorage);
  // A salon lives under /communities, a conversation under /chat.
  void (async () => {
    try {
      await goto(resolve(chatDeepLinkRoute(id)));
    } catch (err) {
      // The navigation failed, so the conversation will not be entered: an ask left behind would
      // jump a LATER entry of this conversation (a chat-list click) to a stale message.
      console.warn('[JUMP] the navigation failed, the ask is dropped', err);
      clearMessageJump();
    }
  })();
}
