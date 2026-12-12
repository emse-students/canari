import { untrack } from 'svelte';
import { mailTabMode } from '$lib/stores/appVersionCheck.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import { gatewayUrl } from '$lib/utils/apiUrl';
import { onAppScreenChange } from '$lib/utils/appForeground';
import { isIosTauriRuntime } from '$lib/utils/appVersion';
import { Log } from '$lib/utils/Log';
import { mailStreamOpener, platformTransport } from './connect';
import { MailApi } from './mailApi';
import { classifyMailFailure, type MailErrorKind } from './mailErrors';
import { canariMailContext } from './mailContext';
import { MailSession, type MailContext, type MailSoap } from './mailSession';
import { registerMailSignOut } from './mailSignOut';
import { normalizeMailAddress } from './eligibility';
import { mailCopyFor } from './mailLocalCopy';
import { mailDraftStoreFor, type MailDraftStore } from './mailLocalDraft';
import { forgetMailNoticeTaps } from './mailNotify';
import { MailOutbox, mailFailureWaits } from './mailOutbox.svelte';
import { endShownMailNotices } from './mailShownNotices';
import { MailStore } from './mailStore.svelte';
import { hasRememberedMailPassword, readRememberedMailPassword } from './sealedMailPassword';
import { onSchoolMailWritten } from '$lib/stores/auth';
import { ZimbraSoapClient } from './soapClient';
import { loadMailTlsEngine } from './tlsConnection';

/**
 * THE MAIL CLIENT OF THE SIGNED-IN CANARI ACCOUNT, AND WHETHER ITS TAB IS SHOWN
 * (docs/wiki/mail-client-transport.md#as-built---lot-3; D10, D12).
 *
 * ONE {@link MailClient} per Canari account: the session, the API over it and the store the screens
 * read. It is built for the account signed in and REPLACED when that account changes - the previous
 * mailbox signed out first - so a mailbox is never shown under another Canari account's name. The
 * Canari sign-out ends it through `mailSignOut.ts`.
 *
 * THE TAB (D10) IS SHOWN WHEN TWO FACTS AGREE: the server's switch `mail_mode` is `on` (D12, read from
 * `/api/version`, off by default) and the account's address is not off the school domains (D1: an
 * eligible address, or none known yet - the sign-in then asks for it). Before either is known the
 * tab is hidden - never shown and then withdrawn.
 */

/** The session, the API and the store of one Canari account's mailbox. */
export class MailClient {
  readonly userId: string;
  readonly session: MailSession;
  readonly api: MailApi;
  readonly store: MailStore;
  /** What is owed to the mailbox (sends, folder actions), sealed on the device until the server has it. */
  readonly outbox: MailOutbox;

  /** Whether {@link readEligibility} has answered once: before that the tab is not drawn at all. */
  eligibilityRead = $state(false);

  /** Stops {@link retireConnectionOffScreen}'s subscription; called by {@link end}. */
  private stopFollowingScreen: (() => void) | null = null;
  /** Stops {@link followReconnect}'s subscriptions; called by {@link end}. */
  private stopFollowingReconnect: (() => void) | null = null;
  private readonly stopFollowingSession: () => void;
  private readonly stopFollowingOutbox: () => void;
  /** Why the last {@link warmUp} did not open the mailbox (`null`: it did, or none ran). */
  private lastOpenFailure: MailErrorKind | null = null;

  constructor(
    soap: MailSoap,
    private readonly context: MailContext,
    private readonly storage: Storage = localStorage
  ) {
    this.userId = context.userId;
    this.session = new MailSession(soap, context, storage);
    this.api = new MailApi(this.session);
    const deviceKey = () => context.deviceKey();
    this.outbox = new MailOutbox({
      userId: this.userId,
      deviceKey,
      api: this.api,
      drafts: (mailbox) => this.draftStore(mailbox),
      storage,
      queueMailbox: () => {
        const state = this.session.state;
        if (state.kind === 'ready') {
          return state.remembered ? normalizeMailAddress(state.account.address) : null;
        }
        const shown = this.store.deviceAccount;
        return shown ? normalizeMailAddress(shown.address) : null;
      },
      readyMailbox: () => {
        const state = this.session.state;
        return state.kind === 'ready' ? normalizeMailAddress(state.account.address) : null;
      },
      notReadyCause: () => this.lastOpenFailure ?? 'not_signed_in',
    });
    this.store = new MailStore(this.api, this.session, undefined, {
      copyFor: (mailbox) => mailCopyFor(this.userId, deviceKey, mailbox, storage),
      outbox: this.outbox,
    });
    // THE SESSION TURNING READY IS THE EVENT THAT REPLAYS what is owed (a sign-in, a resume, a renewal).
    this.stopFollowingSession = this.session.onState((state) => {
      if (state.kind === 'ready') void this.outbox.drain();
    });
    this.stopFollowingOutbox = this.outbox.onEvent((event) => {
      if (event.kind === 'acts_settled') void this.store.afterReplay();
    });
  }

  /**
   * Reads D1 from the account's own address (`MailStore.loadEligibility`) and marks it read. Before
   * this answers, the tab is neither shown nor withdrawn - it is simply not drawn yet.
   */
  async readEligibility(): Promise<void> {
    await this.store.loadEligibility();
    this.eligibilityRead = true;
  }

  /**
   * The kept mails being written in `mailbox` (`mailLocalDraft.ts`), sealed under the device key
   * - which stays inside this folder: the composer gets save, load and clear, never the key.
   */
  draftStore(mailbox: string): MailDraftStore {
    return mailDraftStoreFor(this.userId, () => this.context.deviceKey(), mailbox);
  }

  /** The account's own school address, as the sign-in screen prefills it (`null`: not handed yet). */
  ownAddress(): Promise<string | null> {
    return this.context.mailAddress();
  }

  /**
   * Opens the mailbox from the remembered password when there is one, then loads the folder tree
   * (the inbox badge). Nothing remembered leaves the session signed out, quietly: the sign-in
   * screen asks when the tab is opened. Never throws - a failure is the store's to show.
   */
  async warmUp(): Promise<void> {
    Log.d('MAIL', 'warm up');
    const started = performance.now();
    // THE DEVICE COPY DOES NOT WAIT FOR THE NETWORK: it is sealed under the device key, so it is drawn
    // as soon as the key is held, in parallel with the resume, and the session's answer replaces it.
    const copyDrawn = this.drawCopyWhileResuming(started);
    try {
      const resumed = await this.session.resume();
      await copyDrawn;
      if (resumed) {
        const ready = performance.now() - started;
        await this.store.ensureFolders();
        Log.i(
          'MAIL',
          `timing: session ready ${Math.round(ready)} ms, folder tree ${Math.round(performance.now() - started)} ms after the warm-up began (copy drawn: ${this.copyDrawnMs === null ? 'none' : `${this.copyDrawnMs} ms`})`
        );
      } else {
        this.store.dropDeviceCopy();
      }
      this.lastOpenFailure = null;
    } catch (err) {
      await copyDrawn;
      const failure = classifyMailFailure(err);
      this.lastOpenFailure = failure.kind;
      // A copy drawn while resuming stays only when the NETWORK is what failed (shown as offline then).
      if (!mailFailureWaits(failure.kind)) this.store.dropDeviceCopy();
      this.store.error = failure;
      Log.w(
        'MAIL',
        `the mailbox did not open from the remembered password (${failure.kind}, ${failure.code})`
      );
      // The network is what failed, and the password is remembered: the copy kept on this device is
      // shown, and what is done there is owed until the mailbox answers (decision 14).
      if (mailFailureWaits(failure.kind)) {
        // Set directly: the copy may already be drawn (spinner on) and a second draw may return false.
        this.store.resuming = false;
        await this.store.showDeviceCopy(await this.rememberedMailbox());
      }
    }
  }

  /** Milliseconds from the warm-up's start to the copy being drawn, for the timing line (`null`: none). */
  private copyDrawnMs: number | null = null;

  /**
   * Draws the device copy while the session resumes (never throws). Nothing is drawn when the session
   * is already open, when the device key is not held yet (the key's arrival warms up again,
   * `resumeOnDeviceKey`), or when no mailbox is remembered.
   */
  private async drawCopyWhileResuming(started: number): Promise<void> {
    try {
      if (this.session.state.kind === 'ready') return;
      const mailbox = await this.rememberedMailbox();
      if (!mailbox) {
        Log.d('MAIL', 'no device copy drawn before the session: no mailbox readable yet');
        return;
      }
      if (await this.store.showDeviceCopy(mailbox, true)) {
        this.copyDrawnMs = Math.round(performance.now() - started);
        Log.i('MAIL', `timing: the device copy was drawn ${this.copyDrawnMs} ms into the warm-up`);
      }
    } catch (err) {
      Log.w('MAIL', 'ERROR: the device copy could not be drawn while resuming', err);
    }
  }

  /** The mailbox whose password is remembered on this device, or `null` (none, or the key not held). */
  private async rememberedMailbox(): Promise<string | null> {
    const key = this.context.deviceKey();
    if (!key) return null;
    const read = await readRememberedMailPassword(this.userId, key, this.storage);
    return read.kind === 'opened' ? normalizeMailAddress(read.remembered.account) : null;
  }

  /**
   * The app came back on screen, or connectivity was PROVEN again (`connectivity.onReconnect`: the
   * first answered request after an unreachable spell) - each a reason to TRY: a mailbox shown from
   * the device copy tries to open, an open one replays what it owes. The browser's `online` event is
   * deliberately NOT followed: it fires before DNS works, the one retry it bought failed as
   * `unreachable` and nothing retried again until a background-to-foreground cycle (1.9.0-alpha.7,
   * Mi 9T, 2026-12-07). `navigator.onLine` proves nothing; the app's own answer does, with no timer.
   */
  followReconnect(): void {
    this.stopFollowingReconnect?.();
    const reconnect = (why: string) => {
      const kind = this.session.state.kind;
      if (kind === 'ready') {
        Log.d('MAIL', `${why}: what is owed is replayed`);
        void this.outbox.drain();
      } else if (this.store.deviceAccount) {
        Log.d('MAIL', `${why}: the mailbox shown offline tries to open`);
        void this.warmUp();
      } else if (
        (kind === 'signed_out' || kind === 'unavailable') &&
        hasRememberedMailPassword(this.userId, this.storage)
      ) {
        // A remembered password after a cold start that failed `unreachable` and kept no device copy:
        // the session is resumed through the same path as the cold start. A member who never signed
        // in to mail has nothing to resume and is left without a line at every screen edge.
        Log.d('MAIL', `${why}: the mailbox is not open, resuming it from the remembered password`);
        void this.warmUp();
      } else if (kind === 'signed_out' || kind === 'unavailable') {
        // Nothing remembered: mail was never opened on this device, so there is nothing to resume.
        return;
      } else {
        Log.w('MAIL', `${why}: nothing resumed, the session is ${kind} and waits for the member`);
      }
    };
    const stopScreen = onAppScreenChange((onScreen) => {
      if (onScreen) reconnect('the app came back on screen');
    });
    const stopReachable = connectivity.onReconnect(() => reconnect('connectivity is proven again'));
    this.stopFollowingReconnect = () => {
      stopScreen();
      stopReachable();
    };
  }

  /**
   * Retires the screens' connection AT EVERY SCREEN EDGE, the leave and the return
   * (`ZimbraSoapClient.retire`): off screen the process may be frozen and the network path cut
   * without a word, so no connection opened before an edge is proven alive after it - one the page
   * opened off screen (an iOS background refresh, a watcher's delta, a renewal) included. A request
   * written on a silently dead one fails only once the kernel gives up, ~2 min on the bench Mi 9T
   * (1.8.4-alpha.7, 2026-11-30). The calls in flight finish; the next call opens a fresh connection.
   * On the web and the desktop the same code follows `visibilitychange`: a hidden tab's connection
   * is retired too, which costs one handshake on its return and nothing else.
   */
  retireConnectionOffScreen(retire: (reason: string) => void): void {
    this.stopFollowingScreen?.();
    this.stopFollowingScreen = onAppScreenChange((onScreen) => {
      retire(onScreen ? 'the app came back on screen' : 'the app left the screen');
    });
  }

  /**
   * Signs the mailbox out and stops the store following it. `keepRemembered` keeps the sealed
   * password (the server's switch turned off only - `MailSession.signOut`).
   */
  async end(
    reason: string,
    options: { keepRemembered?: boolean; keepOwedMail?: boolean } = {}
  ): Promise<void> {
    Log.d('MAIL', `mail client ended (${reason})`);
    this.stopFollowingScreen?.();
    this.stopFollowingScreen = null;
    this.stopFollowingReconnect?.();
    this.stopFollowingReconnect = null;
    this.stopFollowingSession();
    this.stopFollowingOutbox();
    // Signed out FIRST: the store still follows the session, so the sign-out empties it (its
    // `signed_out` reset) before it stops listening.
    await this.session.signOut(options);
    this.store.dispose();
  }
}

/** The production client of `userId`: the platform's transport (D4), TLS in the client (D3). */
function buildClient(userId: string): MailClient {
  const soap = new ZimbraSoapClient(mailStreamOpener(platformTransport(gatewayUrl())));
  const client = new MailClient(
    soap,
    canariMailContext(userId, () => globalSession.deviceKeyB64 || null)
  );
  client.retireConnectionOffScreen((reason) => soap.retire(reason));
  client.followReconnect();
  // THE TLS WASM IS FETCHED WHILE THE ELIGIBILITY IS READ, not after the first request is queued: a
  // mailbox remembered here WILL open, and the ~0.6 s download used to sit in the path of every reload.
  if (hasRememberedMailPassword(userId, localStorage)) {
    Log.d(
      'MAIL',
      'a mailbox is remembered: the mail-tls WASM is fetched ahead of its first request'
    );
    // Offline is an expected state here (the load already logged its own failure at warn level):
    // the prefetch only notes that the first call will ask again.
    loadMailTlsEngine().catch(() =>
      Log.d('MAIL', 'the mail-tls WASM was not fetched ahead (the first call asks again)')
    );
  }
  return client;
}

let current = $state<MailClient | null>(null);
let unregister: (() => void) | null = null;

/** Ends the current client, if any (a Canari sign-out, an account switch, the switch off). */
async function endCurrent(
  reason: string,
  options: { keepRemembered?: boolean; keepOwedMail?: boolean } = {}
): Promise<void> {
  const client = current;
  if (!client) return;
  current = null;
  unregister?.();
  unregister = null;
  void forgetMailNoticeTaps();
  // iOS: the notices this account's page posted go with its client - no watcher of it will take
  // them down once it has ended (`mailShownNotices.ts`).
  if (isIosTauriRuntime()) void endShownMailNotices(client.userId);
  await client.end(reason, options);
}

/**
 * The client of `userId`, built on first use; the client of a previous account is ended first.
 * `build` is the production client unless a caller (the dev preview, a test) hands its own.
 */
function mailClientFor(
  userId: string,
  build: (userId: string) => MailClient = buildClient
): MailClient {
  if (current?.userId === userId) return current;
  if (current) {
    Log.i('MAIL', 'the canari account changed - the previous mailbox is signed out');
    void endCurrent('account switch');
  }
  const client = build(userId);
  current = client;
  unregister = registerMailSignOut((reason, options) => endCurrent(reason, options));
  return client;
}

/** The client of the account signed in now, when one was built. Reactive. */
export function currentMailClient(): MailClient | null {
  return current;
}

/**
 * Whether the Mail tab is shown (D10): the server's switch is on (D12) AND the account's eligibility
 * has been read and says ELIGIBLE (D1): the account's school address is known on this device. No
 * address yet (`unknown`, signed in before the claim) hides it too - the feed offers the MiConnect
 * sign-in that stores it ({@link mailActivationDue}; owner, 2026-12-08, reversing 2026-11-29's "no
 * address yet shows the tab"). Reactive: a bar that reads it follows both.
 */
export function mailTabVisible(): boolean {
  if (mailTabMode() !== 'on') return false;
  const client = current;
  return (
    client !== null &&
    client.userId === currentUserId() &&
    client.eligibilityRead &&
    client.store.eligibility === 'eligible'
  );
}

/**
 * Whether the feed offers "Activer le mail" (owner, 2026-12-08): the switch is on and the account's
 * eligibility was read as `unknown` - signed in before the claim, so no address and no "never"
 * stored on this device. `not_eligible` (NO_SCHOOL_MAIL, or an address off the domains) is never
 * offered anything. Reactive.
 */
export function mailActivationDue(): boolean {
  if (mailTabMode() !== 'on') return false;
  const client = current;
  return (
    client !== null &&
    client.userId === currentUserId() &&
    client.eligibilityRead &&
    client.store.eligibility === 'unknown'
  );
}

/** The inbox's unread count, the tab's badge (D10); 0 while the tab is hidden. Reactive. */
export function mailInboxUnread(): number {
  return mailTabVisible() ? (current?.store.inboxUnread ?? 0) : 0;
}

/**
 * Whether {@link mailInboxUnread} is the real count: the mailbox's folders are listed with the inbox. False before
 * that, when a 0 means "not loaded" and not "all read" (the tab's seen baseline waits on it).
 */
export function mailInboxKnown(): boolean {
  return mailTabVisible() && (current?.store.folders.some((f) => f.role === 'inbox') ?? false);
}

let watching = false;

/**
 * Starts following the signed-in account and the server's switch, ONCE per document: with the
 * switch on and an account signed in, its client is built, its eligibility read from its own address,
 * and - when eligible - its mailbox opened from a remembered password so the badge has a count. Called
 * by the navigation bars, which are what the tab lives in.
 */
export function watchMailTab(): void {
  if (watching) return;
  watching = true;
  // The new-mail notifications follow the same client (lot 4). Loaded apart: it imports this module.
  void import('./mailWatch.svelte')
    .then((watch) => watch.watchMailNotifications())
    .catch((err: unknown) =>
      Log.w('MAIL', `ERROR: the new-mail watch could not be loaded (${String(err)})`)
    );
  $effect.root(() => {
    $effect(() => {
      const userId = currentUserId();
      const on = mailTabMode() === 'on';
      // Only the account and the switch are this effect's dependencies: what the client reads and
      // writes as it opens is not, or every state change would open it again.
      untrack(() => followMailSwitch(userId, on));
    });
    // A MiConnect sign-in WROTE THE SCHOOL ADDRESS: the same user id keeps the same client, so its
    // eligibility, read once, would stay `unknown` (the card kept, the tab hidden) until a restart.
    // The adoption is the event; the eligibility is read again, no timer. Native deep-link callback
    // and web alike.
    onSchoolMailWritten(() => void rereadEligibility());
    // THE KEY'S ARRIVAL IS THE EVENT: a cold start opens the mailbox before the Canari unlock has
    // put the device key in memory, which reads `device_locked`. Its only dependency is whether the
    // key is held, so the remembered mailbox resumes the moment it is - no timer, no retry loop.
    $effect(() => {
      const keyHeld = Boolean(globalSession.deviceKeyB64);
      untrack(() => resumeOnDeviceKey(keyHeld));
    });
  });
}

/**
 * Reads the current client's eligibility again after a MiConnect sign-in stored (or cleared) the
 * school address, and opens a remembered mailbox when it is now eligible, as {@link openTabOf} does.
 * Exported for its test.
 */
export async function rereadEligibility(): Promise<void> {
  const client = current;
  if (!client) return;
  Log.d('MAIL', 'the school address was written: the eligibility is read again');
  try {
    await client.readEligibility();
    if (current !== client) return;
    if (client.store.eligibility !== 'not_eligible' && client.session.state.kind === 'signed_out') {
      await client.warmUp();
    }
  } catch (err) {
    Log.w('MAIL', `ERROR: the eligibility could not be read again (${String(err)})`);
  }
}

/**
 * Resumes the current mailbox from its remembered password once the device key is held, when the
 * session asked for the password ONLY because the key was not held yet (`device_locked`): what was
 * missing is now present, so the ask is answered without the member. Any other state is left as it
 * is - a mailbox already open, a password refused, nothing remembered. Exported for its test.
 */
function resumeOnDeviceKey(keyHeld: boolean): void {
  const client = current;
  if (!keyHeld || !client) return;
  const state = client.session.state;
  if (state.kind !== 'needs_password' || state.reason !== 'device_locked') return;
  Log.i('MAIL', 'the device key is held now - the remembered mailbox is resumed');
  void client.warmUp();
}

/**
 * One step of {@link watchMailTab}, for the account signed in now and the server's switch. The
 * switch turned OFF ends a client already built (review M5): its session signed out on the server,
 * its socket closed - "off, nothing of the mail runs" holds for a client opened while it was on.
 * The sealed remembered password is KEPT (decided, lead 2026-11-27): the switch is a kill switch,
 * not the reader's choice to forget, so the mailbox resumes when it is turned back on. On, with an
 * account, that account's client is opened for the tab.
 */
export function followMailSwitch(
  userId: string | null,
  on: boolean,
  build: (userId: string) => MailClient = buildClient
): void {
  if (!on) {
    if (current) {
      Log.i('MAIL', 'the mail switch is off - the open mailbox is ended');
      void endCurrent('mail switched off', { keepRemembered: true });
    }
    return;
  }
  if (!userId) return;
  openTabOf(userId, build);
}

/**
 * Builds `userId`'s client, reads its eligibility, and opens a remembered mailbox for the badge - for
 * an eligible address AND for none known (a typed one may be remembered); never for an ineligible one.
 */
function openTabOf(userId: string, build: (userId: string) => MailClient): void {
  const client = mailClientFor(userId, build);
  void (async () => {
    await client.readEligibility();
    // The switch turned off, or the account changed, while eligibility was read: this client was
    // ended, and opening its mailbox now would sign in a session nothing will ever end.
    if (current !== client) {
      Log.d('MAIL', 'the mail client was ended while its eligibility was read - not opened');
      return;
    }
    const eligibility = client.store.eligibility;
    if (eligibility === 'not_eligible') {
      Log.d('MAIL', 'the mail tab stays hidden (not an eligible address)');
      return;
    }
    // `unknown` (no school address on this device) is warmed up too: a member who TYPED the address
    // and ticked "Se souvenir" has a sealed entry to resume from (D6); with nothing remembered the
    // resume is a no-op and the sign-in asks.
    Log.d(
      'MAIL',
      eligibility === 'unknown'
        ? 'the mail tab stays hidden (no school address on this device: the feed offers the MiConnect sign-in)'
        : 'the mail tab is shown'
    );
    if (client.session.state.kind === 'signed_out') await client.warmUp();
  })();
}
