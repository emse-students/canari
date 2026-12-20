import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import {
  isPermissionGranted,
  removeActive,
  requestPermission,
} from '@tauri-apps/plugin-notification';
import { postAndroidMailNotice, postAndroidMailSummary } from '$lib/mobile/androidMailWatch';
import { mailAppLink } from '$lib/mobile/deepLinkRoutes';
import { m } from '$lib/paraglide/messages';
import { isAndroidTauriRuntime } from '$lib/utils/appVersion';
import { avatarUrl } from '$lib/utils/avatarUrl';
import { internalPath } from '$lib/utils/internalPath';
import { Log } from '$lib/utils/Log';
import { stableNotifId } from '$lib/utils/stableNotifId';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { canariSenderOf } from './mailSenderFaces.svelte';
import type { MailNoticePlan } from './mailShownRules';
import { itemNumber } from './mailWatchCursor';
import type { NewMail } from './mailWatcher';

/**
 * ONE NOTIFICATION PER NEW MAIL, ON EVERY PLATFORM (docs/wiki/mail-client-transport.md#as-built---lot-4).
 *
 * What it shows is the sender and the subject - never the body - in Paraglide words. WHAT THE LOCK
 * SCREEN SHOWS IS THE READER'S OWN SYSTEM SETTING, exactly as for a chat message: Canari has no
 * in-app "hide the content" switch, and a chat notification follows the OS's "hide sensitive
 * content" (Android) and "Show Previews" (iOS). A mail notice does the same, and on Android it also
 * carries a PUBLIC version ("Nouveau mail", no sender, no subject) for the OS to show in its place.
 *
 * - Android: the native builder (`MailWatchBridge.kt`), whose tap is the app link
 *   `fr.emse.canari://mail/<conversation>` - the plugin's tap opens the app onto nothing (see
 *   `useNotifications.svelte.ts`), so it is not a second path here.
 * - iOS and the desktop: the notification plugin, as for a chat message. Its tap opens the app; it
 *   cannot carry the conversation (the same limit the chat banners of these platforms have).
 * - The web: the browser's `Notification`, whose click opens the conversation.
 */

/** What one notification says and where its tap leads. */
export interface MailNotice {
  itemId: number;
  /** The sender's name, else its address, else "Expéditeur inconnu". */
  title: string;
  /** The subject, else "(sans objet)". */
  body: string;
  /** The lock screen's text when the reader hides sensitive content. */
  publicTitle: string;
  /** The app route a tap opens. */
  route: string;
  /** The app link a tap opens on Android. */
  link: string;
  /**
   * The Canari member who sent it, when this page ALREADY knows the sender's school address is one
   * (D13: never asked for a notice), for the web banner's icon; `null` otherwise.
   */
  senderMember: string | null;
}

/** The notice of `mail`, or `null` for an item id outside this mailbox's numbering (never shown). */
export function mailNotice(mail: NewMail): MailNotice | null {
  const itemId = itemNumber(mail.id);
  if (itemId === null) return null;
  const sender = mail.from?.name?.trim() || mail.from?.address?.trim() || m.mail_sender_unknown();
  const subject = mail.subject.trim() || m.mail_no_subject();
  return {
    itemId,
    title: sender,
    body: subject,
    publicTitle: m.mail_notif_public_title(),
    route: mail.conversationId ? `/mail/${encodeURIComponent(mail.conversationId)}` : '/mail',
    link: mailAppLink(mail.conversationId),
    senderMember: canariSenderOf(mail.from?.address) || null,
  };
}

/**
 * Whether this device lets Canari notify, ASKING when it has not been asked yet - called from the
 * gesture that turns the switch on, never from the watcher.
 */
export async function askMailNotificationPermission(): Promise<boolean> {
  try {
    if (isTauriRuntime()) {
      if (await isPermissionGranted()) return true;
      return (await requestPermission()) === 'granted';
    }
    if (typeof Notification === 'undefined') return false;
    if (Notification.permission === 'granted') return true;
    if (Notification.permission === 'denied') return false;
    return (await Notification.requestPermission()) === 'granted';
  } catch (err) {
    Log.w('MAIL-WATCH', `ERROR: the notification permission could not be read (${String(err)})`);
    return false;
  }
}

/**
 * How many new mails one read notifies one by one. Beyond it (a mailbox opened after a week away, a
 * list that floods it) ONE summary says how many: a shade of forty notices is noise, never service
 * (charter principle 3).
 */
export const MAX_SINGLE_NOTICES = 5;

/** The summary notice of `count` new mails: it opens the inbox. */
function mailSummaryNotice(count: number): MailNotice {
  return {
    itemId: 0,
    title: m.mail_notif_summary_title({ count }),
    body: m.mail_notif_summary_body(),
    publicTitle: m.mail_notif_public_title(),
    route: '/mail',
    link: mailAppLink(null),
    senderMember: null,
  };
}

/**
 * Forgets what a tap on this document's mail notices opens (web, desktop, iOS: the page's own
 * notices), when the mail client ends - a Canari sign-out or an account switch - so a notice of the
 * account that left never opens the next one's Mail tab. Android's are native, taken down by its
 * sign-out (`clearAccountNotifications`). Never throws.
 */
export async function forgetMailNoticeTaps(): Promise<void> {
  if (isAndroidTauriRuntime()) return;
  try {
    const { globalNotifs } = await import('$lib/stores/globalChatSingleton.svelte');
    globalNotifs.forgetNotificationTaps();
  } catch (err) {
    Log.w('MAIL-WATCH', `ERROR: the mail notices' taps were not forgotten (${String(err)})`);
  }
}

/** The plan of `notices` (`MailNoticePlan`): the ONE place that decides single notices or a flood. */
function planOf(notices: readonly MailNotice[]): MailNoticePlan {
  return {
    kind: notices.length > MAX_SINGLE_NOTICES ? 'flood' : 'single',
    ids: notices.map((n) => n.itemId),
  };
}

/**
 * Posts the notifications of one read for the Canari account `userId` (whose ids they are posted
 * under). Never throws: each failure is logged on its own.
 *
 * @param list awaited BEFORE any notice is posted, with what is about to be posted - the iOS list of
 * the notices shown writes their ids first, so a page killed between the two leaves an id whose
 * take-down is a no-op, never a notice nothing will take down (`mailShownNotices.ts`). Not called
 * when the notification permission is not granted: nothing would be posted, so nothing is listed.
 */
export async function postMailNotices(
  userId: string,
  fresh: readonly NewMail[],
  list?: (plan: MailNoticePlan) => Promise<void>
): Promise<void> {
  // The WEB banner carries the sender's face (an icon URL) ONLY from an answer this page already
  // holds - a sender the inbox or a conversation has drawn. A new mail asks the server NOTHING
  // (D13, charter principle 1): the watcher runs whether or not the Mail tab is on screen, and a
  // lookup per arrival would tell the server who writes to the mailbox as each mail lands.
  const notices = fresh.map(mailNotice).filter((n): n is MailNotice => n !== null);
  if (notices.length === 0) return;
  const plan = planOf(notices);
  if (list) {
    if (!(await noticesAllowed())) {
      Log.i(
        'MAIL-WATCH',
        `${notices.length} new mail(s) - notifications are not allowed, nothing listed nor posted`
      );
      return;
    }
    await list(plan);
  }
  if (plan.kind === 'flood') {
    Log.i('MAIL-WATCH', `${notices.length} new mails - one summary notice`);
    try {
      await postSummary(userId, mailSummaryNotice(notices.length), notices.length);
    } catch (err) {
      Log.w(
        'MAIL-WATCH',
        `ERROR: the summary of ${notices.length} mails was not posted (${String(err)})`
      );
    }
    return;
  }
  Log.i('MAIL-WATCH', `${notices.length} new mail notification(s) to post`);
  for (const notice of notices) {
    try {
      await postOne(userId, notice);
    } catch (err) {
      Log.w('MAIL-WATCH', `ERROR: item ${notice.itemId} was not notified (${String(err)})`);
    }
  }
}

/** Whether the plugin may post (Tauri): read before anything is listed. A failed read is "no", said. */
async function noticesAllowed(): Promise<boolean> {
  try {
    return await isPermissionGranted();
  } catch (err) {
    Log.w('MAIL-WATCH', `ERROR: the notification permission could not be read (${String(err)})`);
    return false;
  }
}

/**
 * The plugin id of the notice of the mail `itemId` of the Canari account `userId` (iOS, desktop): its
 * request identifier on iOS. NAMESPACED BY ACCOUNT: Zimbra numbers items per mailbox, so two accounts
 * on one device can hold the same item id, and a take-down for one must never name the other's.
 */
function mailNoticeNotifId(userId: string, itemId: number): number {
  return stableNotifId(`mail:${userId}:${itemId}`);
}

/** The plugin id of `userId`'s ONE flood notice: a second flood replaces the first, never stacks. */
function mailFloodNotifId(userId: string): number {
  return stableNotifId(`mail:${userId}:summary`);
}

/**
 * Takes down, on iOS, `userId`'s notices of the mails `itemIds` and - with `flood` - its flood notice:
 * the plugin's `removeActive`, by the very ids {@link postMailNotices} posted them under (the plugin's
 * request identifier on iOS is the id in decimal). NEVER CALLED EMPTY: on iOS an empty list removes
 * nothing (only an argument it cannot parse removes everything), but on Android the plugin reads an
 * empty list as "cancel everything" (docs/wiki/notice-seen.md), and one guard holds for both. Returns
 * whether the removal was done; a failure is said and leaves the notices (and their ids listed).
 */
export async function takeDownMailNotices(
  userId: string,
  itemIds: readonly number[],
  flood: boolean
): Promise<boolean> {
  const ids = itemIds.map((id) => ({ id: mailNoticeNotifId(userId, id) }));
  if (flood) ids.push({ id: mailFloodNotifId(userId) });
  if (ids.length === 0) return false;
  try {
    await removeActive(ids);
    Log.d(
      'MAIL-WATCH',
      `${itemIds.length} mail notice(s)${flood ? ' and the flood notice' : ''} taken down`
    );
    return true;
  } catch (err) {
    Log.w('MAIL-WATCH', `ERROR: ${ids.length} mail notice(s) were not taken down (${String(err)})`);
    return false;
  }
}

async function postOne(userId: string, notice: MailNotice): Promise<void> {
  if (isAndroidTauriRuntime()) {
    postAndroidMailNotice({
      itemId: notice.itemId,
      title: notice.title,
      body: notice.body,
      publicTitle: notice.publicTitle,
      link: notice.link,
      ...(notice.senderMember ? { memberId: notice.senderMember } : {}),
    });
    return;
  }
  // The banner of the web, a desktop and an iPhone carries no app-owned header that says "mail": its
  // title is the only place that can, or a mail reads as a chat message from the sender. Android's
  // native builder draws its own "Mail" header, so it keeps the bare sender above.
  await raise(
    notice,
    m.mail_notif_title({ sender: notice.title }),
    mailNoticeNotifId(userId, notice.itemId),
    `canari-mail-${notice.itemId}`
  );
}

async function postSummary(userId: string, notice: MailNotice, count: number): Promise<void> {
  if (isAndroidTauriRuntime()) {
    postAndroidMailSummary({
      count,
      title: notice.title,
      body: notice.body,
      publicTitle: notice.publicTitle,
      link: notice.link,
    });
    return;
  }
  // One id for every summary: a second flood REPLACES the first summary, never stacks a second.
  await raise(notice, notice.title, mailFloodNotifId(userId), 'canari-mail-summary');
}

/** The web, a desktop and an iPhone: the app's ONE banner builder raises it (`useNotifications`). */
async function raise(
  notice: MailNotice,
  title: string,
  notifId: number,
  tag: string
): Promise<void> {
  const { globalNotifs } = await import('$lib/stores/globalChatSingleton.svelte');
  const raised = await globalNotifs.sendMailNotification({
    notifId,
    tag,
    title,
    body: notice.body,
    icon: notice.senderMember ? avatarUrl(notice.senderMember) : undefined,
    faceMember: notice.senderMember ?? undefined,
    open: () => openMailRoute(notice),
  });
  if (!raised) Log.i('MAIL-WATCH', `${tag} not notified - notifications are not allowed`);
}

/** Opens the thread (or the inbox) a tapped new-mail notification names, in the Mail tab. */
function openMailRoute(notice: MailNotice): void {
  Log.d('MAIL-WATCH', `item ${notice.itemId} tapped - opening the Mail tab`);
  void goto(resolve(internalPath(notice.route)));
}
