/**
 * The ONE event "a conversation row was just written `removed`", announced by `retireConversation`
 * (the only writer of that state) to whoever must re-read what it means.
 *
 * WHY AN EVENT, AND WHY FROM THE RETIREMENT. A group call's keys follow the group's epoch, woken by
 * group events (`utils/callKeyRollover.ts`). A removal DROPS the group's state, and after the drop
 * the exporter refuses, `isGroupActive` throws (an unheld group) and the group produces no further
 * event - so a removed member would sit in a silent call for ever. The DURABLE fact every removal
 * path writes is the row retired as removed (a Remove commit, an announced exclusion, discovery's
 * `markRemoved`, a repair that ends for good): the call classifies from that row
 * (`CallChatNotifier.isConversationRemoved`), and this event only tells it WHEN to look. It carries
 * no state and answers no question later: the listener re-reads the facts, it never trusts the
 * announcement alone (a retirement on a miss may be undone by a Welcome).
 *
 * Deliberately NOT a drop event: a drop is also a repair (a fork recovery, a re-admission awaiting
 * its Welcome) and the group is then rejoined - the rejoin's external join or Welcome frame wakes
 * the call's key watch (`noteGroupCommitSettled`, a frame applied).
 */

/** Who hears of a retirement: the group of the row just written `removed`. */
export type ConversationRetiredListener = (groupId: string) => void;

const listeners = new Set<ConversationRetiredListener>();

/** Subscribes to every retirement; returns the unsubscribe. */
export function onConversationRetired(listener: ConversationRetiredListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Announces that the row of `groupId` was written `removed`. One listener throwing never reaches
 * another or the retirement: it is logged and the rest are told.
 */
export function announceConversationRetired(groupId: string, log: (msg: string) => void): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(groupId);
    } catch (e) {
      log(`[RETIRE] a retirement listener failed for ${groupId.slice(0, 8)}...: ${String(e)}`);
    }
  }
}
