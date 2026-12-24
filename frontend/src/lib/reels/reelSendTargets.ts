/**
 * WHICH CONVERSATIONS "ENVOYER A..." LISTS, AND HOW A TICK IS COUNTED (reels-in-chat RC-12, 15.8).
 * Pure: the sheet reads the live conversation map, this decides.
 *
 * THE LIST IS A COURTESY, THE SERVER THE AUTHORITY: a permission withdrawn between the sheet and
 * the send fails THAT send only (15.2). So the filter below only keeps out what the client already
 * KNOWS cannot be sent to, never what it would have to guess.
 */
import type { Conversation } from '$lib/types';
import type { ReelSendFailure } from '$lib/utils/chat/outbox';
import { m } from '$lib/paraglide/messages';
import { isNeverAdmitted } from '$lib/utils/chat/admissionState';
import { isChannelConversationId } from '$lib/utils/chat/channelCrypto';
import {
  shareCandidates,
  shareDestinationPresentation,
  type PickerSection,
  type ShareCandidate,
  type WorkspaceLike,
} from '$lib/sharing/shareDestinations';

/**
 * A community as the sheet reads it: the share picker's shape, plus - per salon - what the server
 * said about the viewer's right to post (`ChannelSidebarItem.canWrite` and `hasAccess`).
 */
export interface ReelSendWorkspace extends WorkspaceLike {
  channels: Array<{ id: string; canWrite?: boolean; hasAccess?: boolean }>;
}

/**
 * The salons the member may POST in, by conversation id (RC-8, 15.8): the ones the server said the
 * viewer may write (`canWrite`, the salon's write policy applied to their roles - which covers a
 * read-only salon) and may read (`hasAccess`). An ABSENT verdict reads as allowed, exactly as the
 * composer reads it (`ChannelSidebarItem.canWrite`: a withheld control on missing data would lock
 * every salon whose listing has not answered), and the server refuses a forbidden post regardless.
 * A salon in no listed community is NOT in the set: the sheet never lists a salon it cannot name.
 *
 * Moderation's account mute is NOT a condition: it sanctions posts and comments, and a salon message
 * is not refused by it (`ChannelService.sendMessage` reads the write policy and nothing else).
 */
export function sendableSalonIds(workspaces: readonly ReelSendWorkspace[]): Set<string> {
  const ids = new Set<string>();
  for (const ws of workspaces) {
    for (const channel of ws.channels) {
      if (channel.canWrite === false || channel.hasAccess === false) continue;
      ids.add(channel.id);
    }
  }
  return ids;
}

/**
 * Whether the sheet lists `c`: a DM or a group the member belongs to, or a salon where they may post
 * (`sendableSalons`, {@link sendableSalonIds}). NOT listed: a salon they cannot post in or that no
 * community names, a conversation the member left (`removed`), a pending invitation or message
 * request (`awaitingAdmission` on a `pending` row), and a DM with a person the member blocked. A
 * group that is merely not ready yet queues like any message.
 */
export function isReelSendListed(
  c: Conversation,
  blockedPeerIds: ReadonlySet<string>,
  sendableSalons: ReadonlySet<string> = new Set()
): boolean {
  if (c.conversationType === 'channel' || isChannelConversationId(c.id)) {
    return c.lifecycle !== 'removed' && sendableSalons.has(c.id);
  }
  if (c.lifecycle === 'removed' || isNeverAdmitted(c)) return false;
  if (c.conversationType === 'direct' && c.directPeerId && blockedPeerIds.has(c.directPeerId)) {
    return false;
  }
  return true;
}

/**
 * The rows under "Publier": the conversation list's own order (last activity first),
 * filtered locally on the conversation name or the DM peer's display name - no server search.
 */
export function reelSendCandidates(input: {
  conversations: Iterable<[string, Conversation]>;
  currentUserId: string;
  /** DM names fetched after the list was first built (`missingPeerNameIds`). */
  peerNames: Readonly<Record<string, string>>;
  query: string;
  blockedPeerIds: ReadonlySet<string>;
  /** The communities, to name each salon's community and to know where the member may post. */
  workspaces?: readonly ReelSendWorkspace[];
}): ShareCandidate[] {
  const workspaces = input.workspaces ?? [];
  const sendable = sendableSalonIds(workspaces);
  const listed = [...input.conversations].filter(([, c]) =>
    isReelSendListed(c, input.blockedPeerIds, sendable)
  );
  return shareCandidates({
    conversations: listed,
    currentUserId: input.currentUserId,
    workspaces,
    peerNames: input.peerNames,
    query: input.query,
    order: 'recent',
  });
}

/** How many conversations the sheet's "Recents" section holds before "the rest" begins. */
export const REEL_SEND_RECENT_COUNT = 6;

/**
 * The sheet's sections (owner, 2026-11-16, Snapchat's list): "Recents" - the first
 * {@link REEL_SEND_RECENT_COUNT} conversations by last activity - then every other group and DM
 * ALPHABETICALLY, a list to scan. A typed search is one untitled list of the matches, alphabetical
 * (`forwardPickerOrder`): sections would only split what the member is already narrowing. Pure;
 * `candidates` is {@link reelSendCandidates}'s answer for the same `query`.
 */
export function reelSendSections(
  candidates: readonly ShareCandidate[],
  query: string
): PickerSection[] {
  const byName = (a: ShareCandidate, b: ShareCandidate) => a.label.localeCompare(b.label);
  if (query.trim()) return [{ id: 'results', title: null, rows: [...candidates].sort(byName) }];
  const recents = candidates.slice(0, REEL_SEND_RECENT_COUNT);
  const rest = candidates.slice(REEL_SEND_RECENT_COUNT).sort(byName);
  return [
    { id: 'recent', title: m.reel_sendto_section_recent(), rows: recents },
    { id: 'all', title: m.reel_sendto_section_all(), rows: rest },
  ].filter((section) => section.rows.length > 0);
}

/**
 * The map key of the conversation `conversationId` among `conversations` - what the sheet ticks when
 * it is opened from a conversation's own camera ("Ajouter des destinataires", path 2): `null` when
 * this device no longer lists it, and nothing is ticked on a guess.
 */
export function reelSendKeyOf(
  conversations: Iterable<[string, Conversation]>,
  conversationId: string
): string | null {
  for (const [key, c] of conversations) if (c.id === conversationId) return key;
  return null;
}

/** The result of a tick: the new selection, and whether the cap REFUSED it (said, never silent). */
export interface TargetToggle {
  selected: string[];
  capped: boolean;
}

/**
 * Ticks or unticks `key`. A tick past `cap` is refused with `capped: true` - the sheet says a
 * sentence - and an untick is always allowed.
 */
export function toggleReelTarget(
  selected: readonly string[],
  key: string,
  cap: number
): TargetToggle {
  if (selected.includes(key)) return { selected: selected.filter((k) => k !== key), capped: false };
  if (selected.length >= cap) return { selected: [...selected], capped: true };
  return { selected: [...selected, key], capped: false };
}

/** What the sheet's one press does, from what is ticked: nothing, publish alone, chats alone, or both. */
export type ReelSendPlan = 'none' | 'feed' | 'chats' | 'both';

/** The plan for a selection - "feed alone" is today's path byte for byte, so it is its own case. */
export function reelSendPlan(feedTicked: boolean, chatCount: number): ReelSendPlan {
  if (chatCount > 0) return feedTicked ? 'both' : 'chats';
  return feedTicked ? 'feed' : 'none';
}

/**
 * The name `reel_sendto_failed_in` gives the conversation a take's send failed in (15.2): the DM
 * peer or the group's name, as the sheet listed it. `null` when this device no longer holds the
 * conversation or knows no name for it yet - the notice then names none, never a raw id.
 */
export function reelSendFailedName(
  conversations: Iterable<[string, Conversation]>,
  conversationId: string,
  currentUserId: string
): string | null {
  for (const [, c] of conversations) {
    if (c.id !== conversationId) continue;
    const pres = shareDestinationPresentation(c, currentUserId);
    const name = pres.displayName.trim();
    return pres.displayNameResolved && name.length > 0 ? name : null;
  }
  return null;
}

/**
 * The ONE notice a reel send failure gets (15.2): a send refused on its own names its conversation;
 * a verdict on the take is said once for the take - its conversation when it reached one, how many
 * when several, "the conversations you chose" when this device no longer knows them. `form` is for
 * the log line.
 */
export function reelSendFailedNotice(
  conversations: Iterable<[string, Conversation]>,
  failure: ReelSendFailure,
  currentUserId: string
): { text: string; form: 'named' | 'unnamed' | 'count' | 'unknown' } {
  const ids = failure.kind === 'send' ? [failure.conversationId] : failure.conversationIds;
  if (ids.length > 1)
    return { text: m.reel_sendto_failed_in_many({ count: ids.length }), form: 'count' };
  if (ids.length === 0) return { text: m.reel_sendto_failed_in_chosen(), form: 'unknown' };
  const name = reelSendFailedName([...conversations], ids[0], currentUserId);
  return name === null
    ? { text: m.reel_sendto_failed_in_unnamed(), form: 'unnamed' }
    : { text: m.reel_sendto_failed_in({ name }), form: 'named' };
}
