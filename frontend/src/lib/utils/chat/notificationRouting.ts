import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { notifNav } from '$lib/stores/notifNav.svelte';
import { isChannelConversationId } from './channelCrypto';

/**
 * The app route that can display a given chat-notification target. DMs and groups live under
 * `/chat`; community channels (`channel_<uuid>`) live under `/communities`. A channel deep-link
 * opened on `/chat` would land on the wrong view, so notification handling routes by target type.
 */
export function chatDeepLinkRoute(conversationId: string): '/chat' | '/communities' {
  return isChannelConversationId(conversationId) ? '/communities' : '/chat';
}

/**
 * Whether an already-selected conversation belongs to the route mode being entered.
 *
 * `/chat` and `/communities` are separate route components, so moving between them remounts the
 * chat page and its mode switch clears the selection carried by the global stores. A selection
 * that already matches the incoming mode was published by a deep link that navigated us here
 * (invite card, invite link, channel notification) and must survive; anything else is the
 * previous tab's thread and must not leak across.
 */
export function selectionBelongsToRoute(
  conversationId: string | null | undefined,
  mode: 'chat' | 'communities'
): boolean {
  if (!conversationId) return false;
  return chatDeepLinkRoute(conversationId) === (mode === 'communities' ? '/communities' : '/chat');
}

/**
 * What the landing must do when its target could not be selected.
 *
 * - `refresh`: a channel the sidebar has never loaded - a just-accepted invitation is never in it.
 * - `wait`: legitimately not there YET; the map is still filling and the effect re-runs on it.
 * - `abandon`: it is not coming, so release the target instead of holding the selection watchdog
 *   off a conversation that will never appear.
 *
 * A CHANNEL WAITS FOR A COMMUNITY LOAD ALREADY IN FLIGHT. On a killed start the post-login load is
 * running when the tap's target arrives; asking for a refresh then got `refreshRan: false` back at
 * once, re-armed, and asked again on the next mutation of the map - so `refreshing communities`
 * printed twice for one tap (Mi 9T, 2026-10-01), for a load that was going to bring the target
 * anyway. The in-flight load settling is what re-runs the landing.
 */
export function landingRecovery(input: {
  isChannel: boolean;
  alreadyRefreshed: boolean;
  conversationSourcesSettled: boolean;
  /** Whether a community load is running right now (`isLoadingWorkspaces`). */
  workspacesLoading: boolean;
}): 'refresh' | 'wait' | 'abandon' {
  if (input.isChannel) {
    return input.alreadyRefreshed || input.workspacesLoading ? 'wait' : 'refresh';
  }
  // A DM or group appears from more than one place, and the IndexedDB restore is merely the FIRST:
  // the FCM cache injection that follows it is the ONLY way a first message from a new
  // correspondent becomes a conversation. Reading the restore alone said "settled" while that
  // injection was still pending, so a tap on a first-contact notification abandoned its target
  // milliseconds before the target existed. Absent from a map no source is still filling is the
  // only form of "this device does not have it" that is true.
  return input.conversationSourcesSettled ? 'abandon' : 'wait';
}

/**
 * What the landing may do THIS PASS, before it goes looking for its target.
 *
 * - `route`: the page that can display the target is not the one on screen, so ask for it.
 * - `await-arrival`: that route was already asked for and has not landed yet. **Do nothing.**
 * - `select`: this page IS the target's page, so the target may now be opened.
 *
 * `await-arrival` IS THE WHOLE POINT, and it exists because of the Back button. Selecting pushes a
 * history overlay entry, and the root layout's `beforeNavigate` DRAINS the overlay stack - so a
 * landing that selects while its own navigation is still in flight has that navigation destroy the
 * entry it just created. The `pushState` survives as a ghost, and Back walks the ghost chain out of
 * the app instead of stepping back through it.
 *
 * MEASURED ON AN ANDROID HANDSET, 2026-09-21. From `/posts`, app in the foreground, one Back press
 * after the landing left the app; the SAME conversation reached by hand gave conversation -> list ->
 * posts -> exit, all three levels present. The route push was never the missing part - the log for
 * the failing run carries `[notifNav] routing to /chat`.
 */
export function landingStep(input: {
  arrived: boolean;
  routeAlreadyRequested: boolean;
}): 'route' | 'await-arrival' | 'select' {
  if (input.arrived) return 'select';
  return input.routeAlreadyRequested ? 'await-arrival' : 'route';
}

/**
 * What the landing must do once the community refetch it asked for has settled.
 *
 * A refetch that never ran (one was already in flight) has to be retried, or a join racing the
 * startup load waits forever for a refresh nobody performed. A refetch that ran and FAILED is the
 * same case: the list the target would have been in was never fetched, so it proves nothing about
 * the target and abandoning would lose a legitimate channel to one dropped request.
 */
export function landingAfterRefresh(input: {
  refreshRan: boolean;
  targetLoaded: boolean;
  refreshFailed?: boolean;
}): 'retry' | 'wait' | 'abandon' {
  if (!input.refreshRan) return 'retry';
  if (input.targetLoaded) return 'wait';
  return input.refreshFailed ? 'retry' : 'abandon';
}

/**
 * Opens the community channel behind an invitation (the DM card's "Rejoindre la communauté", or an
 * accepted invite link).
 *
 * The target is a channel, so it lives under `/communities`: routing to `/chat` lands on a view
 * that structurally cannot show it, which is what made the button look inert. Selection itself is
 * left to the pending-target effect, which refreshes the sidebar when it does not yet know the
 * channel - a just-accepted invitation is never in the loaded list.
 */
export async function openInvitedChannel(channelId: string): Promise<void> {
  if (!channelId) return;
  await openChannelConversation(`channel_${channelId}`);
}

/**
 * Opens a salon by its conversation id (`channel_<uuid>`) from a page outside the communities tab:
 * the landing is published, then the route that shows it is reached (the universal search, an
 * invitation).
 */
export async function openChannelConversation(channelConversationId: string): Promise<void> {
  notifNav.navigate(channelConversationId, 'tap');
  await goto(resolve(chatDeepLinkRoute(channelConversationId)));
}
