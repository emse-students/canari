import { globalConvs, globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { postNotifStore } from '$lib/stores/postNotifStore.svelte';
import { adminQueueCounts } from '$lib/admin/adminQueueCounts.svelte';
import { isChannelConversationId } from '$lib/utils/chat/channelCrypto';
import { totalUnreadMessages } from '$lib/utils/unreadTotal';
import { mailInboxUnread, mailInboxKnown } from '$lib/mail/mailClient.svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import { untrack } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { NO_BADGE, badgeFor, type PlaceBadge } from './placeSeenState';
import { observePlace, seenBaseline } from './placeSeen.svelte';

/** The tabs that can be looked at while their unread items stay: what the yellow dot applies to. */
export const SEEN_PLACES = ['chat', 'communities', 'mail'] as const;

/**
 * A seen-able tab's unread total, and whether it is the real one yet. `known` is false while the
 * counts are not the real ones: a restored conversation row starts at 0 and gets its derived count
 * when the restore publishes it (`unreadCountsPublished`, set once the restore and its replay ran
 * to the end), and a mailbox's count waits on its folders. An observation made before then must
 * not be taken for "everything was read". Durable state, never a timer.
 */
function seenPlaceUnread(placeId: string): { total: number; known: boolean } {
  if (placeId === 'mail') return { total: mailInboxUnread(), known: mailInboxKnown() };
  const wantChannel = placeId === 'communities';
  const total = totalUnreadMessages(
    globalConvs.conversations.values(),
    (conversation) => isChannelConversationId(conversation.id ?? '') === wantChannel
  );
  return { total, known: globalConvs.unreadCountsPublished };
}

/**
 * What a place of the bar shows: `none`, `seen` (yellow dot: unread items remain but nothing
 * arrived since the reader last looked at the tab) or `new` (red, with its count). For the three
 * seen-able tabs the red count is what is NEW since the visit, not the total (owner, 2026-12-08).
 *
 * Shared by every bar that draws it (`BottomNav`, `AppSidebar`, the native iOS `NativeTabBar`), so a
 * dot cannot differ between them. The place you are on carries none: you are already looking at it.
 *
 * `chat` and `communities` each carry the unread messages belonging to that place (a salon message
 * cannot light up Discussions). `dashboard` carries what is NEW in the admin queues
 * (`adminQueueCounts.news`, owner 2026-11-18 and 2026-12-01); `mail` the school inbox's unread count
 * (D10), 0 while the tab is hidden.
 */
export function placeBadge(placeId: string, isActive: boolean): PlaceBadge {
  if (isActive || !globalSession.isLoggedIn) return NO_BADGE;
  if (placeId === 'chat' || placeId === 'communities' || placeId === 'mail') {
    return badgeFor(seenPlaceUnread(placeId).total, seenBaseline(placeId));
  }
  let count = 0;
  if (placeId === 'notifications') count = postNotifStore.unread;
  else if (placeId === 'dashboard') count = adminQueueCounts.news;
  return count > 0 ? { kind: 'new', count } : NO_BADGE;
}

/**
 * Records, for each seen-able tab, what the reader has accounted for. Called ONCE from the root
 * layout (inside a component): the baseline it keeps is what turns a tab's red badge yellow.
 */
export function watchPlaceSeen(activePlaceId: () => string | null): void {
  $effect(() => {
    const userId = currentUserId();
    const active = activePlaceId();
    if (!userId || !globalSession.isLoggedIn) return;
    for (const placeId of SEEN_PLACES) {
      const { total, known } = seenPlaceUnread(placeId);
      untrack(() => observePlace(userId, placeId, total, placeId === active, known));
    }
  });
}

/**
 * The accessible name of a place's dot: the count for a red one (what is new), "already seen" for a
 * yellow one (the unread items the reader has looked at but not read).
 */
export function placeBadgeLabel(placeId: string, badge: PlaceBadge): string {
  if (badge.kind === 'seen') return m.nav_place_seen_label({ count: badge.count });
  if (placeId === 'dashboard') return m.admin_hub_pending_count({ count: badge.count });
  if (placeId === 'notifications')
    return m.dashboard_unread_notifications_label({ count: badge.count });
  if (placeId === 'mail') return m.mail_unread_count_label({ count: badge.count });
  return m.chat_unread_messages_label({ count: badge.count });
}
