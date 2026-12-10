import { playAppSound } from '$lib/utils/appSound';
import { untrack } from 'svelte';
import {
  NATIVE_MAIL_EVENT,
  announceAndroidMailTab,
  announceAndroidPageReplaced,
  armAndroidMailWatch,
  claimAndroidMailWatch,
  handAndroidMailWatchToNative,
  releaseAndroidMailWatch,
} from '$lib/mobile/androidMailWatch';
import {
  isVersionVerdictSettled,
  serverMailMode,
  serverMailModeKnown,
} from '$lib/stores/appVersionCheck.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';
import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';
import { appPathFromPathname } from '$lib/utils/internalPath';
import { Log } from '$lib/utils/Log';
import { gatewayUrl } from '$lib/utils/apiUrl';
import { mailStreamOpener, platformTransport } from './connect';
import { currentMailClient, type MailClient } from './mailClient.svelte';
import { postMailNotices } from './mailNotify';
import { mailScreenOpen } from './mailScreenOpen.svelte';
import { pageShownNotices, type ShownMailNotices } from './mailShownNotices';
import type { MailSessionState, PasswordAskReason } from './mailSession';
import { MailWatcher, type CheckOutcome, type NewMail } from './mailWatcher';
import {
  eraseNativeMailPassword,
  forgetEveryNativeMailCopy,
  platformCursorStore,
  type MailCursorStore,
} from './mailWatchCursor';
import { writeMailRefreshFlag } from './mailWatchFlag';
import { setMailCheckWanted } from '$lib/services/mailCheckSubscription';
import { forgetMailNotificationsSwitch, mailNotificationsWanted } from './mailWatchSwitch.svelte';
import { ZimbraSoapClient } from './soapClient';

/**
 * WHEN THE NEW-MAIL WATCHER RUNS, ON EACH PLATFORM (docs/wiki/mail-client-transport.md#as-built---lot-4).
 *
 * It runs while FOUR facts agree, every one of them read, never timed: the server's `mail_mode` is
 * `on` (D12), the account's address is eligible (D1), its mailbox is open (`ready`), and the account
 * turned "Notifications de nouveaux mails" on for this device (off by default). Any of them turning
 * false stops it - a mail sign-out, a Canari sign-out, a closed account (D8), the switch off, the
 * server's switch off - and a run that ends BY ITSELF (the mailbox refused it) says so, so what was
 * held for it (the Web Lock, the Android service) is released at once.
 *
 * - **Android: A BACKGROUNDED PAGE NEVER WATCHES.** Measured on 1.8.4-alpha.6: a paused WebView
 *   defers the page's large IPC answers, so a page watch that left the screen read the wait's small
 *   answer and then hung on its delta until the app came back. So the OWNER is decided by one durable
 *   fact, the sealed copy ({@link nativeOwnsWatch}): while the switch is on AND the password is
 *   remembered, the page ARMS a Keystore-sealed copy of it (`arm`) and then HANDS the watch to the
 *   NATIVE watcher (`native`, lot 4b), which runs under `MailWatchService` page or no page - at boot,
 *   after the process is killed, and while the app is open; the page runs no loop of its own then.
 *   With nothing to seal ("remember" unticked) the page watches ON SCREEN ONLY, holding no service,
 *   and the switch's hint says background alerts need "remember". That on-screen run CLAIMS the watch
 *   first (`claim`, answered once any native run is joined), so one watcher runs at a time over the
 *   one cursor. A fact READ false (the switch, the server, the mailbox ended, the password not
 *   remembered) erases the copy (`eraseNativeMailPassword`), which stops the native run.
 * - **iOS**: in the foreground it runs as anywhere; in the background iOS freezes the app, and the
 *   system's background refresh (`canari_ios.mm`, `BGAppRefreshTask`) asks the page for ONE check,
 *   when the system allows - best effort, no promise of immediacy (owner, 2026-11-27). The system is
 *   told whether to ask through ONE flag file the native side reads (`mail_watch_flag`), written only
 *   from READ facts: an unknown server answer or a client not built yet leaves it as it is.
 * - **Web and desktop**: while the app is open; nothing when it is closed. On the web ONE tab
 *   watches (a Web Lock per account), so two tabs never notify one mail twice.
 *
 * THE LIVE LIST IS THE SAME LOOP (owner, 2026-12-08): while a Mail screen is mounted and the app is on
 * screen ({@link WatchFacts.liveList}), a change the wait set reports refreshes the listed folder and
 * the counts (`MailStore.refreshAfterChange`), WITH THE SWITCH OFF TOO. With the switch off the run is
 * `live` ({@link WatchMode}): the same `MailWatcher`, its delta read and notices off, no cursor, no
 * lock, no claim. With it on, the notification run feeds the list as well. On Android the native
 * watcher owns the notification watch, so an open screen runs its own `live` wait beside it (the
 * relay's watcher share applies to both).
 *
 * The switch turned off ERASES the cursor once the watcher has stopped: turned on again, the watcher
 * takes a new baseline and announces nothing of the time it was off.
 */

/** The DOM hook the iOS background refresh calls (`canari_ios.mm`). */
const IOS_REFRESH_HOOK = '__canariMailRefresh';
/** Set, and the event below dispatched, once the hook's facts are READ - what the native side awaits. */
const IOS_REFRESH_READY = '__canariMailRefreshReady';
/** The event `canari_ios.mm`'s script awaits on a cold background launch. */
const IOS_REFRESH_READY_EVENT = 'canari:mail-refresh-ready';
/** The DOM hook the native side calls when a check's budget expired ({@link abortBackgroundRefresh}). */
const IOS_REFRESH_ABORT_HOOK = '__canariMailRefreshAbort';
/**
 * The set of ask tokens whose budget ended BEFORE their check began, shared with `canari_ios.mm`: the
 * native expiry writes a token here itself while this module is not loaded yet (a cold launch whose
 * ask still awaits the hook's readiness), and {@link abortBackgroundRefresh} writes it otherwise.
 */
const IOS_REFRESH_EXPIRED = '__canariMailExpired';

/**
 * What the background refresh is answered: the check's outcome; `off` when it should not run;
 * `watching` when the waiting loop runs (on screen, the loop is the watch - nothing was read for this
 * wake, so the native side reports no new data); `expired` when the budget of the ask ended before
 * its check began (nothing was read).
 */
export type BackgroundRefreshAnswer = CheckOutcome | 'off' | 'watching' | 'expired';

/** The facts the run depends on, read reactively. */
export interface WatchFacts {
  client: MailClient | null;
  mailOn: boolean;
  /** Whether {@link mailOn} is a READ answer of the server rather than its default. */
  mailKnown: boolean;
  /**
   * Whether this process's first version check has SETTLED (`isVersionVerdictSettled`): with
   * {@link mailKnown} still false, it settled WITHOUT an answer (`/api/version` unreachable, or
   * offline) - an answer, not a timer.
   */
  versionSettled: boolean;
  wanted: boolean;
  /**
   * Whether the LIVE LIST wants the watch: a Mail screen is mounted and the app is on screen. The
   * open list refreshes from the wait set's changes whether or not the notification switch is on.
   */
  liveList: boolean;
  state: MailSessionState['kind'];
  /** Why the password is asked for while {@link state} is `needs_password`; `null` otherwise. */
  passwordReason: PasswordAskReason | null;
  eligible: boolean;
  /** Whether the open mailbox's password is remembered ("remember" ticked): `false` unless `ready`. */
  remembered: boolean;
  /**
   * Whether a Canari account is signed in on this device. READ at once at launch (`currentUserId`
   * is filled from storage before any page code runs), so its absence is a fact, never a wait.
   */
  signedIn: boolean;
  /**
   * Whether the page's WAITING loop may run: always, except off screen on a phone. On iOS the system's
   * background refresh asks for ONE check there (`backgroundRefresh`), and a loop holding a wait set
   * open from a frozen app is work the system will kill, not a watch. On Android a backgrounded page's
   * large IPC answers wait for the app to come back (1.8.4-alpha.6): off screen only the NATIVE
   * watcher watches ({@link nativeOwnsWatch}).
   */
  loopAllowed: boolean;
}

/**
 * What the page's run is FOR. `watch`: the notification watch (the switch is on and the page owns
 * the cursor), which also feeds the live list. `live`: the open Mail screen only - the SAME loop with
 * its delta read and its notices off (`MailWatcher`'s `wanted`), no cursor, no Web Lock and no
 * Android claim: the notification watcher (another tab's, or Android's native one) keeps those.
 * `null`: no page run. Pure.
 */
export type WatchMode = 'watch' | 'live';

/** The mode of the page's run under `facts`; `nativeOwns` is Android's native-owner decision. Pure. */
export function watchModeOf(facts: WatchFacts, nativeOwns: boolean): WatchMode | null {
  if (!watcherShouldRun(facts)) return null;
  if (nativeOwns) return facts.liveList ? 'live' : null;
  return facts.wanted ? 'watch' : 'live';
}

/** Whether the watcher runs under `facts`. Pure, for the test of the lifecycle. */
export function watcherShouldRun(facts: WatchFacts): boolean {
  return (
    facts.client !== null &&
    facts.mailOn &&
    (facts.wanted || facts.liveList) &&
    facts.eligible &&
    facts.loopAllowed &&
    facts.state === 'ready'
  );
}

/**
 * Whether a password ask is a FACT about the remembered credential (`true`: it is gone or was never
 * kept, and the path that said so already forgot it) or a state NOT YET KNOWN (`false`: the device key
 * is not unlocked yet, a renewed session was refused while the password itself was not). A state that
 * is not yet known never erases a credential (durable-rules, mail): a cold start that resumes the
 * mailbox before the device key is unlocked reads `device_locked`, and treating it as a fact erased
 * the Android sealed copy (1.8.4-alpha.6, Mi 9T). A `Record`, so a new reason must be decided here.
 */
const PASSWORD_ASK_IS_A_FACT: Record<PasswordAskReason, boolean> = {
  not_remembered: true,
  password_refused: true,
  remembered_unopenable: true,
  device_locked: false,
  session_refused: false,
};

/**
 * Whether the system should keep asking for background checks (iOS), or `null` to LEAVE THE FLAG AS
 * IT IS. Only READ facts change it: the server's answer once it arrived, no Canari account signed
 * in, the account's switch once its client exists, a mailbox that ENDED (signed out or closed) or
 * whose remembered password is gone ({@link PASSWORD_ASK_IS_A_FACT}). A launch that has not read them
 * yet - no client, no server answer, a mailbox not yet resumed, a device key not yet unlocked - is not
 * a reason to stop asking, and neither is an account the school reports inactive (`unavailable`):
 * nothing of the credential is known false, and the mailbox resumes when the account returns.
 */
export function backgroundRefreshWanted(
  facts: WatchFacts,
  previous: MailSessionState['kind'] | null
): boolean | null {
  if (facts.mailKnown && !facts.mailOn) return false;
  // No Canari account: no check can run, and the wake would only wait for a client never built.
  if (!facts.signedIn) return false;
  if (!facts.client) return null;
  if (!facts.wanted) return false;
  if (facts.state === 'closed') return false;
  // Inactive at the school, or a password ask that is not a fact about the credential: NOT KNOWN,
  // so left as it is - a read failure never erases a credential nor silences its trigger.
  if (facts.state === 'unavailable') return null;
  if (facts.state === 'needs_password')
    return facts.passwordReason !== null && PASSWORD_ASK_IS_A_FACT[facts.passwordReason]
      ? false
      : null;
  if (facts.state === 'signed_out')
    return previous !== null && previous !== 'signed_out' ? false : null;
  return facts.mailKnown ? true : null;
}

/**
 * Whether the facts a NEW document reads are settled enough to say its watcher will NOT run, so the
 * watch the document before it held is handed on (`page`, Android) - or `false` while they may still
 * turn to a run (the server's answer not read, a mailbox still resuming). A run that starts CLAIMS
 * the watch instead, so a reload with the copy armed costs no native sign-in (review of #4213, P3-5).
 * A first version check that settled with no answer and no client built is settled too (re-review,
 * P3-2): else the old document's notification stayed up with no watcher, and the native run stayed
 * blocked behind the page's hold for as long as `/api/version` was unreachable. A later answer that
 * starts a run claims the watch as usual. Pure.
 */
export function pageFactsSettled(facts: WatchFacts): boolean {
  if (!facts.mailKnown) return facts.versionSettled && !facts.client;
  if (!facts.mailOn || !facts.signedIn) return true;
  if (!facts.client) return false;
  if (!facts.wanted || !facts.eligible) return true;
  return facts.state !== 'signed_out';
}

/**
 * Why {@link nativeWatchWanted} answered `null` for `facts` - the facts not yet read, in the order it
 * reads them - for the one line that says the sealed copy was left as it is. Pure.
 */
export function nativeCopyLeftBecause(facts: WatchFacts): string {
  if (!facts.client) return 'no mail client is built yet';
  if (!facts.mailKnown) return "the server's mail mode is not read yet";
  if (facts.state === 'unavailable') return 'the school reports the account inactive';
  if (facts.state === 'needs_password')
    return `the password ask (${facts.passwordReason ?? 'no reason'}) is not a fact about the password`;
  if (facts.state === 'signed_out') return 'the mailbox has not resumed yet';
  return `the mailbox is ${facts.state}`;
}

/**
 * Whether Android's native watcher should hold a sealed copy of the password (lot 4b): the iOS flag's
 * rule ({@link backgroundRefreshWanted}: only READ facts decide, an unknown one leaves it), plus the
 * user's own "remember" - an open mailbox whose password is not remembered is a fact read false.
 */
export function nativeWatchWanted(
  facts: WatchFacts,
  previous: MailSessionState['kind'] | null
): boolean | null {
  const wanted = backgroundRefreshWanted(facts, previous);
  if (wanted === true && facts.state === 'ready' && !facts.remembered) return false;
  return wanted;
}

/**
 * Whether this iPhone should ask the server for the periodic mail-check push (lot 4c): the same rule
 * as the native watcher's sealed copy ({@link nativeWatchWanted}) - every fact READ, and the password
 * REMEMBERED. A woken process usually starts signed out (iOS ended the app since), and only a
 * remembered password lets it open the mailbox itself: without one every wake would read nothing and
 * cost a push, a launch and a connection to the school's mail server for no notice. `null` leaves the
 * subscription as it is.
 */
export function mailCheckPushWanted(
  facts: WatchFacts,
  previous: MailSessionState['kind'] | null
): boolean | null {
  return nativeWatchWanted(facts, previous);
}

/**
 * Whether the NATIVE watcher owns the watch on Android (lot 4b): exactly when the page arms a sealed
 * copy ({@link nativeWatchWanted} `true` - the switch on, the password remembered, every fact READ).
 * The page then runs no loop of its own, on screen or off: one owner, decided by a durable fact, no
 * hand-over per trip to the background and no extra sign-in per app switch. Pure.
 */
export function nativeOwnsWatch(
  facts: WatchFacts,
  previous: MailSessionState['kind'] | null
): boolean {
  return nativeWatchWanted(facts, previous) === true;
}

/** Whether the reader is looking at the Mail tab now: a new mail is then seen landing, not notified. */
export function mailTabOnScreen(): boolean {
  if (typeof window === 'undefined' || !isAppOnScreen()) return false;
  const path = appPathFromPathname(window.location.pathname);
  return path === '/mail' || path.startsWith('/mail/');
}

/**
 * Posts `fresh`, unless the Mail tab is on screen: the open list refreshes itself from the same change
 * (`onChanged` in {@link watcherOf}, the live list), so a notice would only repeat what is seen. With `shown`
 * (iOS), what is posted is listed first, so it is taken down once its mail is read elsewhere.
 */
async function notifyUnlessOnScreen(
  userId: string,
  fresh: NewMail[],
  shown: ShownMailNotices | undefined
): Promise<void> {
  if (mailTabOnScreen()) {
    Log.i('MAIL-WATCH', `${fresh.length} new mail(s) - the Mail tab is on screen, nothing posted`);
    // The list refreshes silently, so the sound is the one cue that mail arrived (the banner is the
    // OS's, with its own sound, everywhere else).
    playAppSound('mail');
    return;
  }
  await postMailNotices(userId, fresh, shown ? (plan) => shown.list(plan) : undefined);
}

/**
 * The clients whose page run is the LIVE LIST ONLY ({@link WatchMode} `live`): their watcher reads no
 * delta and posts nothing - read by its `wanted`, set by the controller before the run starts.
 */
const liveOnly = new WeakSet<MailClient>();

/** One watcher per mail client, built on first use. */
const watchers = new WeakMap<MailClient, MailWatcher>();

/** The run-end listener of the current controller (one per document). */
let runEndedListener: ((client: MailClient, reason: string) => void) | null = null;

/**
 * A NEW connection for the watcher (its wait, its delta reads, the release of its wait set),
 * DECLARED A WATCHER on the relay (`?use=watch`): a full relay refuses it before a person's screen,
 * whose places it cannot take (docs/wiki/mail-client-transport.md#the-relay).
 */
export function openWatchChannel(): ZimbraSoapClient {
  return new ZimbraSoapClient(
    mailStreamOpener(platformTransport(gatewayUrl(), { purpose: 'watch' }))
  );
}

/**
 * The clients whose counts changed while the app was off screen: read once at the app's return on
 * screen ({@link watchMailNotifications}), from the event, never from a clock.
 */
const changedOffScreen = new WeakSet<MailClient>();

/**
 * A change the watch read. On screen with the Mail screen open: the list and the counts are read
 * again. On screen with another tab of the app shown: only the counts are, so the rail badge follows
 * (it was stale until the Mail screen opened). Off screen: nothing is asked, the client is marked and
 * the return on screen reads the counts once.
 */
function refreshLiveList(client: MailClient): void {
  if (!isAppOnScreen()) {
    Log.d('MAIL-WATCH', 'the mailbox changed off screen - read again at the return on screen');
    changedOffScreen.add(client);
    return;
  }
  if (!mailScreenOpen()) {
    Log.d('MAIL-WATCH', 'the mailbox changed with another tab shown - the counts are refreshed');
    void client.store.refreshCountsAfterChange().catch((err: unknown) => {
      Log.w('MAIL-WATCH', `ERROR: the counts did not refresh (${String(err)})`);
    });
    return;
  }
  Log.d('MAIL-WATCH', 'the mailbox changed with the Mail tab open - the list is refreshed');
  void client.store.refreshAfterChange().catch((err: unknown) => {
    Log.w('MAIL-WATCH', `ERROR: the live list did not refresh (${String(err)})`);
  });
}

/** The channel the tab holding the watch tells the other tabs of the same browser profile through. */
const CHANGE_CHANNEL = 'canari-mail-changed';

let changeChannel: BroadcastChannel | null = null;

/** The one channel of this document, opened on first use; `null` where the engine has none. */
function changeChannelOf(): BroadcastChannel | null {
  if (changeChannel) return changeChannel;
  if (typeof BroadcastChannel === 'undefined') {
    Log.d('MAIL-WATCH', 'no BroadcastChannel - other tabs are not told of a change');
    return null;
  }
  changeChannel = new BroadcastChannel(CHANGE_CHANNEL);
  return changeChannel;
}

/**
 * Tells the other tabs of this browser profile that the mailbox of `userId` changed. Only the tab
 * HOLDING the watch (the one Web Lock per account) reads the delta, so a tab showing the Mail screen
 * without the lock would otherwise wait for a change nobody tells it: the notice came from the
 * holder and its own list stayed as it was until a reload.
 */
function announceChangeToOtherTabs(userId: string): void {
  try {
    changeChannelOf()?.postMessage({ userId });
    Log.d('MAIL-WATCH', 'the other tabs are told the mailbox changed');
  } catch (err) {
    Log.w('MAIL-WATCH', `ERROR: the other tabs were not told of the change (${String(err)})`);
  }
}

/** Listens for the holder's announcement and refreshes this tab's list or counts, as its own change would. */
function listenForChangeFromOtherTabs(): void {
  const channel = changeChannelOf();
  if (!channel) return;
  channel.onmessage = (event: MessageEvent) => {
    const userId = (event.data as { userId?: unknown } | null)?.userId;
    const client = currentMailClient();
    if (typeof userId !== 'string' || !client || client.userId !== userId) {
      Log.d('MAIL-WATCH', 'a change told by another tab is not for this account - ignored');
      return;
    }
    Log.d('MAIL-WATCH', 'another tab read a mailbox change');
    refreshLiveList(client);
  };
}

/** The watcher of `client`, wired to the platform. */
function watcherOf(client: MailClient): MailWatcher {
  const known = watchers.get(client);
  if (known) return known;
  // iOS only: the page's notices there are the plugin's, which it can take down by id. Android's
  // native watch keeps its own list; the web and a desktop cannot take a shown notice down.
  const shown = isIosTauriRuntime() ? pageShownNotices(client.userId) : undefined;
  const watcher = new MailWatcher({
    userId: client.userId,
    session: client.session,
    openWaitChannel: openWatchChannel,
    notify: (fresh) => notifyUnlessOnScreen(client.userId, fresh, shown),
    shown,
    wanted: () => mailNotificationsWanted(client.userId) && !liveOnly.has(client),
    onChanged: () => {
      refreshLiveList(client);
      // Only the delta-reading run (the lock holder) announces; a live-only run feeds its own tab.
      if (!liveOnly.has(client)) announceChangeToOtherTabs(client.userId);
    },
    pause: pauseUntilRetry,
    onRunEnded: (reason) => runEndedListener?.(client, reason),
  });
  watchers.set(client, watcher);
  return watcher;
}

/**
 * The retry ladder's pause: `ms` at most, ended EARLIER by the events that make a retry worth it now -
 * the connectivity PROVEN again (`connectivity.onReconnect`, never the bare `online`, which fires before DNS works) or the app back on screen - and at once by `signal`. The timer bounds
 * the rate only; nothing decides on it.
 */
export function pauseUntilRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolveIt) => {
    if (signal.aborted) {
      resolveIt();
      return;
    }
    let offScreen: (() => void) | null = null;
    let offReachable: (() => void) | null = null;
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      offReachable?.();
      offScreen?.();
      resolveIt();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
    offReachable = connectivity.onReconnect(done);
    offScreen = onAppScreenChange((onScreen) => {
      if (onScreen) done();
    });
  });
}

/**
 * Runs `watcher` under the account's Web Lock where the engine has one (the web: one tab watches,
 * the others wait for the lock), or directly. On Android a claim that was not sent or that the
 * native side failed calls `refused`: the run never started, and the caller ends it.
 */
function runExclusive(
  userId: string,
  watcher: MailWatcher,
  signal: AbortSignal,
  refused: (reason: string) => void,
  mode: WatchMode = 'watch'
): void {
  if (mode === 'live') {
    // The live list reads no cursor: no claim, no lock - several tabs may each feed their own list.
    Log.d('MAIL-WATCH', 'the live list runs its own wait (no cursor, no lock)');
    watcher.start();
    return;
  }
  if (isAndroidTauriRuntime()) {
    // One watcher at a time over the one cursor: the native run is stopped and JOINED first.
    void claimAndroidMailWatch().then(
      () => {
        if (!signal.aborted) watcher.start();
      },
      (err: unknown) => {
        // Not started: a page run beside a native one would be two writers of one cursor.
        Log.w(
          'MAIL-WATCH',
          `ERROR: the claim was not sent or failed - the page watch does not start (${String(err)})`
        );
        if (!signal.aborted) refused('the claim was refused');
      }
    );
    return;
  }
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks || isIosTauriRuntime()) {
    watcher.start();
    return;
  }
  void locks
    .request(`canari-mail-watch-${userId}`, { signal }, async () => {
      if (signal.aborted) return;
      Log.d('MAIL-WATCH', 'this tab holds the watch');
      watcher.start();
      await new Promise<void>((resolveIt) => signal.addEventListener('abort', () => resolveIt()));
    })
    .catch((err: unknown) => {
      if (signal.aborted) return;
      Log.w('MAIL-WATCH', `ERROR: the watch lock was not granted (${String(err)})`);
    });
}

/**
 * Arms the native watcher's sealed copy for `client`, unless the decision moved on while the
 * remembered password was read: `stillDecided` (the page's last decision is still this one) and the
 * session's generation (no sign-out, closed account or new sign-in since) are re-read RIGHT BEFORE
 * the arm is sent (review I3 of #4213). The native side orders an arm against a later forget on its
 * own executor. `true` when sent.
 */
export async function armNativeCopyIfCurrent(
  client: Pick<MailClient, 'userId' | 'session'>,
  stillDecided: () => boolean
): Promise<boolean> {
  const generation = client.session.generation;
  const remembered = await client.session.rememberedForNativeWatch();
  if (!remembered) return false;
  if (!stillDecided() || client.session.generation !== generation) {
    Log.d('MAIL-WATCH', 'the native copy decision moved on - this arm is not sent');
    return false;
  }
  return armAndroidMailWatch(client.userId, remembered.account, remembered.password);
}

/**
 * The switch turned OFF: erases the account's cursor once `stopped` (the run's stop) settled, so a
 * run still reading cannot write it back - turned on again, the watch takes a new baseline and
 * announces nothing that came while it was off (I1).
 */
export async function eraseCursorOnceStopped(
  stopped: Promise<void>,
  userId: string,
  store: MailCursorStore = platformCursorStore()
): Promise<void> {
  await stopped;
  await store.erase(userId);
  Log.i('MAIL-WATCH', 'switched off - the cursor is erased');
}

/**
 * THE ORDER OF A SWITCH-OFF'S CURSOR ERASE AND THE NEXT RUN (review of #4212, P3-8): the switch
 * turned off then on again before the erase settled would start a run whose baseline the erase then
 * removes. So the erase is tracked per account until it settles, and a run of that account starts
 * AFTER it - or never, when it was stopped meanwhile. Per document, owned by the controller.
 */
export class CursorEraseOrder {
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- read by the controller only, never rendered
  private readonly pending = new Map<string, Promise<void>>();

  /** Tracks `erase` (which never rejects) of `userId`'s cursor until it settles. */
  track(userId: string, erase: Promise<void>): void {
    this.pending.set(userId, erase);
    void erase.then(() => {
      // A newer erase of the same account replaced this one: it is the newer one that is waited on.
      if (this.pending.get(userId) === erase) this.pending.delete(userId);
    });
  }

  /** Calls `start` once no erase of `userId` is pending, unless `signal` aborted by then. */
  startAfter(userId: string, signal: AbortSignal, start: () => void): void {
    const erase = this.pending.get(userId);
    if (!erase) {
      start();
      return;
    }
    Log.d('MAIL-WATCH', 'the run starts once the cursor erase of the switch-off has settled');
    void erase.then(() => {
      if (signal.aborted) {
        Log.d('MAIL-WATCH', 'the run stopped while the cursor erase settled - not started');
        return;
      }
      start();
    });
  }
}

let watching = false;

/** The native-copy decision "the server turned the mail off" (see `apply`). */
const MAIL_OFF_NATIVE_KEY = 'mail-off';

/**
 * Follows the facts of {@link watcherShouldRun} for the account's mail client, ONCE per document
 * (`watchMailTab` calls it). Idempotent.
 */
export function watchMailNotifications(): void {
  if (watching) return;
  watching = true;
  Log.d('MAIL-WATCH', 'following the new-mail notification facts');
  let running: {
    client: MailClient;
    watcher: MailWatcher;
    lock: AbortController;
    mode: WatchMode;
  } | null = null;
  /** Whether the live list wanted the watch at the last pass: its rising edge refreshes the list. */
  let lastLive: { client: MailClient; live: boolean } | null = null;
  /** The client whose run ended by itself: not restarted until one of its facts changes. */
  let endedBy: { client: MailClient; key: string } | null = null;
  /** A run turned on again starts after the switch-off's cursor erase (review P3-8). */
  const eraseOrder = new CursorEraseOrder();
  /** The page's last run stop, settled once that run has ended: what a hand-over to native awaits. */
  let lastPageStop: Promise<void> = Promise.resolve();
  let lastState: { client: MailClient; kind: MailSessionState['kind'] } | null = null;
  let lastWanted: { client: MailClient; wanted: boolean } | null = null;
  let lastFacts: WatchFacts | null = null;
  /** The last native-copy decision acted on, keyed by what it was decided from (lot 4b). */
  let lastNativeKey: string | null = null;
  /**
   * Bumped by every native-copy decision acted on (an arm, an erase, the mail off, a failed seal): an
   * arm's hand-over goes out only while its own decision is still the last one (review N4).
   */
  let nativeDecision = 0;
  /** The reason the copy was last LEFT as it is, so that reason is logged once, not per pass. */
  let lastLeftBecause: string | null = null;
  /**
   * Whether this document has settled the watch the document before it held (Android): claimed by
   * its run, or handed on by `page` once its facts say no run (see {@link pageFactsSettled}).
   */
  let pageSettled = false;

  const factsKey = (facts: WatchFacts) =>
    `${facts.mailOn}|${facts.wanted}|${facts.eligible}|${facts.state}`;

  /** The page's run stopped: the native side may let a push check read again - unless a run took over. */
  const releaseOnceStopped = (stopped: Promise<void>) => {
    void stopped.then(() => {
      if (!running) releaseAndroidMailWatch();
    });
  };

  const apply = (facts: WatchFacts) => {
    lastFacts = facts;
    if (endedBy && (endedBy.client !== facts.client || endedBy.key !== factsKey(facts))) {
      endedBy = null;
    }
    const previous = lastState && lastState.client === facts.client ? lastState.kind : null;
    // Android: armed, the native watcher owns the watch and the page runs no loop (nativeOwnsWatch).
    const nativeOwns = isAndroidTauriRuntime() && nativeOwnsWatch(facts, previous);
    const mode = endedBy === null ? watchModeOf(facts, nativeOwns) : null;
    const run = mode !== null;
    // Only a NOTIFICATION watch claims the cursor (and, on Android, the native watch): a live-only run
    // takes nothing, so it hands nothing back either.
    const claims = mode === 'watch';
    let stopped: Promise<void> = Promise.resolve();
    if (running && (!run || running.client !== facts.client || running.mode !== mode)) {
      const ending = running;
      running = null;
      ending.lock.abort();
      stopped = ending.watcher.stop(
        run
          ? ending.client !== facts.client
            ? 'another mailbox'
            : 'the run changed purpose'
          : 'a fact turned false'
      );
      lastPageStop = stopped;
      if (isAndroidTauriRuntime() && ending.mode === 'watch') releaseOnceStopped(stopped);
    }
    if (mode && !running && facts.client) {
      const client = facts.client;
      const watcher = watcherOf(client);
      const lock = new AbortController();
      const { userId } = client;
      running = { client, watcher, lock, mode };
      if (mode === 'live') liveOnly.add(client);
      else liveOnly.delete(client);
      Log.d('MAIL-WATCH', `the run starts (${mode})`);
      eraseOrder.startAfter(userId, lock.signal, () =>
        runExclusive(userId, watcher, lock.signal, (reason) => endRun(client, reason), mode)
      );
    }
    // THE LIVE LIST'S RISING EDGE: the Mail screen opens (or the app returns to it) - what changed while
    // it was away is read once, from the event, never from a clock. A mailbox not opened yet is the
    // screen's own first load.
    if (facts.client) {
      const before = lastLive && lastLive.client === facts.client ? lastLive.live : false;
      lastLive = { client: facts.client, live: facts.liveList };
      if (facts.liveList && !before && facts.state === 'ready') {
        Log.d('MAIL-WATCH', 'the Mail screen is open - the list is read again for what changed');
        void facts.client.store.refreshAfterChange();
      }
    }
    // The switch turned OFF: once the watcher has stopped, its cursor goes (I1) - turned on again,
    // it takes a new baseline.
    if (facts.client) {
      const before = lastWanted && lastWanted.client === facts.client ? lastWanted.wanted : null;
      lastWanted = { client: facts.client, wanted: facts.wanted };
      if (before === true && !facts.wanted) {
        const { userId } = facts.client;
        const erase = eraseCursorOnceStopped(stopped, userId).catch((err: unknown) => {
          Log.w(
            'MAIL-WATCH',
            `ERROR: the cursor was not erased at the switch-off (${String(err)})`
          );
        });
        eraseOrder.track(userId, erase);
      }
    }

    lastState = facts.client ? { client: facts.client, kind: facts.state } : null;
    if (facts.state === 'closed' && previous !== 'closed' && facts.client) {
      // D8 erased the switch's key: the value this document read for it goes with it.
      forgetMailNotificationsSwitch(facts.client.userId);
    }
    if (isAndroidTauriRuntime()) {
      if (facts.mailKnown && !facts.mailOn) {
        // THE KILL SWITCH REACHES THE NATIVE WATCHER WHATEVER THE CLIENT (review of #4213, P1): with
        // the mail off no client is built, yet a copy sealed earlier would keep a native run signing
        // in to Partage at every boot. Every copy is forgotten, once per decision - and BEFORE the
        // watch is handed on below (re-review, P3-1): the forget and the `page` are one ordered
        // queue, so a hand-off to native finds no stale copy to sign in with.
        if (lastNativeKey !== MAIL_OFF_NATIVE_KEY) {
          lastNativeKey = MAIL_OFF_NATIVE_KEY;
          nativeDecision += 1;
          Log.i('MAIL-WATCH', 'the server turned the mail off - every native copy is forgotten');
          forgetEveryNativeMailCopy();
        }
      }
      if (!pageSettled && (claims || pageFactsSettled(facts))) {
        pageSettled = true;
        // A notification run claims the watch itself (`runExclusive`); with none, it is handed on.
        if (!claims) announceAndroidPageReplaced();
      }
      const mailOff = facts.mailKnown && !facts.mailOn;
      if (!mailOff && facts.client) applyNativeCopy(facts, previous, facts.client);
    }
    if (isIosTauriRuntime()) {
      const flag = backgroundRefreshWanted(facts, previous);
      if (flag !== null) void writeMailRefreshFlag(flag, 'a fact changed');
      // The server's periodic mail-check push (iOS path A, lot 4c): the flag decides whether a woken
      // process checks, the subscription whether the server wakes it - and a wake is only worth it
      // when the woken process can open the mailbox itself ({@link mailCheckPushWanted}).
      const subscribe = mailCheckPushWanted(facts, previous);
      if (subscribe !== null) setMailCheckWanted(subscribe);
      announceIosRefreshReady(facts);
    }
  };

  /**
   * Arms or erases the native watcher's sealed copy when what decides it changed (lot 4b). An arm is
   * followed by the hand-over (`native`) once the page's last run, if any, has ended (`lastPageStop`):
   * the native op queue runs it after the seal, and no two watchers ever write the one cursor.
   */
  const applyNativeCopy = (
    facts: WatchFacts,
    previous: MailSessionState['kind'] | null,
    client: MailClient
  ) => {
    const want = nativeWatchWanted(facts, previous);
    if (want === null) {
      // Said once per reason, never on every pass of the controller.
      const why = nativeCopyLeftBecause(facts);
      if (why !== lastLeftBecause) {
        lastLeftBecause = why;
        Log.d('MAIL-WATCH', `the sealed copy is left as it is: ${why}`);
      }
      return;
    }
    lastLeftBecause = null;
    const key = `${client.userId}|${want}|${factsKey(facts)}|${facts.remembered}`;
    if (key === lastNativeKey) return;
    lastNativeKey = key;
    const decision = ++nativeDecision;
    if (!want) {
      void eraseNativeMailPassword(client.userId);
      return;
    }
    const current = () => nativeDecision === decision;
    void armNativeCopyIfCurrent(client, current).then(async (sent) => {
      if (!sent) return;
      await lastPageStop;
      if (!current()) {
        Log.d('MAIL-WATCH', 'the native copy decision moved on - the watch is not handed over');
        return;
      }
      handAndroidMailWatchToNative();
    });
  };

  /**
   * The run of `client` ended by itself, or its claim was refused before it started: no run, no
   * service notification, and none again until one of its facts changes.
   */
  const endRun = (client: MailClient, reason: string) => {
    if (!running || running.client !== client || !lastFacts) return;
    Log.i('MAIL-WATCH', `the run ended by itself (${reason}) - released until a fact changes`);
    const ended = running;
    running = null;
    ended.lock.abort();
    endedBy = { client, key: factsKey(lastFacts) };
    if (isAndroidTauriRuntime() && ended.mode === 'watch') releaseAndroidMailWatch();
  };
  runEndedListener = endRun;

  // On a phone the page's waiting loop runs on screen only (see WatchFacts.loopAllowed) - told by the event.
  const phone = isIosTauriRuntime() || isAndroidTauriRuntime();
  let appOnScreen = $state(isAppOnScreen());
  onAppScreenChange((onScreen) => {
    appOnScreen = onScreen;
    const client = currentMailClient();
    if (onScreen && client && changedOffScreen.delete(client)) {
      Log.d('MAIL-WATCH', 'back on screen after a mailbox change - read again');
      // With the Mail screen open the list's own rising edge reads everything.
      if (!mailScreenOpen()) refreshLiveList(client);
    }
  });
  listenForChangeFromOtherTabs();
  if (isIosTauriRuntime()) {
    // What a launch reports - read on a COLD background launch by the system (device-verification
    // MAIL-N 3.5): `hidden` there keeps the loop off and lets only the one check run.
    Log.i(
      'MAIL-WATCH',
      `iOS start: on screen ${untrack(() => appOnScreen)}, visibilityState ${typeof document === 'undefined' ? 'none' : document.visibilityState}`
    );
  }

  $effect.root(() => {
    $effect(() => {
      const client = currentMailClient();
      const facts: WatchFacts = {
        client,
        mailOn: serverMailMode() === 'on',
        mailKnown: serverMailModeKnown(),
        versionSettled: isVersionVerdictSettled(),
        wanted: client ? mailNotificationsWanted(client.userId) : false,
        liveList: mailScreenOpen() && appOnScreen,
        state: client ? client.store.sessionState.kind : 'signed_out',
        passwordReason:
          client?.store.sessionState.kind === 'needs_password'
            ? client.store.sessionState.reason
            : null,
        eligible: client ? client.store.eligibility === 'eligible' : false,
        remembered:
          client?.store.sessionState.kind === 'ready'
            ? client.store.sessionState.remembered
            : false,
        signedIn: currentUserId() !== null,
        loopAllowed: !phone || appOnScreen,
      };
      untrack(() => apply(facts));
    });
  });

  if (isAndroidTauriRuntime() && typeof window !== 'undefined') {
    // A new document: the native side forgets what the document before it said of its Mail tab.
    announceAndroidMailTab();
    // The document before this one is gone: `apply` settles its watch once the facts are read (a run
    // claims it; with none, `page` lets an armed native watch run on, or ends an unarmed one).
    window.addEventListener(NATIVE_MAIL_EVENT, (event) => {
      const detail = (event as CustomEvent<{ kind?: string; code?: string }>).detail ?? {};
      Log.i(
        'MAIL-WATCH',
        `service: ${detail.kind ?? 'unreadable'}${detail.code ? ` (${detail.code})` : ''}`
      );
      if (detail.kind === 'armed' && detail.code === 'failed') {
        // The copy was not sealed (a forget came first, the storage locked, a write failed): the next
        // apply decides again rather than believing it armed. While the facts still want it, the
        // hand-over after it found nothing and NO watcher runs - said as the failure it is.
        if (lastFacts && nativeOwnsWatch(lastFacts, null))
          Log.w('MAIL-WATCH', 'ERROR: the sealed copy was not written - no watcher runs');
        lastNativeKey = null;
        nativeDecision += 1;
        return;
      }
      if (detail.kind === 'failed') {
        // The native watch's foreground start was refused. Nothing to retry here: the native side
        // resumes a sealed watch nobody runs at the next return on screen (`MailWatchService.
        // onAppOnScreen`, from durable state), never from this event's timing.
        Log.w(
          'MAIL-WATCH',
          `the native watch's foreground start was refused (${detail.code ?? 'no code'}) - it resumes at the next return on screen`
        );
      }
    });
  }

  if (isIosTauriRuntime() && typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>)[IOS_REFRESH_HOOK] = (token?: number) =>
      askBackgroundRefresh(token, lastFacts, running !== null);
    (window as unknown as Record<string, unknown>)[IOS_REFRESH_ABORT_HOOK] = (token?: number) =>
      abortBackgroundRefresh('the native budget expired', token);
  }
}

/** The tokens whose ask expired before its check began (see {@link IOS_REFRESH_EXPIRED}). */
function expiredAsks(): Set<number> {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!(g[IOS_REFRESH_EXPIRED] instanceof Set)) g[IOS_REFRESH_EXPIRED] = new Set<number>();
  return g[IOS_REFRESH_EXPIRED] as Set<number>;
}

/**
 * One native ask for a background check (`window.__canariMailRefresh`, `canari_ios.mm`), named by its
 * `token`:
 *
 * - **its budget already ended** (the token is in {@link expiredAsks}: the native expiry came while
 *   the ask still awaited the hook's readiness): `expired`, and NO check begins - an ask whose caller
 *   has stopped waiting must not start a read nobody bounds. The token is consumed;
 * - **on screen the loop is the watch**: a wake that lands while it runs (a mail-check push to an app
 *   in the foreground) reads nothing, so the loop and a check never read the cursor at once -
 *   `watching`, which the native side reports as no new data;
 * - otherwise the check, joined when one runs ({@link joinBackgroundRefresh}).
 */
export function askBackgroundRefresh(
  token: number | undefined,
  facts: WatchFacts | null,
  watching: boolean,
  run: (
    facts: WatchFacts | null,
    signal: AbortSignal
  ) => Promise<BackgroundRefreshAnswer> = backgroundRefresh
): Promise<BackgroundRefreshAnswer> {
  if (token !== undefined && expiredAsks().delete(token)) {
    Log.i('MAIL-WATCH', `background refresh: ask ${token} expired before it began - nothing read`);
    return Promise.resolve<BackgroundRefreshAnswer>('expired');
  }
  if (watching) {
    Log.i('MAIL-WATCH', 'background refresh: the watcher is running - its loop reads');
    return Promise.resolve<BackgroundRefreshAnswer>('watching');
  }
  return joinBackgroundRefresh(facts, run, token);
}

/** The background check in flight, which a second wake joins, what ends it, and the asks it serves. */
let backgroundCheck: {
  answer: Promise<BackgroundRefreshAnswer>;
  abort: AbortController;
  tokens: number[];
} | null = null;

/**
 * ONE background check at a time: a second wake while one runs (the system's refresh and a
 * mail-check push landing together, two pushes on a cold launch) JOINS it instead of reading the
 * delta beside it - two checks would read the same mail above the same cursor. Its answer is the
 * running check's.
 *
 * TERMINATION: the joined answer settles when the check does OR when it is aborted
 * ({@link abortBackgroundRefresh}, fired by the native budget's expiry) - whichever comes first. A
 * check that never settles (a read frozen across a suspension) therefore holds the slot only until
 * the budget that started it ends, never for the life of the process. An abandoned read cannot race
 * the next check: the watcher serialises its reads (`MailWatcher.readAndNotify`'s delta chain).
 */
export function joinBackgroundRefresh(
  facts: WatchFacts | null,
  run: (
    facts: WatchFacts | null,
    signal: AbortSignal
  ) => Promise<BackgroundRefreshAnswer> = backgroundRefresh,
  token?: number
): Promise<BackgroundRefreshAnswer> {
  if (backgroundCheck) {
    Log.d('MAIL-WATCH', 'background refresh: a check is running - this wake joins it');
    if (token !== undefined) backgroundCheck.tokens.push(token);
    return backgroundCheck.answer;
  }
  const abort = new AbortController();
  const aborted = new Promise<BackgroundRefreshAnswer>((resolve) =>
    abort.signal.addEventListener('abort', () => resolve('failed'), { once: true })
  );
  const answer: Promise<BackgroundRefreshAnswer> = Promise.race([
    run(facts, abort.signal),
    aborted,
  ]).finally(() => {
    if (backgroundCheck?.answer === answer) backgroundCheck = null;
  });
  backgroundCheck = { answer, abort, tokens: token === undefined ? [] : [token] };
  return answer;
}

/**
 * The budget of ask `token` ended (`CanariRunMailCheck`'s expiry, `canari_ios.mm`), ORDERED against
 * the ask itself:
 *
 * - the check that ask started or joined is in flight: it is ABANDONED - its joined answer settles
 *   `failed` at once, its signal closes the read's connection (`MailWatcher.checkOnce`), and the next
 *   wake runs a check of its own;
 * - no check holds it: the ask has not begun (it still awaits the hook's readiness, or its script
 *   has not run yet), so the token is recorded and {@link askBackgroundRefresh} refuses to begin it.
 *
 * Without a token (a native side older than the tokens), whatever check is in flight is abandoned.
 * Idempotent. One residue is known and bounded: an expiry crossing the answer of a check that already
 * settled records a token no ask will consume - one number until the page reloads.
 */
export function abortBackgroundRefresh(why: string, token?: number): void {
  const check = backgroundCheck;
  const holds = check !== null && (token === undefined || check.tokens.includes(token));
  if (!holds) {
    if (token !== undefined) {
      expiredAsks().add(token);
      Log.i('MAIL-WATCH', `background refresh: ${why} - ask ${token} will not begin`);
    } else {
      Log.d('MAIL-WATCH', `background refresh: ${why} - no check in flight`);
    }
    return;
  }
  if (check.abort.signal.aborted) return;
  Log.w('MAIL-WATCH', `background refresh: ${why} before the check settled - it is abandoned`);
  check.abort.abort();
}

/**
 * Tells the native background refresh the hook can answer: once the facts it reads are READ (the
 * server's answer arrived and the account's client exists, the server said off, or no Canari account
 * is signed in). Idempotent.
 */
function announceIosRefreshReady(facts: WatchFacts): void {
  if (typeof window === 'undefined') return;
  // Decided when the hook can answer: the server said off, no Canari account is signed in (the
  // check answers "off" at once, never waiting for a client nobody will build), or the client exists.
  const decided =
    (facts.mailKnown && !facts.mailOn) ||
    !facts.signedIn ||
    (facts.mailKnown && facts.client !== null);
  const w = window as unknown as Record<string, unknown>;
  if (!decided || w[IOS_REFRESH_READY] === true) return;
  w[IOS_REFRESH_READY] = true;
  Log.d('MAIL-WATCH', 'background refresh hook ready');
  window.dispatchEvent(new Event(IOS_REFRESH_READY_EVENT));
}

/**
 * ONE check for the iOS background refresh: `off` when the facts say the watch is not wanted; the
 * mailbox is opened from the remembered password if it is not open yet (a launch in the background
 * starts signed out), then the delta is read and notified.
 */
export async function backgroundRefresh(
  facts: WatchFacts | null,
  signal?: AbortSignal
): Promise<BackgroundRefreshAnswer> {
  if (!facts?.client || !facts.mailOn || !facts.wanted) {
    Log.i('MAIL-WATCH', 'background refresh: not wanted - nothing read');
    return 'off';
  }
  const { client } = facts;
  if (client.session.state.kind !== 'ready') {
    // THE ABORT FREES THE SIGN-IN TOO: the sign-in runs on the screens' connection, through the one
    // renewal every later wake joins (`renewOnce`). Its budget ending while it runs CUTS that
    // connection, so a request frozen across the suspension fails instead of holding the renewal.
    const cut = () =>
      client.session.abandonConnection('the background check was abandoned during the sign-in');
    signal?.addEventListener('abort', cut, { once: true });
    try {
      if (!(await client.session.resume())) {
        Log.i('MAIL-WATCH', 'background refresh: the mailbox needs its password - nothing read');
        return 'not_ready';
      }
    } catch (err) {
      if (signal?.aborted) {
        Log.i(
          'MAIL-WATCH',
          'background refresh: the sign-in was cut by the abandon - nothing read'
        );
        return 'failed';
      }
      Log.w('MAIL-WATCH', `background refresh: the mailbox did not open (${String(err)})`);
      return 'not_ready';
    } finally {
      signal?.removeEventListener('abort', cut);
    }
  }
  if (signal?.aborted) {
    Log.i('MAIL-WATCH', 'background refresh: abandoned while the mailbox opened - nothing read');
    return 'failed';
  }
  // ONE check, never the waiting loop: off screen, `loopAllowed` keeps the controller from starting
  // it when the session below turns ready, so no wait set is created for a frozen app.
  const outcome = await watcherOf(client).checkOnce(signal);
  Log.i('MAIL-WATCH', `background refresh: ${outcome}`);
  return outcome;
}
