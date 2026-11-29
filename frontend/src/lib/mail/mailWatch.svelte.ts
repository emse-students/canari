import { untrack } from 'svelte';
import {
  NATIVE_MAIL_EVENT,
  announceAndroidPageReplaced,
  armAndroidMailWatch,
  claimAndroidMailWatch,
  releaseAndroidMailWatch,
  startAndroidMailService,
  stopAndroidMailService,
} from '$lib/mobile/androidMailWatch';
import { m } from '$lib/paraglide/messages';
import {
  isVersionVerdictSettled,
  serverMailMode,
  serverMailModeKnown,
} from '$lib/stores/appVersionCheck.svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';
import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';
import { appPathFromPathname } from '$lib/utils/internalPath';
import { Log } from '$lib/utils/Log';
import { gatewayUrl } from '$lib/utils/apiUrl';
import { mailStreamOpener, platformTransport } from './connect';
import { currentMailClient, type MailClient } from './mailClient.svelte';
import { postMailNotices } from './mailNotify';
import type { MailSessionState } from './mailSession';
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
 * - **Android**: the same, plus `MailWatchService` holding the foreground while it runs, so the
 *   watch survives the app leaving the screen (the persistent connection of D11). A stop is ALWAYS
 *   sent when the watch should not run, and on a `started` for a page the page did not ask for.
 *   **With no page, the NATIVE watcher (lot 4b)**: while the switch is on AND the password is
 *   remembered, the page ARMS a Keystore-sealed copy of it (`arm`); when the page goes (a new
 *   document says so with `page`), at boot and after the process is killed, the service runs the
 *   native watcher from that copy. The page CLAIMS the watch before its own run starts (`claim`,
 *   answered once the native run is joined), so one watcher runs at a time over the one cursor. A
 *   fact READ false (the switch, the server, the mailbox ended, the password not remembered) erases
 *   the copy (`eraseNativeMailPassword`).
 * - **iOS**: in the foreground it runs as anywhere; in the background iOS freezes the app, and the
 *   system's background refresh (`canari_ios.mm`, `BGAppRefreshTask`) asks the page for ONE check,
 *   when the system allows - best effort, no promise of immediacy (owner, 2026-11-27). The system is
 *   told whether to ask through ONE flag file the native side reads (`mail_watch_flag`), written only
 *   from READ facts: an unknown server answer or a client not built yet leaves it as it is.
 * - **Web and desktop**: while the app is open; nothing when it is closed. On the web ONE tab
 *   watches (a Web Lock per account), so two tabs never notify one mail twice.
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

/** What the background refresh is answered: the check's outcome, or `off` when it should not run. */
export type BackgroundRefreshAnswer = CheckOutcome | 'off';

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
  state: MailSessionState['kind'];
  eligible: boolean;
  /** Whether the open mailbox's password is remembered ("remember" ticked): `false` unless `ready`. */
  remembered: boolean;
  /**
   * Whether a Canari account is signed in on this device. READ at once at launch (`currentUserId`
   * is filled from storage before any page code runs), so its absence is a fact, never a wait.
   */
  signedIn: boolean;
  /**
   * Whether the WAITING loop may run: always, except on iOS off screen - there the system's
   * background refresh asks for ONE check (`backgroundRefresh`), and a loop holding a wait set open
   * from a frozen app is work the system will kill, not a watch.
   */
  loopAllowed: boolean;
}

/** Whether the watcher runs under `facts`. Pure, for the test of the lifecycle. */
export function watcherShouldRun(facts: WatchFacts): boolean {
  return (
    facts.client !== null &&
    facts.mailOn &&
    facts.wanted &&
    facts.eligible &&
    facts.loopAllowed &&
    facts.state === 'ready'
  );
}

/**
 * Whether the system should keep asking for background checks (iOS), or `null` to LEAVE THE FLAG AS
 * IT IS. Only READ facts change it: the server's answer once it arrived, no Canari account signed
 * in, the account's switch once its client exists, a mailbox that ENDED (signed out or closed) or
 * that a check cannot read (its password needed, the school's server unavailable). A launch that has
 * not read them yet - no client, no server answer, a mailbox not yet resumed - is not a reason to
 * stop asking.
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
  // A mailbox that needs its password, or that the school says is unavailable, cannot be read by a
  // background check: asked for again once it is ready.
  if (facts.state === 'needs_password' || facts.state === 'unavailable') return false;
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

/** Whether the reader is looking at the Mail tab now: a new mail is then seen landing, not notified. */
export function mailTabOnScreen(): boolean {
  if (typeof window === 'undefined' || !isAppOnScreen()) return false;
  const path = appPathFromPathname(window.location.pathname);
  return path === '/mail' || path.startsWith('/mail/');
}

/** Posts `fresh`, unless the Mail tab is on screen (the list shows the mail as it lands). */
async function notifyUnlessOnScreen(fresh: NewMail[]): Promise<void> {
  if (mailTabOnScreen()) {
    Log.i('MAIL-WATCH', `${fresh.length} new mail(s) - the Mail tab is on screen, nothing posted`);
    return;
  }
  await postMailNotices(fresh);
}

/** One watcher per mail client, built on first use. */
const watchers = new WeakMap<MailClient, MailWatcher>();

/** The run-end listener of the current controller (one per document). */
let runEndedListener: ((client: MailClient, reason: string) => void) | null = null;

/** The watcher of `client`, wired to the platform. */
function watcherOf(client: MailClient): MailWatcher {
  const known = watchers.get(client);
  if (known) return known;
  const watcher = new MailWatcher({
    userId: client.userId,
    session: client.session,
    openWaitChannel: () => new ZimbraSoapClient(mailStreamOpener(platformTransport(gatewayUrl()))),
    notify: notifyUnlessOnScreen,
    wanted: () => mailNotificationsWanted(client.userId),
    pause: pauseUntilRetry,
    onRunEnded: (reason) => runEndedListener?.(client, reason),
  });
  watchers.set(client, watcher);
  return watcher;
}

/**
 * The retry ladder's pause: `ms` at most, ended EARLIER by the events that make a retry worth it now -
 * the network back (`online`) or the app back on screen - and at once by `signal`. The timer bounds
 * the rate only; nothing decides on it.
 */
export function pauseUntilRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolveIt) => {
    if (signal.aborted) {
      resolveIt();
      return;
    }
    let offScreen: (() => void) | null = null;
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      if (typeof window !== 'undefined') window.removeEventListener('online', done);
      offScreen?.();
      resolveIt();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', done);
      offScreen = onAppScreenChange((onScreen) => {
        if (onScreen) done();
      });
    }
  });
}

/**
 * Runs `watcher` under the account's Web Lock where the engine has one (the web: one tab watches,
 * the others wait for the lock), or directly.
 */
function runExclusive(userId: string, watcher: MailWatcher, signal: AbortSignal): void {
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
          `ERROR: the claim was not sent - the page watch does not start (${String(err)})`
        );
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
  let running: { client: MailClient; watcher: MailWatcher; lock: AbortController } | null = null;
  /** The client whose run ended by itself: not restarted until one of its facts changes. */
  let endedBy: { client: MailClient; key: string } | null = null;
  let serviceHeld = false;
  let serviceRefusedOffScreen = false;
  /** A run turned on again starts after the switch-off's cursor erase (review P3-8). */
  const eraseOrder = new CursorEraseOrder();
  let lastState: { client: MailClient; kind: MailSessionState['kind'] } | null = null;
  let lastWanted: { client: MailClient; wanted: boolean } | null = null;
  let lastFacts: WatchFacts | null = null;
  /** The last native-copy decision acted on, keyed by what it was decided from (lot 4b). */
  let lastNativeKey: string | null = null;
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

  const holdService = (run: boolean) => {
    if (!isAndroidTauriRuntime()) return;
    if (run && !serviceHeld) {
      serviceHeld = startAndroidMailService({
        title: m.mail_watch_ongoing_title(),
        text: m.mail_watch_ongoing_text(),
      });
    } else if (!run && serviceHeld) {
      serviceHeld = false;
      serviceRefusedOffScreen = false;
      stopAndroidMailService('the watch stopped');
    }
  };

  const apply = (facts: WatchFacts) => {
    lastFacts = facts;
    if (endedBy && (endedBy.client !== facts.client || endedBy.key !== factsKey(facts))) {
      endedBy = null;
    }
    const run = watcherShouldRun(facts) && endedBy === null;
    let stopped: Promise<void> = Promise.resolve();
    if (running && (!run || running.client !== facts.client)) {
      const ending = running;
      running = null;
      ending.lock.abort();
      stopped = ending.watcher.stop(run ? 'another mailbox' : 'a fact turned false');
      if (isAndroidTauriRuntime()) releaseOnceStopped(stopped);
    }
    if (run && !running && facts.client) {
      const watcher = watcherOf(facts.client);
      const lock = new AbortController();
      const { userId } = facts.client;
      running = { client: facts.client, watcher, lock };
      eraseOrder.startAfter(userId, lock.signal, () => runExclusive(userId, watcher, lock.signal));
    }
    holdService(running !== null);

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

    const previous = lastState && lastState.client === facts.client ? lastState.kind : null;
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
          Log.i('MAIL-WATCH', 'the server turned the mail off - every native copy is forgotten');
          forgetEveryNativeMailCopy();
        }
      }
      if (!pageSettled && (run || pageFactsSettled(facts))) {
        pageSettled = true;
        // A run claims the watch itself (`runExclusive`); with none, the watch is handed on.
        if (!run) announceAndroidPageReplaced();
      }
      const mailOff = facts.mailKnown && !facts.mailOn;
      if (!mailOff && facts.client) applyNativeCopy(facts, previous, facts.client);
    }
    if (isIosTauriRuntime()) {
      const flag = backgroundRefreshWanted(facts, previous);
      if (flag !== null) {
        void writeMailRefreshFlag(flag, 'a fact changed');
        // The SAME fact asks the server for its periodic mail-check push (iOS path A, lot 4c): the
        // flag decides whether a woken process checks, the subscription whether the server wakes it.
        setMailCheckWanted(flag);
      }
      announceIosRefreshReady(facts);
    }
  };

  /** Arms or erases the native watcher's sealed copy when what decides it changed (lot 4b). */
  const applyNativeCopy = (
    facts: WatchFacts,
    previous: MailSessionState['kind'] | null,
    client: MailClient
  ) => {
    const want = nativeWatchWanted(facts, previous);
    if (want === null) return;
    const key = `${client.userId}|${want}|${factsKey(facts)}|${facts.remembered}`;
    if (key === lastNativeKey) return;
    lastNativeKey = key;
    if (!want) {
      void eraseNativeMailPassword(client.userId);
      return;
    }
    void armNativeCopyIfCurrent(client, () => lastNativeKey === key);
  };

  runEndedListener = (client, reason) => {
    if (!running || running.client !== client || !lastFacts) return;
    Log.i('MAIL-WATCH', `the run ended by itself (${reason}) - released until a fact changes`);
    const ended = running;
    running = null;
    ended.lock.abort();
    endedBy = { client, key: factsKey(lastFacts) };
    holdService(false);
    if (isAndroidTauriRuntime()) releaseAndroidMailWatch();
  };

  // iOS: the waiting loop runs on screen only (see WatchFacts.loopAllowed) - told by the event.
  const onScreenAtStart = isAppOnScreen();
  let appOnScreen = $state(onScreenAtStart);
  if (isIosTauriRuntime()) {
    // What a launch reports - read on a COLD background launch by the system (device-verification
    // MAIL-N 3.5): `hidden` there keeps the loop off and lets only the one check run.
    Log.i(
      'MAIL-WATCH',
      `iOS start: on screen ${onScreenAtStart}, visibilityState ${typeof document === 'undefined' ? 'none' : document.visibilityState}`
    );
    onAppScreenChange((onScreen) => (appOnScreen = onScreen));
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
        state: client ? client.store.sessionState.kind : 'signed_out',
        eligible: client ? client.store.eligibility === 'eligible' : false,
        remembered:
          client?.store.sessionState.kind === 'ready'
            ? client.store.sessionState.remembered
            : false,
        signedIn: currentUserId() !== null,
        loopAllowed: !isIosTauriRuntime() || appOnScreen,
      };
      untrack(() => apply(facts));
    });
  });

  if (isAndroidTauriRuntime() && typeof window !== 'undefined') {
    // The document before this one is gone: `apply` settles its watch once the facts are read (a run
    // claims it; with none, `page` hands an armed watch to native, or ends an unarmed one).
    window.addEventListener(NATIVE_MAIL_EVENT, (event) => {
      const detail = (event as CustomEvent<{ kind?: string; code?: string }>).detail ?? {};
      Log.i(
        'MAIL-WATCH',
        `service: ${detail.kind ?? 'unreadable'}${detail.code ? ` (${detail.code})` : ''}`
      );
      if (detail.kind === 'started' && detail.code === 'page' && !running) {
        // A page start that raced a stop: the watch it was for is gone, so it goes too. A NATIVE
        // start is the watch with no page (boot, a restart) - this page claims it when it runs.
        serviceHeld = false;
        stopAndroidMailService('started with no watch running');
        return;
      }
      if (detail.kind === 'armed' && detail.code === 'failed') {
        // The copy was not sealed (a forget came first, the storage locked, a write failed): the
        // next apply decides again rather than believing it armed.
        lastNativeKey = null;
        return;
      }
      if (detail.kind === 'failed' || detail.kind === 'stopped') {
        serviceHeld = false;
        serviceRefusedOffScreen = detail.code === 'off-screen';
      }
    });
    // Android refuses a foreground service started from the background: the next return on screen
    // asks again - told by that event, never by a timer.
    onAppScreenChange((onScreen) => {
      if (!onScreen || !serviceRefusedOffScreen || !lastFacts) return;
      serviceRefusedOffScreen = false;
      Log.i('MAIL-WATCH', 'back on screen after an off-screen refusal - asking the service again');
      apply(lastFacts);
    });
  }

  if (isIosTauriRuntime() && typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>)[IOS_REFRESH_HOOK] = () => {
      // ON SCREEN THE LOOP IS THE WATCH: a wake that lands while it runs (a mail-check push to an
      // app in the foreground) reads nothing, so the loop and a check never read the cursor at once.
      if (running) {
        Log.i('MAIL-WATCH', 'background refresh: the watcher is running - its loop reads');
        return Promise.resolve<BackgroundRefreshAnswer>('done');
      }
      return joinBackgroundRefresh(lastFacts);
    };
    (window as unknown as Record<string, unknown>)[IOS_REFRESH_ABORT_HOOK] = () =>
      abortBackgroundRefresh('the native budget expired');
  }
}

/** The background check in flight, which a second wake joins, and what ends it. */
let backgroundCheck: { answer: Promise<BackgroundRefreshAnswer>; abort: AbortController } | null =
  null;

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
  ) => Promise<BackgroundRefreshAnswer> = backgroundRefresh
): Promise<BackgroundRefreshAnswer> {
  if (backgroundCheck) {
    Log.d('MAIL-WATCH', 'background refresh: a check is running - this wake joins it');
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
  backgroundCheck = { answer, abort };
  return answer;
}

/**
 * Ends the background check in flight: its joined answer settles `failed` at once and the next wake
 * runs a check of its own. Called by the native side when the budget of the wake that asked expired
 * (`CanariRunMailCheck`'s expiry, `canari_ios.mm`). Idempotent.
 */
export function abortBackgroundRefresh(why: string): void {
  if (!backgroundCheck || backgroundCheck.abort.signal.aborted) {
    Log.d('MAIL-WATCH', `background refresh: ${why} - no check in flight`);
    return;
  }
  Log.w('MAIL-WATCH', `background refresh: ${why} before the check settled - it is abandoned`);
  backgroundCheck.abort.abort();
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
    try {
      if (!(await client.session.resume())) {
        Log.i('MAIL-WATCH', 'background refresh: the mailbox needs its password - nothing read');
        return 'not_ready';
      }
    } catch (err) {
      Log.w('MAIL-WATCH', `background refresh: the mailbox did not open (${String(err)})`);
      return 'not_ready';
    }
  }
  if (signal?.aborted) {
    Log.i('MAIL-WATCH', 'background refresh: abandoned while the mailbox opened - nothing read');
    return 'failed';
  }
  // ONE check, never the waiting loop: off screen, `loopAllowed` keeps the controller from starting
  // it when the session below turns ready, so no wait set is created for a frozen app.
  const outcome = await watcherOf(client).checkOnce();
  Log.i('MAIL-WATCH', `background refresh: ${outcome}`);
  return outcome;
}
