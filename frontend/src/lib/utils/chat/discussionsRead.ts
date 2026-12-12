import type { Conversation } from '$lib/types';
import { isChannelConversationId } from '$lib/utils/chat/rawId';
import {
  countingReadPoint,
  countUnreadForUser,
  isUnreadForUser,
  parseLocalReadSeed,
  readOrderKey,
} from '$lib/utils/chat/readState';
import { isHiddenFromList } from '$lib/utils/chat/noHolder.svelte';
import { serverTimeSeen } from '$lib/utils/chat/serverClock';
import { Log } from '$lib/utils/Log';

/**
 * True for a row the Discussions list DRAWS: a DM, a group or the self thread - never a salon, and
 * never one the list hides (a conversation this device can no longer open). The link's visibility and
 * the clear both use it, so the link never offers a press that changes nothing.
 */
function isListedDiscussion(key: string, convo: Conversation): boolean {
  return !isChannelConversationId(key) && !isHiddenFromList(convo.id || key, convo.lifecycle);
}

/**
 * Whether any listed discussion would CHANGE on "Tout marquer comme lu": the same predicate the clear
 * applies ({@link withAllRowsReadLocally}), so a count only an undated row ahead of the server clock
 * holds - which the clear leaves - does not offer the link.
 */
export function hasUnreadDiscussions(
  conversations: ReadonlyMap<string, Conversation>,
  userId: string
): boolean {
  const me = userId.toLowerCase();
  const serverSeen = serverTimeSeen(me);
  for (const [key, convo] of conversations) {
    if (!isListedDiscussion(key, convo)) continue;
    if (withAllRowsReadLocally(convo, me, serverSeen).unreadCount !== convo.unreadCount)
      return true;
  }
  return false;
}

/**
 * Covers every unread foreign row of ONE discussion LOCALLY, by raising the count-only
 * `localReadSeed` (see `withUndatedRowsRead`): no read mark moves, so no receipt ("Vu") is
 * sent and nobody learns anything (charter, principle 1). A dated row is covered up to its server
 * time; an undated one only when the server has already said a time at or above its key
 * (`serverSeen`), so a fast author clock cannot hide later messages.
 *
 * @returns `convo` itself when nothing is counted, else the row with the seed raised and the count
 *          recounted (it only ever falls).
 */
export function withAllRowsReadLocally(
  convo: Conversation,
  userId: string,
  serverSeen: number
): Conversation {
  if ((convo.unreadCount ?? 0) <= 0) return convo;
  userId = userId.toLowerCase();
  const point = countingReadPoint(convo, userId);
  let cover = 0;
  for (const msg of convo.messages) {
    if (!isUnreadForUser(msg, point.stamped, point.server)) continue;
    const dated = typeof msg.serverTimestamp === 'number' && Number.isFinite(msg.serverTimestamp);
    const key = readOrderKey(msg);
    if (!dated && key > serverSeen) continue;
    if (key > cover) cover = key;
  }
  const seed = Math.max(cover, parseLocalReadSeed(convo.localReadSeed) ?? 0);
  const next = { ...convo, localReadSeed: seed };
  const after = countingReadPoint(next, userId);
  const recount = countUnreadForUser(convo.messages, after.stamped, after.server);
  return { ...next, unreadCount: Math.min(convo.unreadCount ?? 0, recount) };
}

/**
 * "Tout marquer comme lu" over the Discussions list, on THIS device: every DM, group and self
 * thread with a count is covered locally. Sends nothing to anyone.
 *
 * @returns the keys whose count changed.
 */
export function markAllDiscussionsReadLocally(
  conversations: Map<string, Conversation>,
  userId: string,
  serverSeen: number
): string[] {
  Log.d('READ', `mark all discussions read: ${conversations.size} conversation(s) held`);
  const changed: string[] = [];
  for (const [key, convo] of conversations) {
    if (!isListedDiscussion(key, convo)) continue;
    const next = withAllRowsReadLocally(convo, userId, serverSeen);
    if (next === convo || next.unreadCount === convo.unreadCount) continue;
    conversations.set(key, next);
    changed.push(key);
  }
  Log.d('READ', `mark all discussions read: ${changed.length} badge(s) cleared locally`);
  return changed;
}

/**
 * Saves each cleared row on its own: a row whose save throws is logged and the loop carries on, so one
 * failure never leaves the later rows unsaved; `onFailed` runs ONCE at the end when any row failed
 * (one toast, not one per row). Returns the failure count.
 */
export async function saveClearedRows(
  keys: readonly string[],
  save: (key: string) => Promise<void>,
  onFailed: () => void
): Promise<number> {
  let failed = 0;
  for (const key of keys) {
    try {
      await save(key);
    } catch (error) {
      failed += 1;
      Log.w(
        'READ',
        `mark all discussions read: save of ${key.slice(0, 12)} failed: ${String(error)}`
      );
    }
  }
  Log.d('READ', `mark all discussions read: ${keys.length - failed}/${keys.length} saved`);
  if (failed > 0) onFailed();
  return failed;
}
