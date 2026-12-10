/**
 * THE SALONS THE HOME "DISCUSSIONS" CARD MAY LIST BESIDE THE CONVERSATIONS (owner, 2026-12-05:
 * *"ca pourrait etre bien aussi d'avoir les salons recents, pas que les discussions"*).
 *
 * One list, ONE order: a salon row is a conversation row of the same map (`channel_<uuid>`), so it
 * is ordered by `compareConversationRecency` with the conversations, never by a rule of its own.
 * What is listed, and why each exclusion exists (charter, principle 3: your attention is not for
 * sale):
 *  - a salon of a community this account belongs to and may READ: the row exists in the map only
 *    for those (an unjoined private salon gets no conversation), and the sidebar must still name it;
 *  - NOT a muted salon: busy salons the member silenced must never drown the personal conversations;
 *  - NOT a salon with no activity (`conversationHasActivity`): an empty salon is not news;
 *  - nothing is read or decrypted here: the time is the server's newest-row time
 *    (`serverLastMessageAt`, `salonUnread.applySalonLastActivity`) or the rows this device already
 *    holds, and the preview is a row already decrypted in memory or the stored copy of the last page (`storedSalonPreview.ts`).
 */
import type { Conversation } from '$lib/types';
import type { ChannelSidebarWorkspace } from '$lib/composables/useChannelWorkspaces.svelte';
import { conversationHasActivity } from '$lib/utils/chat/conversations';
import { isChannelConversationId } from '$lib/utils/chat/rawId';

/** One salon to draw in the card: its conversation and the community it belongs to. */
export interface RecentSalonRow {
  /** The map key, `channel_<uuid>` - also what opens the salon. */
  key: string;
  conv: Conversation;
  salonName: string;
  communityName: string;
  /** Seeds the community avatar's placeholder (the workspace's own seed). */
  communityAvatarSeed: string;
  communityImageMediaId: string | null;
}

/**
 * The salons of `conversations` worth a row, unordered (the caller orders them with the
 * conversations).
 *
 * @param isMuted whether the member silenced this salon (`isSalonMuted`); a muted COMMUNITY is not a
 *   thing the client holds, only salons are, so a community muted as a whole is every one of its
 *   salons muted.
 */
export function recentSalonRows(
  conversations: Iterable<[string, Conversation]>,
  workspaces: readonly ChannelSidebarWorkspace[],
  isMuted: (conversationId: string) => boolean
): RecentSalonRow[] {
  const home = new Map<string, { workspace: ChannelSidebarWorkspace; name: string }>();
  for (const workspace of workspaces) {
    for (const channel of workspace.channels) {
      // `hasAccess === false` is a private salon the viewer only SEES: nothing of it is theirs to list.
      if (channel.hasAccess === false) continue;
      home.set(channel.id, { workspace, name: channel.name });
    }
  }
  const rows: RecentSalonRow[] = [];
  for (const [key, conv] of conversations) {
    if (!isChannelConversationId(key)) continue;
    const owner = home.get(key);
    if (!owner || conv.lifecycle !== 'active') continue;
    if (isMuted(key) || !conversationHasActivity(conv)) continue;
    rows.push({
      key,
      conv,
      salonName: owner.name,
      communityName: owner.workspace.name,
      communityAvatarSeed: owner.workspace.avatarUserId,
      communityImageMediaId: owner.workspace.imageMediaId ?? null,
    });
  }
  return rows;
}
