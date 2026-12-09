import type { Conversation } from '$lib/types';
import { isChannelConversationId } from '$lib/utils/chat/rawId';
import {
  countingReadPoint,
  countUnreadForUser,
  isUnreadForUser,
  parseLocalReadSeed,
  readOrderKey,
} from '$lib/utils/chat/readState';
import { Log } from '$lib/utils/Log';

/** True for a row of the Discussions list: a DM, a group or the self thread - never a salon. */
function isDiscussion(key: string): boolean {
  return !isChannelConversationId(key);
}

/** Whether any discussion holds an unread count: what offers "Tout marquer comme lu" there. */
export function hasUnreadDiscussions(conversations: ReadonlyMap<string, Conversation>): boolean {
  for (const [key, convo] of conversations) {
    if (isDiscussion(key) && (convo.unreadCount ?? 0) > 0) return true;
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
    if (!isDiscussion(key)) continue;
    const next = withAllRowsReadLocally(convo, userId, serverSeen);
    if (next === convo || next.unreadCount === convo.unreadCount) continue;
    conversations.set(key, next);
    changed.push(key);
  }
  Log.d('READ', `mark all discussions read: ${changed.length} badge(s) cleared locally`);
  return changed;
}
