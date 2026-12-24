import { Log } from '$lib/utils/Log';

/**
 * THE PAGE'S SIDE OF ANDROID'S MAIL WATCH SERVICE (docs/wiki/mail-client-transport.md#as-built---lot-4).
 *
 * OFF SCREEN, ONLY THE NATIVE WATCHER WATCHES. A backgrounded Android process loses its network unless
 * it holds a foreground service (measured for calls on the Mi 9T, 2026-10-20), and a paused WebView
 * defers the page's large IPC answers (a page watch hung on its delta until the app came back,
 * 1.8.4-alpha.6). So while the account's "Notifications de nouveaux mails" switch is on and its
 * password remembered, the page seals a copy (`arm`) and hands the watch to the native watcher
 * (`native`), which `MailWatchService.kt` runs under a foreground service with the persistent
 * notification Android requires (the Thunderbird / K-9 model, owner 2026-11-27), page or no page.
 * With nothing sealed the page's own watcher (`mail/mailWatcher.ts`) runs on screen only.
 *
 * The bridge is `window.canariMail` (`MailWatchBridge.kt`), a WEB MESSAGE LISTENER rather than a
 * JavaScript interface: Android delivers a message only from the app's own origin in the TOP frame,
 * so no frame inside the page (a mail's sandbox) can drive it. Each message is one JSON `op`:
 * - `notify` - post ONE new-mail notification natively: its tap is a deep link
 *   (`fr.emse.canari://mail/<conversation>`), which the plugin's notifications cannot carry;
 * - `summary` - post the ONE notice that stands for a flood of new mails;
 * - `page` - a new document: the page before it is gone (lot 4b: an armed native watch runs on);
 * - `native` - the page armed the copy: the native watcher owns the watch from now (after that arm,
 *   on the native op queue);
 * - `view` - whether the Mail tab is shown: the native watcher posts nothing while it is, on screen;
 * - `claim` - the page's ON-SCREEN watcher (nothing armed) is about to run: any native run stops,
 *   JOINED, then `handed` carrying the claim's own id;
 * - `arm` - seal the password for the native watcher (lot 4b): sent only with "remember" ticked AND
 *   the switch on;
 * - `forget` - EVERY forget path: the sealed copy erased AND every native run stopped and joined, as
 *   one native op (`NativeMailWatcher.forget`) - sent whatever the page believes is running;
 * - `release` - the page's watcher stopped: a push check may read the delta again;
 * - `watch-settings` - open the system settings of the watch's own notification channel.
 *
 * Outcomes come back as ONE DOM event, {@link NATIVE_MAIL_EVENT}: `started` (`code` `native`),
 * `failed` (with a `code`, logged only: the native side resumes a sealed watch nobody runs at the next
 * return on screen, from durable state), `stopped` (the service left on its own), `handed`
 * and `armed` (`ok` / `failed`).
 */

/** The DOM event `MailWatchBridge.emit` dispatches. Its twin is `MailWatchBridge.EVENT` in Kotlin. */
export const NATIVE_MAIL_EVENT = 'canari:mail-native';

/** One new-mail notification, as the native builder posts it. Mirrors `MailNotice.kt`. */
export interface AndroidMailNotice {
  /** The message's Zimbra item id: the notification's id under the mail tag, so a repost replaces. */
  itemId: number;
  /** The sender's name or address. */
  title: string;
  /** The subject. */
  body: string;
  /** What the lock screen shows when the reader hides sensitive content (the OS setting). */
  publicTitle: string;
  /** The app link a tap opens: `fr.emse.canari://mail/<conversation>`. */
  link: string;
  /**
   * The Canari member who sent it, ONLY when this page already holds that answer (D13: a notice never
   * asks): the large icon is their mirrored face. Absent for everyone else.
   */
  memberId?: string;
}

/** One new-mail summary (more than `MAX_SINGLE_NOTICES` at once). Mirrors `MailSummary.kt`. */
export interface AndroidMailSummary {
  count: number;
  title: string;
  body: string;
  publicTitle: string;
  link: string;
}

/** What `MainActivity` registers as `window.canariMail`: a web message port, one JSON op each. */
interface CanariMailBridge {
  postMessage(message: string): void;
}

/** The bridge, or `null` off Android (or in a build that registers none). */
function androidMailBridge(): CanariMailBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { canariMail?: CanariMailBridge }).canariMail;
  return bridge && typeof bridge.postMessage === 'function' ? bridge : null;
}

/** Sends one op; `false` when there is no bridge. */
function send(op: string, payload: Record<string, unknown>): boolean {
  const bridge = androidMailBridge();
  if (!bridge) return false;
  bridge.postMessage(JSON.stringify({ op, ...payload }));
  return true;
}

/** A new document: the page before it is gone - an armed native watch runs on, an unarmed one ends. */
export function announceAndroidPageReplaced(): void {
  if (send('page', {})) Log.d('MAIL-WATCH', 'told the service a new document starts');
}

/**
 * The page armed the sealed copy (sent AFTER its `arm`, and after its own on-screen run stopped): the
 * native watcher owns the watch from now, page or no page. Idempotent on the native side.
 */
export function handAndroidMailWatchToNative(): void {
  if (send('native', {})) {
    Log.i('MAIL-WATCH', 'the watch is handed to the native watcher');
    return;
  }
  Log.w('MAIL-WATCH', 'ERROR: no window.canariMail - the native watcher cannot take the watch');
}

/** What THIS document last said of its Mail tab, `null` before it said anything. */
let mailTabSaid: boolean | null = null;

/**
 * Tells the native watcher whether the Mail tab is shown: with the app on screen it posts nothing
 * then, the page's own rule (`notifyUnlessOnScreen`). The Mail route says it as it mounts and goes.
 */
export function showAndroidMailTab(shown: boolean): void {
  mailTabSaid = shown;
  if (send('view', { mailTab: shown })) Log.d('MAIL-WATCH', `the Mail tab is shown: ${shown}`);
}

/**
 * A new document: what the document before it said of its Mail tab is not this one's - said `false`
 * unless this document's Mail route already spoke.
 */
export function announceAndroidMailTab(): void {
  if (mailTabSaid === null) showAndroidMailTab(false);
}

let lastClaimId = 0;

/**
 * The page's watcher is about to run: resolves once the native run is STOPPED AND JOINED - the
 * `handed` answer to THIS claim (its id: an earlier claim's answer resolves nothing) - so the two
 * never write the cursor or notify at once. Resolves at once with no bridge (nothing native can run
 * then); REJECTS when the claim could not be sent, or when the native side answers `claim-failed`
 * for it (its claim threw, and no run was joined): the caller must not start a second writer. The
 * native side always answers a claim it received, `handed` or `claim-failed`: no timer here.
 */
export function claimAndroidMailWatch(): Promise<void> {
  if (typeof window === 'undefined' || !androidMailBridge()) return Promise.resolve();
  const id = `claim-${++lastClaimId}`;
  return new Promise((resolveIt, rejectIt) => {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ kind?: string; code?: string }>).detail;
      if (detail?.code !== id || (detail.kind !== 'handed' && detail.kind !== 'claim-failed'))
        return;
      window.removeEventListener(NATIVE_MAIL_EVENT, onEvent);
      if (detail.kind === 'claim-failed') {
        rejectIt(new Error('the native side could not hand the watch over'));
        return;
      }
      Log.d('MAIL-WATCH', 'the native watch is handed to the page');
      resolveIt();
    };
    window.addEventListener(NATIVE_MAIL_EVENT, onEvent);
    try {
      send('claim', { id });
    } catch (err) {
      window.removeEventListener(NATIVE_MAIL_EVENT, onEvent);
      rejectIt(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/** Seals `password` for the native watcher (lot 4b). Never logged. `false` with no bridge. */
export function armAndroidMailWatch(userId: string, account: string, password: string): boolean {
  if (send('arm', { userId, account, password })) {
    Log.i('MAIL-WATCH', 'the native watcher is armed with the remembered password');
    return true;
  }
  Log.w('MAIL-WATCH', 'ERROR: no window.canariMail - the native watcher cannot be armed');
  return false;
}

/**
 * Forgets the native watcher's sealed copy - `userId`'s, or every copy with `null` - erased AND every
 * native run it concerns stopped and joined, then (`alsoCursor`) the account's cursor, in ONE native
 * op ordered after any `arm` sent before it. ALWAYS sent when there is a bridge - the page cannot know
 * whether a native run is going (review B1 of #4213). `false` with no bridge.
 */
export function forgetAndroidMailWatch(userId: string | null, alsoCursor = false): boolean {
  if (!send('forget', { userId: userId ?? '', alsoCursor })) return false;
  Log.i(
    'MAIL-WATCH',
    `the native watcher is told to forget${alsoCursor ? ', the cursor too' : ''}`
  );
  return true;
}

/** The page's watcher stopped: the native side may let a push check read the delta again. */
export function releaseAndroidMailWatch(): void {
  if (send('release', {})) Log.d('MAIL-WATCH', 'the page let the watch go');
}

/**
 * Opens the system settings of the watch's own notification channel ("Receiving mail"), where the
 * reader can hide it. The service keeps running whatever they choose. `false` with no bridge.
 */
export function openAndroidMailWatchChannelSettings(): boolean {
  if (send('watch-settings', {})) {
    Log.i('MAIL-WATCH', 'the watch channel settings are asked for');
    return true;
  }
  Log.w('MAIL-WATCH', 'ERROR: no window.canariMail - the watch channel settings cannot open');
  return false;
}

/** Posts one notice natively. `false` when there is no bridge. */
export function postAndroidMailNotice(notice: AndroidMailNotice): boolean {
  if (send('notify', { ...notice })) return true;
  Log.w('MAIL-WATCH', `ERROR: no window.canariMail - item ${notice.itemId} not notified`);
  return false;
}

/** Posts the summary of a flood natively. `false` when there is no bridge. */
export function postAndroidMailSummary(summary: AndroidMailSummary): boolean {
  if (send('summary', { ...summary })) return true;
  Log.w(
    'MAIL-WATCH',
    `ERROR: no window.canariMail - the summary of ${summary.count} mails not posted`
  );
  return false;
}
