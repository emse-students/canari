/**
 * Reactive composable owning the full chat session lifecycle:
 * MLS initialisation, WebSocket connection, reconnection, biometric enroll,
 * device sync, backup export/import, dev-tool helpers, and logout.
 *
 * This file is intentionally thin: reactive state, SessionContext construction,
 * and delegation to the session/* sub-modules.
 */
import { onAccountSuspended } from '$lib/stores/accountSuspension';
import { deliveryUrl } from '$lib/utils/apiUrl';
import { RECONNECT_DELAYS_MS } from '$lib/utils/reconnectBackoff';
import { createMlsService } from '$lib/mlsService';
import type { IMlsService } from '$lib/mlsService';
import type { IStorage } from '$lib/db';
import { SvelteMap } from 'svelte/reactivity';
import {
  setTabLeaderPromotedHandler,
  markPromotionReload,
  setTabLeaderDemotedHandler,
  setTabLeadEligibility,
  getIsTabLeader,
} from '$lib/utils/chat/connection';
import { CallService } from '$lib/services/CallService';
import {
  clearPendingCallAccept,
  markConnectionCaughtUp,
  setPendingCallAcceptHandler,
  setSessionCaughtUp,
} from '$lib/stores/pendingCallAccept';
import { isTauriRuntime } from '$lib/utils/openExternal';
import { releaseAsksAwaitingLink } from '$lib/utils/graine/parkedAsks';

import type { MlsFatalErrorKind, SessionContext } from './session/sessionTypes';
import type { PinIntent } from './session/pinUnlock';
export type { ChatSessionCallbacks } from './session/sessionTypes';

import {
  loginImpl,
  prefetchPinSaltImpl,
  endSessionImpl,
  endLostSessionImpl,
  settleSessionEndByRevocationImpl,
  endVisitorSessionImpl,
  nativeStorageLoginImpl,
  biometricLoginImpl,
  callAnswerLoginImpl,
  verifyPinForHeldLockImpl,
  atRestKeyIsHardwareHeldImpl,
  resetDeviceAsFreshImpl,
  rollbackDeviceResetImpl,
  adoptUnsettledDeviceResetImpl,
  stageDeviceResetImpl,
  wipeDeletedAccountImpl,
  releaseDeletedAccountImpl,
  recoverPinImpl,
  changePinImpl,
  resealAfterResetElsewhereImpl,
  resealAppliesImpl,
  pinResetElsewhereSuspectedImpl,
} from './session/sessionAuth';
import {
  dismissBiometricPromptImpl,
  enrollBiometricImpl,
  disableBiometricImpl,
} from './session/sessionBiometrics';
import {
  attemptReconnectImpl,
  pauseConnectionImpl,
  stopConnectionForSuspensionImpl,
  resumeConnectionImpl,
  scheduleReconnectImpl,
} from './session/sessionConnection';
import { exportBackupImpl, importBackupImpl, restoreAfterImport } from './session/sessionBackup';
import { createMlsHolder } from './session/mlsHolder';
import {
  describeLeadHolds,
  leadHoldsInFlight,
  onLeadHoldsReleased,
} from '$lib/mls-client/leadHolds';
import { createLeadPublisher } from '$lib/mls-client/leadPublisher';
import { endNativeMlsSession } from '$lib/utils/nativeMlsSession';
import { setMlsReady } from './session/mlsReadiness';
import {
  sessionDelegationReadiness,
  setDelegationReadiness,
  carryTabCommitRequesterAcrossReload,
} from '$lib/utils/chat/tabCommitDelegation';
import { processDeviceInvitationsLocally } from './session/sessionAuth';
import {
  leadershipChanged,
  publishLeaderLink,
  startLeaderLink,
} from '$lib/mls-client/tabLeaderLink.svelte';
import { rememberSelectionForReload } from '$lib/utils/chat/selectionAcrossReload';
import { installJoinPush } from '$lib/utils/chat/joinPush';
import { createBootPhase, type BootPhase } from './session/bootPhase';
import { appendLog } from '$lib/utils/sessionLog';
import { keyChangeRunning, whenKeyChangesSettled } from '$lib/db/keyChangeInFlight';

/** Creates and returns the reactive chat session store covering login, MLS init, WebSocket, biometrics, device sync and backup. */
export function useChatSession() {
  // ── Identity ──────────────────────────────────────────────────────────────
  let userId = $state('');
  let pin = $state('');
  /** What `pin` is for: `create` only from a confirmed first setup ({@link PinIntent}). */
  let pinIntent = $state<PinIntent>('unlock');
  let deviceKeyB64 = $state('');
  let myDeviceId = $state('');
  let loginError = $state('');

  // ── Session status ────────────────────────────────────────────────────────
  let isLoggedIn = $state(false);
  /** The boot phase and its owning login (`bootPhase.ts`); `isLoggedIn` is its `mlsReady`. */
  let bootPhase = $state<BootPhase>('signed-out');
  const phaseMachine = createBootPhase((next) => {
    bootPhase = next;
  });
  let isWsConnected = $state(false);
  /**
   * True when the session was unlocked with no access token because the device had no network.
   * The local store is fully readable and the outbox accepts writes; only the transport is
   * missing. `promoteOfflineSession` clears it on the first successful token.
   */
  let isOfflineSession = $state(false);

  // ── Services ──────────────────────────────────────────────────────────────
  /** The MLS client and its retirement at a sign-out - see `mlsHolder.ts`. */
  const mlsHolder = createMlsHolder(
    () => {
      if (typeof window === 'undefined') throw new Error('MLS unavailable outside browser context');
      const svc = createMlsService();
      // INSTALLED WITH THE SERVICE, so no Welcome it delivers - an Add, or the owed-Welcome drain of
      // a resume or the first connection - can precede it (`joinPush.ts`). The session is read at
      // each delivery's announcement, and a delivery of a client the holder let go of (a sign-out,
      // an account switch) pushes nothing.
      installJoinPush(svc, {
        session: () => ({ account: userId, storage, deviceKeyB64 }),
        isCurrent: () => mlsHolder.current() === svc,
        log: appendLog,
      });
      return svc;
    },
    // A sign-out and an account switch keep `mls.bin` for the account's next sign-in.
    (reason) => endNativeMlsSession(reason, { sweepState: false })
  );
  /** The client the current `callService` was built over, so a retired one is never kept. */
  let callServiceMls: IMlsService | null = null;
  let storage: IStorage | null = $state(null);
  let callService = $state<any>(null);
  let callState = $state<any>('idle');
  /** Ends the subscription of the CURRENT call service's state feed (see `ensureCallService`). */
  let unsubscribeCallState: (() => void) | null = null;

  // ── Reconnection bookkeeping ──────────────────────────────────────────────
  /**
   * Backoff ladder for the reconnect loop. THE LAST ENTRY IS A STEADY STATE, NOT A LAST ATTEMPT: the
   * loop never gives up, because only a proof may end it (logged out, or a 401/403 on the refresh
   * cookie) and a repeated transport failure is not one. See `scheduleReconnectImpl` for the
   * measurement that removed the old 20-attempt circuit (WP-RECONNECT-1).
   */
  const RECONNECT_DELAYS = [...RECONNECT_DELAYS_MS];
  /** Index into RECONNECT_DELAYS; reset to 0 by a successful connect and by resumeConnection. */
  let reconnectAttempts = 0;
  /** welcome_requests received while the target group was not yet ready.
   *  Reprocessed immediately when onGroupReady() fires for that groupId. */
  const deferredWelcomeRequests = new SvelteMap<
    string,
    Array<{ requesterUserId: string; requesterDeviceId: string }>
  >();
  let isReconnecting = false;
  /** Set by `pauseConnection`, cleared by `resumeConnection` - see `SessionContext.isConnectionPaused`. */
  let isConnectionPaused = false;
  let isSyncing = false;
  /** True when this tab is the MLS leader (holds the WebSocket). Reactive for the UI. */
  let isTabLeaderState = $state(false);
  /** Latest session callbacks for tab-leader promotion → WebSocket reconnect. */
  let tabLeaderSessionCb: import('./session/sessionTypes').ChatSessionCallbacks | null = null;

  // ── Backup status ─────────────────────────────────────────────────────────
  let isExporting = $state(false);
  let isImporting = $state(false);
  let isLoginInProgress = false; // plain boolean - guards against concurrent login() calls
  let isWipingRevokedDevice = false; // plain boolean - a login must not race the wipe that erases it
  /** True from MLS unlock until the full startup login path finishes (messaging catch-up). */
  let isMessagingInitializing = $state(false);

  // ── Fatal MLS errors ──────────────────────────────────────────────────────
  /** Unrecoverable MLS error requiring user action (OOM, private mode, keystore lost). */
  let mlsFatalError = $state<MlsFatalErrorKind | null>(null);

  // Through `apiUrl.ts` rather than re-deriving it: a browser must address its own origin, and
  // this was the third copy of that decision written with the old polarity.
  const historyBaseUrl = deliveryUrl();

  /** Box holding the timers so the sub-modules can mutate them. */
  const timers: SessionContext['timers'] = {
    reconnect: null,
    health: null,
    syncWatchdog: null,
    connectionWatchdog: null,
  };

  /** Returns the current MLS service instance, creating it lazily if needed. */
  function ensureMls(): IMlsService {
    return mlsHolder.ensure();
  }

  /**
   * Builds the call service over the session's CURRENT client, once per (client, account).
   *
   * THE CALL SERVICE FOLLOWS THE SESSION, NOT THE SHELL'S MOUNT: a sign-out then a sign-in as
   * another account in the same process (no app restart) reached an answer on the PREVIOUS
   * account's retired service (`CallServiceRetiredError`), because the shell only rebuilt it on a
   * mount or on a user id appearing off the login routes. It is now also ensured when a login goes
   * live (`setIsLoggedIn(true)`), so the answer path finds the service of the signed-in account.
   * A service not yet bound to an account (built before the login) is kept: it may hold a ring.
   */
  function ensureCallService(log: (msg: string) => void): void {
    // KEYED ON THE CLIENT, NOT ON "ONE EXISTS": after a sign-out retired the previous account's
    // client, a call service built over it would still be sending with that account's device id.
    const svc = ensureMls();
    const servedAccount: string | null = callService?.servedAccount() ?? null;
    const sameAccount = servedAccount === null || !userId || servedAccount === userId;
    if (callServiceMls === svc && sameAccount) return;
    if (!sameAccount) {
      log(
        `[Call] the call service serves another account than the session's - rebuilt (client unchanged=${callServiceMls === svc})`
      );
      // A native answer parked for the PREVIOUS account's ring is that account's: replayed on the
      // new service it would join a call the signed-in account was never rung for.
      clearPendingCallAccept('the call service was rebuilt for another account');
    }
    callServiceMls = svc;
    log(isTauriRuntime() ? 'Initialised in TAURI mode' : 'Initialised in WEB mode (WASM)');
    // The replaced service (an account switch) ends its call locally and withdraws what it told
    // the native ring, so neither outlives it, and it sends nothing more (`CallService.retire`).
    callService?.retire('the session built a new call service over a new client or account');
    // The retired service's state feed must not keep writing the session's call state.
    unsubscribeCallState?.();
    // The session's CURRENT client, read at each use: an answer given at the PIN gate joins on the
    // client the retried login brings up, never on the one this service was built beside - and
    // only while the session holds the account it was built for (`CallServiceRetiredError`).
    callService = new CallService(
      () => ensureMls(),
      () => userId || null
    );
    unsubscribeCallState = callService.callState.subscribe((s: any) => (callState = s));
    // An answer given on the ring is handed to this service as soon as both it and the service
    // exist, whichever comes second: the call screen shows at once, and only its keys wait for the
    // call's own group to be proven current (`pendingCallAccept.ts`, `callGroupCurrent.ts`;
    // calls-answer-group-current.md, "The answer joins on its own group").
    setPendingCallAcceptHandler((why) => callService?.answerFromSystemSurface(why));
  }

  // ── SessionContext construction ───────────────────────────────────────────

  const ctx: SessionContext = {
    // Identity
    getUserId: () => userId,
    setUserId: (v) => {
      userId = v;
    },
    getPin: () => pin,
    getPinIntent: () => pinIntent,
    setPin: (v) => {
      pin = v;
    },
    getDeviceKey: () => deviceKeyB64,
    setDeviceKey: (v) => {
      deviceKeyB64 = v;
    },
    getMyDeviceId: () => myDeviceId,
    setMyDeviceId: (v) => {
      myDeviceId = v;
    },

    // Services
    ensureMls,
    resetMls: (only) => mlsHolder.reset(only),
    retireMls: (finalWrite, why) => mlsHolder.retire(finalWrite, why),
    whenMlsRetired: () => mlsHolder.whenRetired(),
    isMlsRetiring: () => mlsHolder.isRetiring(),
    getStorage: () => storage,
    setStorage: (v) => {
      storage = v;
    },
    getHistoryBaseUrl: () => historyBaseUrl,

    // Flags
    isLoggedIn: () => isLoggedIn,
    getBootPhase: () => bootPhase,
    isLocalReady: () => bootPhase !== 'signed-out',
    enterLocalReady: (loginId) => phaseMachine.enterLocalReady(loginId),
    ownsBootPhase: (loginId) => phaseMachine.owns(loginId),
    dropLocalReadyOf: (loginId) => phaseMachine.dropLocalReadyOf(loginId),
    dropBootPhase: () => phaseMachine.dropAll(),
    setIsLoggedIn: (v) => {
      isLoggedIn = v;
      // THE PHASE RIDES THE FLAG: live is `mlsReady`, down is `signed-out` from either phase.
      if (v) phaseMachine.goLive();
      else phaseMachine.dropAll();
      // The one writer of the flag is the one writer of the awaitable form (`mlsReadiness.ts`).
      setMlsReady(v, v ? mlsHolder.current() : null);
      // A login that goes live brings the call service of ITS account (see `ensureCallService`).
      if (v) ensureCallService(appendLog);
      publishDelegationReadiness();
    },
    isWsConnected: () => isWsConnected,
    setIsWsConnected: (v) => {
      isWsConnected = v;
      // The follower tabs pill reads this tab socket (`tabLeaderLink.svelte.ts`).
      publishLeaderLink(v);
      // A socket that closed has nothing caught up: a native answer waits for the next catch-up.
      if (!v) setSessionCaughtUp(false);
    },
    onConnectionCaughtUp: () => {
      markConnectionCaughtUp(isWsConnected);
      // A seed answer whose send got no answer from the server waits for exactly this: a link that
      // is up and caught up (`parkAskUntilNextLink`).
      if (isWsConnected) void releaseAsksAwaitingLink('the connection caught up');
    },
    getLoginError: () => loginError,
    setLoginError: (v) => {
      loginError = v;
    },
    isReconnecting: () => isReconnecting,
    setIsReconnecting: (v) => {
      isReconnecting = v;
    },
    isConnectionPaused: () => isConnectionPaused,
    setConnectionPaused: (v) => {
      isConnectionPaused = v;
    },
    isOfflineSession: () => isOfflineSession,
    setIsOfflineSession: (v) => {
      isOfflineSession = v;
    },
    isSyncing: () => isSyncing,
    setIsSyncing: (v) => {
      isSyncing = v;
    },
    getIsLoginInProgress: () => isLoginInProgress,
    setIsLoginInProgress: (v) => {
      isLoginInProgress = v;
      publishDelegationReadiness();
    },
    isWipingRevokedDevice: () => isWipingRevokedDevice,
    setWipingRevokedDevice: (v) => {
      isWipingRevokedDevice = v;
    },
    getIsMessagingInitializing: () => isMessagingInitializing,
    setIsMessagingInitializing: (v) => {
      isMessagingInitializing = v;
    },

    // Reconnection
    getReconnectAttempts: () => reconnectAttempts,
    setReconnectAttempts: (v) => {
      reconnectAttempts = v;
    },

    // Services
    getCallService: () => callService,

    // MLS errors
    setMlsFatalError: (v) => {
      mlsFatalError = v;
    },

    // Timers
    timers,
    deferredWelcomeRequests,

    // Tab leader
    setIsTabLeader: (v) => {
      isTabLeaderState = v;
    },
    setTabLeaderSessionCb: (cb) => {
      tabLeaderSessionCb = cb;
    },
    reloadForPromotion: (log) => reloadForPromotion(log),

    // Constants
    RECONNECT_DELAYS,
  };

  // A SUSPENSION CLOSES THE SOCKET AND ENDS THE LADDER (docs/wiki/services/account-suspension.md): an
  // upgraded socket is not asked again by the edge, so the session stops it itself the moment any
  // answer says the account is suspended. One registration for the life of the session object.
  const unregisterSuspensionStop = onAccountSuspended(() => stopConnectionForSuspensionImpl(ctx));

  // ── Handler promotion tab leader ──────────────────────────────────────────

  /**
   * Reloads a page promoted to leader, so the state is read as it now stands. Returns whether a
   * reload was scheduled (none outside a browser).
   */
  function reloadForPromotion(log: (message: string) => void): boolean {
    if (typeof window === 'undefined') {
      log('[TAB] Promoted outside a browser - nothing to reload.');
      return false;
    }
    // The reload releases the lock this tab was just granted; the mark is what lets the page it
    // starts wait in the queue for the lead while no tab serves it, rather than follow a tab only
    // promoted in place meanwhile (`tabLeader.waitForTheLead`).
    markPromotionReload();
    // A gesture this tab handed over as a follower is adopted by the page the reload starts, the
    // leader now, rather than removed as a closed tab's (`tabCommitDelegation.ts`).
    carryTabCommitRequesterAcrossReload();
    // The open conversation is read at the reload, not before: a pick made meanwhile is the one kept.
    setTimeout(() => {
      rememberSelectionForReload(log);
      window.location.reload();
    }, 50);
    return true;
  }

  /**
   * Tells a follower tab's handed-over commits what this session can do (`tabCommitDelegation.ts`),
   * from the two flags this composable is the one writer of - so the readiness follows every login
   * start and every end (success, early return, failure, sign-out), whoever flips the flag.
   */
  /** The session's state, published as the tab's lead and its answer to followers (`leadPublisher.ts`). */
  const leadPublisher = createLeadPublisher({
    setTabLeadEligibility,
    setDelegationReadiness,
    leadHoldsInFlight,
    describeLeadHolds,
    onLeadHoldsReleased,
    warn: (message) => console.warn(message),
  });
  function publishDelegationReadiness(): void {
    leadPublisher.publish(sessionDelegationReadiness(isLoggedIn, isLoginInProgress));
  }

  // This tab has just been handed leadership: the previous leader advanced the MLS ratchet on disk
  // for as long as it lived, while this tab's in-memory client still holds the snapshot it loaded.
  // Sending from it would reuse a generation the peer has already consumed - the message would be
  // dropped on arrival (WP-MULTITAB-1). A reload is the one thing that provably reloads the state
  // as it now stands, and it mirrors what the demotion handler below already does; it costs a
  // second of startup, and the outbox is durable, so nothing queued is lost. A hot
  // `reloadStateFromDisk` on the web service would be cheaper but has to swap the live WASM client
  // under any in-flight operation - see WP-MULTITAB-1 in CLAUDE.md.
  //
  // A PROMOTION DURING A LOGIN (before `isLoggedIn`) is not ignored: the login reads the same fact
  // (`promotedSinceLoad`) right before going live and takes {@link reloadForPromotion} itself, so
  // no copy loaded as a follower ever goes live as the leader.
  setTabLeaderPromotedHandler(() => {
    leadershipChanged();
    const cb = tabLeaderSessionCb;
    if (!cb || !isLoggedIn || !getIsTabLeader()) return;
    isTabLeaderState = true;
    cb.log('[TAB] Leader promoted - reloading to pick up the MLS state left by the old leader.');
    if (!reloadForPromotion(cb.log)) void attemptReconnectImpl(ctx, cb);
  });

  // This tab just yielded leadership to another tab: reload to cleanly close the
  // WebSocket and restart in follower mode (MLS ratchet must never advance in two
  // tabs simultaneously).
  setTabLeaderDemotedHandler((cause) => {
    leadershipChanged();
    isTabLeaderState = false;
    // A LEAD GIVEN UP BECAUSE THIS SESSION CANNOT SERVE (the keypad, a sign-out, a failed login): no
    // live session, so no socket to close and no copy to drop - and no reload, which would throw the
    // member out of the keypad or the recovery screen. It rejoins the election at its next login.
    if (cause === 'session-cannot-serve') return;
    const cb = tabLeaderSessionCb;
    cb?.log('[TAB] Leadership released - reloading as follower.');
    // THE SOCKET GOES NOW, not with the reload: a lock released by a FREEZE (`tabLeader.ts`) reloads
    // only once the page is resumed, and the frames queued meanwhile must reach the new leader, never
    // this copy. The pause detaches the handlers, so nothing more is read or acknowledged here.
    if (isLoggedIn) pauseConnectionImpl(ctx);
    if (typeof window === 'undefined') return;
    // THE OPEN CONVERSATION IS READ AT THE RELOAD, after the drain below, not when the lead went: the
    // reader may pick another meanwhile, and the newest pick is the one the next load restores.
    const reload = () =>
      setTimeout(() => {
        if (cb) rememberSelectionForReload(cb.log);
        window.location.reload();
      }, 50);
    // NOT WHILE A DRAIN STILL HOLDS ROWS IN ITS UI BUFFER (second review of #3321). A checkpoint that
    // landed before the lead left may hold a frame's ratchet advance and its seen mark while the
    // frame's row is only stored when the drain's window closes: reloading in between loses the
    // message for good - the new leader can neither decrypt it again nor replay it. The socket is
    // paused, so the open windows only close; nothing this copy does meanwhile is written as state.
    let settled: Promise<void> | null = null;
    if (isLoggedIn) {
      try {
        settled = ctx.ensureMls().whenBulkIngestsClosed();
      } catch (e) {
        // No service built yet: nothing was drained, so nothing is buffered.
        tabLeaderSessionCb?.log(`[TAB] No MLS service to wait for before the reload: ${String(e)}`);
      }
    }
    // NOR WHILE A DEVICE KEY CHANGE IS MOVING THIS PAGE'S STORES (a PIN change whose lead was taken
    // over mid-way): a reload between the stores and the MLS step tears the move into a recovery
    // prompt. Waits for the changes running NOW, never a clock (`keyChangeInFlight.ts`).
    const afterKeyChange = (): void => {
      if (keyChangeRunning())
        cb?.log('[TAB] A device key change is running - the reload waits for it.');
      void whenKeyChangesSettled().then(reload);
    };
    if (settled === null) afterKeyChange();
    else void settled.then(afterKeyChange);
    // Said, so this document neither queues nor accepts the lead on its way out.
    return 'reloads';
  });

  // A follower tab learns the leader socket state here; the leader answers its queries.
  if (typeof window !== 'undefined') startLeaderLink();

  // ── Exposed API ───────────────────────────────────────────────────────────

  return {
    /**
     * Releases what this session object registered outside itself (the suspension stopper). The app's
     * one session lives for the page, so only a test or a replaced instance calls it. Idempotent.
     */
    dispose(): void {
      unregisterSuspensionStop();
    },
    // identity (read/write so parent can bind)
    /** Authenticated user ID (lowercase). */
    get userId() {
      return userId;
    },
    set userId(v: string) {
      userId = v;
    },
    /** Encryption PIN used to protect local MLS state. */
    get pin() {
      return pin;
    },
    set pin(v: string) {
      pin = v;
    },
    /** What the next PIN submit is for: the gate sets `create` for a confirmed first setup. */
    get pinIntent() {
      return pinIntent;
    },
    set pinIntent(v: PinIntent) {
      pinIntent = v;
    },
    /** Device key (base64, 44 chars) derived from the PIN - used for MLS + local encryption. */
    get deviceKeyB64() {
      return deviceKeyB64;
    },
    set deviceKeyB64(v: string) {
      deviceKeyB64 = v;
    },
    /** MLS device ID assigned to this browser/app instance. */
    get myDeviceId() {
      return myDeviceId;
    },
    /** Last login error message to display to the user. */
    get loginError() {
      return loginError;
    },
    /** Base URL of the chat-delivery service used for history and pin-check calls. */
    get historyBaseUrl() {
      return historyBaseUrl;
    },

    // status
    /** True once the full login flow has completed successfully. */
    get isLoggedIn() {
      return isLoggedIn;
    },
    /** The boot phase: `signed-out`, `localReady` (read-only list may draw) or `mlsReady`. */
    get bootPhase() {
      return bootPhase;
    },
    /** True from `localReady` on - the gate of the read-only list and stored thread. */
    get isLocalReady() {
      return bootPhase !== 'signed-out';
    },
    /** True while a login attempt is in progress (biometric or PIN). */
    get isLoginInProgress() {
      return isLoginInProgress;
    },
    /** Allows ChatBackgroundService to set the flag early (before loginImpl) to close the layout race window. */
    set isLoginInProgress(v: boolean) {
      isLoginInProgress = v;
      publishDelegationReadiness();
    },
    /** True while startup messaging sync runs after MLS unlock (overlay on /chat). */
    get isMessagingInitializing() {
      return isMessagingInitializing;
    },
    /** True while the WebSocket connection to the gateway is open. */
    get isWsConnected() {
      return isWsConnected;
    },
    /** True while the app is backgrounded and its connection deliberately closed. */
    get isConnectionPaused() {
      return isConnectionPaused;
    },
    /**
     * True when the session was unlocked offline and still holds no access token. The UI uses it
     * to show the offline banner; it is NOT the same as `!isWsConnected`, which merely says the
     * socket is down on an otherwise authenticated session.
     */
    get isOfflineSession() {
      return isOfflineSession;
    },
    /** True when this tab is the MLS leader (holds the WebSocket). False for follower tabs. */
    get isTabLeader() {
      return isTabLeaderState;
    },
    /** Active IndexedDB storage instance (null before login). */
    get storage() {
      return storage;
    },

    // services
    /** WebRTC call service instance (null before initServices). */
    get callService() {
      return callService;
    },
    /** Current call state (e.g. 'idle', 'ringing', 'connected'). */
    get callState() {
      return callState;
    },
    set callService(v: any) {
      callService = v;
    },
    set callState(v: any) {
      callState = v;
    },

    // fatal MLS errors
    /** Unrecoverable MLS error: 'oom' (reload required), 'private_mode' (ephemeral storage), 'keystore_lost' (reconnect required), 'restore_shortfall' (rows restored without their MLS group). */
    get mlsFatalError() {
      return mlsFatalError;
    },
    /** Resets the fatal MLS error state (e.g. after the user has reloaded). */
    clearMlsFatalError() {
      mlsFatalError = null;
    },

    // backup status
    /** True while a backup export is in progress. */
    get isExporting() {
      return isExporting;
    },
    /** True while a backup import is in progress. */
    get isImporting() {
      return isImporting;
    },

    // actions
    /** Initialises the MLS service and CallService; must be called from onMount. */
    initServices(log: (msg: string) => void) {
      ensureCallService(log);
    },
    /** Returns the current MLS service instance, creating it lazily if needed. */
    ensureMls,
    /** Runs the full login flow (PIN verify, MLS init, DB open, WS connect). */
    login: (
      cb: import('./session/sessionTypes').ChatSessionCallbacks,
      opts?: { vaultOwnerUnproven?: boolean }
    ) => loginImpl(ctx, cb, opts),
    /**
     * Starts the PIN salt round trip while the keypad is up, so the submit does not wait for it.
     * Only for a returning user: see {@link prefetchPinSaltImpl}.
     */
    prefetchPinSalt: (log: (msg: string) => void) => prefetchPinSaltImpl(ctx, log),
    /** On Tauri/Android without biometrics, reads PIN from push_context.json and logs in silently. */
    nativeStorageLogin: (
      cb: import('./session/sessionTypes').ChatSessionCallbacks,
      biometricConfigured?: boolean
    ) => nativeStorageLoginImpl(ctx, cb, biometricConfigured),
    /** Retrieves the PIN from the biometric keystore and delegates to login(). */
    biometricLogin: (
      cb: import('./session/sessionTypes').ChatSessionCallbacks,
      opts?: { unattended?: boolean }
    ) => biometricLoginImpl(ctx, cb, opts),
    /** The call-only unlock: the session opens for a call answered on the ring, the lock held. */
    callAnswerLogin: (cb: import('./session/sessionTypes').ChatSessionCallbacks) =>
      callAnswerLoginImpl(ctx, cb),
    /** Proves a PIN typed over a session opened for a call; throws the unlock's typed refusal. */
    verifyPinForHeldLock: (
      cb: import('./session/sessionTypes').ChatSessionCallbacks,
      pin: string
    ) => verifyPinForHeldLockImpl(ctx, cb, pin),
    /** Whether this account's at-rest key is hardware-held (the call-only unlock's precondition). */
    atRestKeyIsHardwareHeld: (userId: string) => atRestKeyIsHardwareHeldImpl(userId),
    /** Saves the PIN to the hardware keystore and clears it from memory. */
    enrollBiometric: () => enrollBiometricImpl(),
    /** Removes the biometric keystore secret and restores the PIN to the session vault. */
    disableBiometric: () => disableBiometricImpl(ctx),
    /** Persists the "dismissed" flag and hides the biometric enrolment banner. */
    dismissBiometricPrompt: () => dismissBiometricPromptImpl(),
    /** Stops the live session after a sign-out; `clearAuth` reaches it through `setSignOutHandler`. */
    endSession: (cb: import('./session/sessionTypes').ChatSessionCallbacks) =>
      endSessionImpl(ctx, cb),
    /** Stops the live session on this device only, its MLS session lost; the credential is kept. */
    endLostSession: (cb: import('./session/sessionTypes').ChatSessionCallbacks) =>
      endLostSessionImpl(ctx, cb),
    /**
     * The session-expired reaction's half of a revocation: when the refresh refusal said the session
     * died because its owner revoked this device, returns the device to a fresh install (the one
     * revocation reset, joined if the frame already began it) and answers `true`; any other dead
     * session answers `false` and keeps its stores. `account` is the refused credential's account.
     */
    settleSessionEndByRevocation: (
      cb: import('./session/sessionTypes').ChatSessionCallbacks,
      account: string
    ) => settleSessionEndByRevocationImpl(ctx, cb, account),
    /**
     * Ends a passing-computer session on this browser (docs/wiki/visitor-sign-in.md): the one device
     * reset, whose own sign-out ends the session (and so the device) on the server, then the account's
     * passing mark goes. `account` is the leaving account.
     */
    endVisitorSession: (
      cb: import('./session/sessionTypes').ChatSessionCallbacks,
      account: string
    ) => endVisitorSessionImpl(ctx, cb, account),
    /** Pauses WebSocket and clears background timers when the app is backgrounded. */
    pauseConnection: () => pauseConnectionImpl(ctx),
    /** Resumes WebSocket after app comes back to foreground. */
    resumeConnection: (
      cb: import('./session/sessionTypes').ChatSessionCallbacks,
      prepared?: string
    ) => resumeConnectionImpl(ctx, cb, prepared),
    /** Schedules an exponential-backoff WebSocket reconnect attempt. */
    scheduleReconnect: (cb: import('./session/sessionTypes').ChatSessionCallbacks) =>
      scheduleReconnectImpl(ctx, cb),
    /** Performs one WebSocket reconnect attempt and re-runs device sync. */
    attemptReconnect: (cb: import('./session/sessionTypes').ChatSessionCallbacks) =>
      attemptReconnectImpl(ctx, cb),
    /** Exports an encrypted backup of all conversations (triggers browser download). */
    handleExport: (log: (msg: string) => void) =>
      exportBackupImpl(ctx, log, (v) => {
        isExporting = v;
      }),
    /** Imports a previously exported backup file and reloads conversations. */
    handleImport: (file: File, log: (msg: string) => void, recoveryCode?: string) =>
      importBackupImpl(
        ctx,
        log,
        file,
        (v) => {
          isImporting = v;
        },
        restoreAfterImport(() => tabLeaderSessionCb, log),
        recoveryCode
      ),
    /** Processes pending MLS invitations from our other devices (multi-device sync). */
    processDeviceInvitationsLocally: (cb: import('./session/sessionTypes').ChatSessionCallbacks) =>
      processDeviceInvitationsLocally(ctx, cb),
    /** Step one of the "forgot PIN" reset: sets the account's MLS state apart, before the server is asked. */
    stageDeviceReset: (userIdToReset: string, serverBasis: string) =>
      stageDeviceResetImpl(ctx, userIdToReset, serverBasis),
    /** Adopts a reset a page that is gone left unsettled, to settle it from the server's answer. */
    adoptUnsettledDeviceReset: (userId: string, handOver = false) =>
      adoptUnsettledDeviceResetImpl(userId, handOver),
    /** Undoes the stage when the server did not reset the PIN. */
    rollbackDeviceReset: (userIdToReset: string) => rollbackDeviceResetImpl(userIdToReset),
    /** Step two of the "forgot PIN" reset, once the server reset the PIN: removes what was set apart. */
    resetDeviceAsFresh: (
      userIdToReset: string,
      cb: import('./session/sessionTypes').ChatSessionCallbacks
    ) => resetDeviceAsFreshImpl(ctx, userIdToReset, cb),
    /** Removes a deleted account's local database and vault slot only (after `clearAuth`); `ranHere` = its stores ran in this realm. */
    wipeDeletedAccount: (userId: string, ranHere: boolean, log: (msg: string) => void) =>
      wipeDeletedAccountImpl(ctx, log, userId, ranHere),
    /** Another tab deleted this account: stop writing and close its stores (after `clearAuth`). */
    releaseDeletedAccount: (userId: string) => releaseDeletedAccountImpl(ctx, userId),
    /**
     * Changes the account PIN: rotates the server-side verifier, then re-derives this device's
     * key and re-encrypts the MLS state and local messages under it.
     */
    changePin: (
      currentPin: string,
      newPin: string,
      log: (msg: string) => void,
      onProgress?: import('$lib/utils/chat/pinChange').PinProgressCallback
    ) => changePinImpl(ctx, log, currentPin, newPin, onProgress),
    /** Recovers messages after the PIN was changed on another device (old PIN → new PIN, no data loss). */
    recoverPin: (
      cb: import('./session/sessionTypes').ChatSessionCallbacks,
      oldPin: string,
      newPin: string,
      onProgress?: import('$lib/utils/chat/pinChange').PinProgressCallback
    ) => recoverPinImpl(ctx, cb, oldPin, newPin, onProgress),
    /**
     * The account PIN was RESET on another device: proves the new PIN, then re-seals this device's
     * history from the in-memory key to the new one (owner, 2026-12-02, principle 2).
     */
    resealAfterResetElsewhere: (
      newPin: string,
      log: (msg: string) => void,
      onProgress?: import('$lib/utils/chat/pinChange').PinProgressCallback
    ) => resealAfterResetElsewhereImpl(ctx, log, newPin, onProgress),
    /** Whether this tab may offer the re-seal: the leader tab, on a PIN-derived key. */
    resealApplies: (log: (msg: string) => void) => resealAppliesImpl(ctx, log),
    /**
     * Whether the account's PIN was reset since this state was sealed - asked on a reconnect and a
     * return to the screen, since the `pin_reset_elsewhere` frame reaches only a connected device.
     */
    pinResetElsewhereSuspected: (log: (msg: string) => void) =>
      pinResetElsewhereSuspectedImpl(ctx, log),
  };
}
