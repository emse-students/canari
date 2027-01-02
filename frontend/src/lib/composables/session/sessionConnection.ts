/**
 * WebSocket connection management functions extracted from useChatSession:
 * scheduleReconnect, attemptReconnect, pauseConnection, resumeConnection,
 * startConnectionWatchdog, stopConnectionWatchdog, runGroupDiscovery.
 */
import type { GroupDeparture } from '$lib/mls-client/mlsDeliveryApi';
import { drawDepartureNotices } from '$lib/utils/chat/departureNotices';
import { gotoLoginAfterExpiry } from '$lib/navigation/gotoLoginAfterExpiry';
import { appendLog } from '$lib/utils/sessionLog';
import { errorName } from '$lib/utils/errorName';
import { speaksAtCount } from '$lib/utils/browserStorage';
import { discoverMissingGroups } from '$lib/utils/chat/actions';
import type { AbsentGroupVerdicts } from '$lib/utils/chat/groupSweep';
import {
  openGatewayConnection,
  syncConnectionAfterWsOpen,
  getIsTabLeader,
} from '$lib/utils/chat/connection';
import {
  requestReAdd,
  recoverRosterDisagreement,
  RECOVERY_TIMEOUT_MS,
} from '$lib/utils/chat/recovery';
import { markConversationDeletedRemotely } from '$lib/utils/chat/conversations';
import type { IMlsService } from '$lib/mlsService';
import type { SessionContext, ChatSessionCallbacks } from './sessionTypes';
import { makeRecoveryDeps, processDeviceInvitationsLocally } from './sessionAuth';
import { startSyncWatchdogImpl } from './sessionWatchdogs';
import { endSessionStatePersister } from './sessionStatePersisterEnd';
import { resetSalonSendGate } from '$lib/utils/graine/salonSendGate';
import { IdentitySplitError } from '$lib/stores/tokenIdentity.svelte';
import { SessionExpiredError, SignOutInProgressError } from '$lib/stores/auth';
import { AccountSuspendedError } from '$lib/stores/authErrors';
import { isAccountSuspended } from '$lib/stores/accountSuspension';

/** How many watchdog ticks could not read the socket state, for the once-per-cause line. */
let watchdogReadFaults = 0;

/** Connection watchdog duration - same value as RECOVERY_TIMEOUT_MS. */
const CONNECTION_WATCHDOG_MS = RECOVERY_TIMEOUT_MS;

/**
 * Fires `discoverMissingGroups` and logs any error.
 * Centralises the 7-field spread to avoid duplication across every call site.
 *
 * @param verdicts what the connection sync of the same pass learnt about absent local groups - see
 *   `AbsentGroupVerdicts`. Passed only by a caller that ran that sync just before.
 */
export function runGroupDiscoveryImpl(
  ctx: SessionContext,
  cb: ChatSessionCallbacks,
  mlsService: IMlsService,
  label = '',
  verdicts?: AbsentGroupVerdicts
): void {
  const st = ctx.getStorage();
  discoverMissingGroups({
    mlsService,
    userId: ctx.getUserId(),
    deviceKeyB64: ctx.getDeviceKey(),
    conversations: cb.conversations,
    saveConversation: cb.saveConversation,
    deleteConversation: st ? (id) => st.deleteConversation(id) : undefined,
    addMessageToChat: cb.addMessageToChat,
    log: cb.log,
    storage: st,
    verdicts,
  }).catch((e) =>
    cb.log(`[WARN] Echec decouverte groupes${label ? ` (${label})` : ''}: ${String(e)}`)
  );
}

/**
 * Schedules an exponential-backoff WebSocket reconnect attempt
 * (delays: 1s, 2s, 4s … 30s max). No-op when already logged out or a timer is pending.
 *
 * THE LADDER HAS NO LAST RUNG, AND THAT IS THE FIX (WP-RECONNECT-1, 2026-08-14).
 *
 * It used to stop after MAX_RECONNECT_ATTEMPTS (20 attempts over a ~8 minute budget), latch a
 * `reconnectCircuitOpen` flag, and refuse every later attempt. The flag's own message named what
 * would recover it - "until the app returns to the foreground or the network changes" - and A WHOLE
 * CLASS OF CLIENT CAN EMIT NEITHER EVENT: a desktop tab left in the foreground on an unchanged
 * network produces no `visibilitychange` and no `online`, ever. Measured on two production tabs
 * after a server outage: `navigator.onLine === true`, `visibilityState === 'visible'`, pages seven
 * hours old, the connection watchdog still firing every 60 s, and ZERO reconnect attempts and ZERO
 * sockets opened in a 135 s window. The badge read "Hors-ligne" and was honest. Only a reload
 * recovered them - which is a manual step for a fault the app created itself.
 *
 * SO TERMINATION NOW COMES FROM A PROOF, never from a count of failures. There are exactly two
 * proofs that retrying is pointless, and both are already here:
 *   - `!ctx.isLoggedIn()` - there is no session to carry.
 *   - `SessionExpiredError` in {@link attemptReconnectImpl} - the refresh cookie answered 401/403,
 *     which is an ANSWER rather than a transport failure. It logs out and redirects to /login.
 * A transport failure is not an answer and must never end the loop, however often it repeats.
 *
 * The cost of retrying for ever is what makes this safe rather than merely correct: the backoff
 * caps at 30 s, so a stuck tab settles at two connect attempts per minute - the same order as the
 * connection watchdog that is already running beside it, and orders of magnitude below what the
 * tab costs while it is actually connected. `reconnectAttempts` survives only as the index into
 * RECONNECT_DELAYS, and `openGatewayConnection` resets it to 0 the moment a socket opens.
 */
export function scheduleReconnectImpl(ctx: SessionContext, cb: ChatSessionCallbacks): void {
  if (!ctx.isLoggedIn()) return;
  ctx.setIsWsConnected(false);
  // A SUSPENDED ACCOUNT IS THE THIRD PROOF that retrying is pointless (the server answers the same
  // 403 to every attempt, until a lift the person learns by signing in again).
  if (isAccountSuspended()) {
    cb.log('[WS] Reconnect request refused - the account is suspended.');
    return;
  }
  // A PAUSED CONNECTION IS DOWN ON PURPOSE. The pause closed it; the foreground resume is what opens
  // the next one. A request arriving now - the platform's `online` event, the service's own
  // visibility hook - is answered with a line, never with a socket in a backgrounded app.
  if (ctx.isConnectionPaused()) {
    cb.log(
      '[WS] Reconnect request refused - the connection is paused until the app is foreground.'
    );
    return;
  }
  // EVERY SWALLOWED BRANCH LOGS, and these two are why WP-RECONNECT-2 could not be read. A socket
  // close reaches here through `onDisconnect`, and when either guard holds, the request to reconnect
  // is dropped with no record at all - so the log shows a disconnection followed by nothing, and the
  // reader cannot tell "the ladder was already armed" from "an attempt was in flight" from "the
  // close never arrived". Those are three different faults with three different fixes. Dropping the
  // request is CORRECT in both cases - something else already owns the next attempt - so this says
  // WHICH owns it rather than changing what happens.
  if (ctx.timers.reconnect !== null || ctx.isReconnecting()) {
    cb.log(
      `[WS] Reconnect request dropped - ${ctx.isReconnecting() ? 'an attempt is already running' : 'a retry is already armed'}.`
    );
    return;
  }

  const attempt = ctx.getReconnectAttempts() + 1;
  const delay =
    ctx.RECONNECT_DELAYS[Math.min(ctx.getReconnectAttempts(), ctx.RECONNECT_DELAYS.length - 1)];
  ctx.setReconnectAttempts(attempt);
  cb.log(`Connection lost. Retrying in ${delay / 1000}s... (attempt ${attempt})`);
  ctx.timers.reconnect = setTimeout(() => attemptReconnectImpl(ctx, cb), delay);
}

/**
 * Performs one WebSocket reconnect with full post-connect sync (same as login).
 * Falls back to scheduleReconnectImpl on failure.
 *
 * THE FALLBACK IS SCHEDULED AFTER `isReconnecting` GOES DOWN, and it has to be. Both failure paths
 * used to call `scheduleReconnectImpl` from inside the `try`, where `isReconnecting` is still true -
 * and that is precisely one of the two conditions on which `scheduleReconnectImpl` returns without
 * doing anything. So every rung the ladder tried to schedule for itself was dropped in silence,
 * after logging "Retrying in Ns...", and the only thing that actually re-tried was the 60 s
 * connection watchdog. The backoff ladder was never climbed by the ladder; it was climbed once per
 * minute by something else, which is why 20 attempts took twenty minutes rather than eight.
 */
export async function attemptReconnectImpl(
  ctx: SessionContext,
  cb: ChatSessionCallbacks
): Promise<void> {
  // CLEARED, not just forgotten. When the timer itself invoked us this is a no-op on an id that has
  // already fired; when `resumeConnectionImpl` calls us directly a rung of the ladder is still armed,
  // and merely dropping the reference left it running - it fired later, orphaned the rung scheduled
  // in the meantime, and the two ladders climbed in parallel. Harmless while the circuit capped the
  // whole thing at 20 attempts; not harmless now that it does not.
  if (ctx.timers.reconnect !== null) {
    clearTimeout(ctx.timers.reconnect);
    ctx.timers.reconnect = null;
  }
  if (!ctx.isLoggedIn() || ctx.isReconnecting()) return;
  if (isAccountSuspended()) {
    cb.log('[WS] Reconnect skipped - the account is suspended.');
    return;
  }
  if (!getIsTabLeader()) {
    cb.log('[TAB] Follower tab - reconnect skipped.');
    return;
  }
  ctx.setIsReconnecting(true);
  /** Set by every failure that is a TRANSPORT failure; the session-expired answer leaves it false. */
  let retry = false;
  try {
    cb.log('Reconnecting...');
    const mlsService = ctx.ensureMls();
    const connectionDeps = {
      mlsService,
      userId: ctx.getUserId(),
      deviceKeyB64: ctx.getDeviceKey(),
      scheduleReconnect: () => scheduleReconnectImpl(ctx, cb),
      setIsWsConnected: (v: boolean) => ctx.setIsWsConnected(v),
      onCaughtUp: () => ctx.onConnectionCaughtUp(),
      setReconnectAttempts: (v: number) => ctx.setReconnectAttempts(v),
      processDeviceInvitationsLocally: () => processDeviceInvitationsLocally(ctx, cb),
      log: cb.log,
      onGroupMissing: (groupId: string) => requestReAdd(groupId, makeRecoveryDeps(ctx, cb)),
      onStrandedSeat: (groupId: string) =>
        recoverRosterDisagreement(groupId, makeRecoveryDeps(ctx, cb)),
      onDeparted: (groupId: string, departures: readonly GroupDeparture[]) =>
        drawDepartureNotices(
          {
            storage: ctx.getStorage(),
            userId: ctx.getUserId(),
            deviceKeyB64: ctx.getDeviceKey(),
            addMessageToChat: cb.addMessageToChat,
            log: cb.log,
          },
          groupId,
          departures
        ),
      onGroupDeletedRemotely: (groupId: string) =>
        markConversationDeletedRemotely(
          cb.conversations,
          groupId,
          ctx.getUserId(),
          cb.saveConversation
        ),
    };
    const connected = await openGatewayConnection(connectionDeps);
    if (!connected) {
      retry = true;
      return;
    }
    const verdicts = await syncConnectionAfterWsOpen(connectionDeps);
    runGroupDiscoveryImpl(ctx, cb, ctx.ensureMls(), 'reconnect', verdicts);
  } catch (err) {
    // THE USER IS SIGNING OUT: the reconnect stops, with no retry and no `/login` of its own - the
    // sign-out owns the navigation, and its teardown is already ending this session.
    if (err instanceof SignOutInProgressError) {
      cb.log('[WS] Reconnect stopped - a sign-out is in progress.');
      return;
    }
    // By TYPE, never by name: a session its owner's device revocation ended is a subclass with a
    // name of its own, and a name compare let it through to the retry below (DEV-3, 2026-10-25).
    if (err instanceof SessionExpiredError) {
      // THE SESSION'S STATE PERSISTER ENDS FIRST, with a final checkpoint (the state in memory is
      // still the account's; only its credential expired), and BEFORE the flag falls: that write
      // holds the lead until it lands, and with the persister gone no checkpoint of this client can
      // land after the next election (review of #4053). The client itself is retired by the sign-out
      // that follows, behind this write (`whenEndedSessionStateWritten`).
      void endSessionStatePersister(true, cb.log);
      // A SEND WAITING FOR A SALON OF THIS SESSION IS REFUSED NOW, as a sign-out refuses it
      // (`setGraineRuntime(null)`): the sign-out that follows an expiry finds no live session to tear
      // down, and a follower's delegated seal parked on the gate would otherwise wait for good, its
      // record held `running` by this document (second review of #4053).
      resetSalonSendGate();
      ctx.setIsLoggedIn(false);
      // THE EXPIRY CLEARS THE MAP AND RETIRES THE GENERATION ITSELF (design 2.2): the sign-out that
      // follows (`gotoLoginAfterExpiry`) finds no live session and no login in flight, so it does neither.
      cb.conversations.clear();
      cb.invalidateRestores();
      cb.log('[AUTH] Session expired - redirecting to /login.');
      console.warn('[WS] Session expired, stopping reconnect loop');
      void gotoLoginAfterExpiry();
      return;
    }
    // A SUSPENSION ENDS THE LADDER, and nothing else: no log-out, no redirect, no wipe (charter
    // principle 2) - the person's screen is up and the stored identity stays for a lift.
    if (err instanceof AccountSuspendedError) {
      cb.log('[WS] Reconnect stopped - the account is suspended.');
      return;
    }
    if (err instanceof IdentitySplitError) {
      // NOT A FAILURE TO RETRY: the verdict stands until sign-out, so the ladder would knock on the
      // gateway for ever with the same refusal. The blocking notice is the way out.
      cb.log(
        `[AUTH] IDENTITY SPLIT (token ${err.split.tokenSub} vs local ${err.split.localId}) - reconnect loop stopped until sign-out.`
      );
      console.error('[WS] Reconnect stopped: identity split');
      return;
    }
    cb.log(`Reconnection failed: ${String(err)}`);
    console.error('[WS] Reconnection failed:', err);
    retry = true;
  } finally {
    ctx.setIsReconnecting(false);
    // Only here is the flag down, so only here can the next rung actually be armed. `return` inside
    // the try still reaches this, which is what makes the `!connected` path work.
    if (retry) scheduleReconnectImpl(ctx, cb);
  }
}

/**
 * Pauses the WebSocket connection and stops all background timers.
 * Called when the app is backgrounded.
 *
 * THE SOCKET IS CLOSED, NOT MERELY ANNOUNCED AS LEAVING. This used to send the `disconnect` frame
 * and keep the socket: the gateway stops reading it on that frame, so its heartbeat went unanswered
 * and 32 s later the zombie watchdog closed it and reconnected a backgrounded app (Mi 9T,
 * 2026-10-01 - see `IMlsService.pauseSocket`). The pause flag then refuses every reconnect request
 * until {@link resumeConnectionImpl}.
 */
export function pauseConnectionImpl(ctx: SessionContext): void {
  // A LEAVE AFTER A RETURN THAT NEVER LIFTED THE PAUSE (superseded by this very leave, or stopped on
  // a failed step): everything below already stopped, and nothing re-armed it - only
  // `resumeConnectionImpl` does. Said as what it is, not as a second pause (review of #4249).
  if (ctx.isConnectionPaused()) {
    appendLog('[LIFECYCLE] App in background again - the connection is still paused.');
    return;
  }
  ctx.setConnectionPaused(true);
  if (ctx.timers.reconnect !== null) {
    clearTimeout(ctx.timers.reconnect);
    ctx.timers.reconnect = null;
  }
  if (ctx.timers.health !== null) {
    clearInterval(ctx.timers.health);
    ctx.timers.health = null;
  }
  if (ctx.timers.syncWatchdog !== null) {
    clearInterval(ctx.timers.syncWatchdog);
    ctx.timers.syncWatchdog = null;
  }
  stopConnectionWatchdogImpl(ctx);
  try {
    const svc = ctx.ensureMls();
    svc.pauseSocket();
  } catch (e) {
    // `ensureMls` builds the client on demand, so a throw here is a failure of the pause itself.
    appendLog(`[LIFECYCLE] the gateway socket could not be paused: ${errorName(e)}`);
  }
  ctx.setIsWsConnected(false);
  appendLog('[LIFECYCLE] App in background - connection paused.');
}

/**
 * Resumes after a foreground transition: re-arms everything `pauseConnectionImpl` stopped, closes
 * the reconnect circuit, then reconnects if the socket is down.
 *
 * THE RE-ARM IS THE POINT, and it is why this must run even when the socket survived the
 * background. `pauseConnectionImpl` stops the connection watchdog and the sync watchdog on every
 * background, and nothing else ever starts them again - they are armed exactly once, at login. So
 * after a single background/foreground cycle a mobile client had no timer left that could notice a
 * dead socket, and one that died later stayed dead in silence. Measured on hardware 2026-08-10:
 * ~20 minutes parked on /chat with the "En attente de connexion" banner up, ZERO reconnect
 * attempts in logcat, HTTP working throughout, and a reconnect 330 ms after a network change.
 *
 * Resetting the backoff is the other half, and it is now the ONLY half - the reconnect circuit this
 * function used to close no longer exists (WP-RECONNECT-1, see {@link scheduleReconnectImpl}). Both
 * triggers still land here (`ChatBackgroundService.handleVisibilityChange` and `handleOnlineResume`)
 * rather than each deciding for itself what to reset: evidence that conditions changed means the
 * ladder should restart at 1 s instead of resuming at its 30 s cap, so a device whose wifi returns
 * while the user is looking at the app reconnects at once rather than up to half a minute later.
 *
 * THE CORRECTNESS OF THE RECONNECTION NO LONGER DEPENDS ON EITHER TRIGGER FIRING, which is the whole
 * point of removing the circuit: these two events make recovery FASTER, they are not what makes it
 * possible. A client that emits neither still climbs the ladder for ever.
 */
export async function resumeConnectionImpl(
  ctx: SessionContext,
  cb: ChatSessionCallbacks,
  prepared?: string
): Promise<void> {
  // Lifted first, even logged out: the foreground is the one fact the pause was waiting for.
  ctx.setConnectionPaused(false);
  if (!ctx.isLoggedIn()) return;
  if (isAccountSuspended()) {
    appendLog('[LIFECYCLE] App in foreground - nothing re-armed: the account is suspended.');
    return;
  }
  // `prepared` is what the caller made the reconnect wait for, folded into this one line so a
  // resume still prints exactly one.
  appendLog(
    `[LIFECYCLE] App in foreground - re-arming watchdogs and reconnecting...${prepared ? ` (${prepared})` : ''}`
  );
  ctx.setReconnectAttempts(0);
  startConnectionWatchdogImpl(ctx, cb);
  startSyncWatchdogImpl(ctx, cb);
  // THE EARLY RETURN NAMES BOTH ANSWERS, because they are answers to different questions and the
  // whole of WP-RECONNECT-2 turns on whether they agreed. `isWsConnected` is OUR flag, set by our
  // own code and corrected only when a `close` event is delivered; `isWsOpen()` is the socket's own
  // `readyState`, which is what the connection watchdog beside this asks. Two functions a few lines
  // apart asking different questions about the same socket is how a resume can decline to reconnect
  // over a link that is already dead. Logged rather than changed: which of the two was stale is a
  // measurement, and it has not been taken yet.
  if (ctx.isWsConnected()) {
    let socketOpen: boolean | null = null;
    try {
      socketOpen = ctx.ensureMls()?.isWsOpen() ?? null;
    } catch (e) {
      // `null` says the socket could not be asked, and is not the same as `false`.
      appendLog(`[LIFECYCLE] Resume: the socket state could not be read: ${errorName(e)}`);
    }
    cb.log(`[LIFECYCLE] Resume: already connected (flag=true, socket=${String(socketOpen)}).`);
    return;
  }
  await attemptReconnectImpl(ctx, cb);
}

/**
 * Stops the session's connection for a SUSPENSION: every timer, and the socket itself, closed
 * (`pauseSocket`, which tells the gateway and lets go of it). Registered with `onAccountSuspended`, so
 * it runs the moment any answer says the account is suspended. Unlike {@link pauseConnectionImpl} it
 * does not set the pause flag - nothing resumes this: the guards of {@link scheduleReconnectImpl},
 * {@link attemptReconnectImpl} and {@link resumeConnectionImpl} refuse while the suspension stands,
 * and a sign-out after a lift starts a new session. Idempotent.
 */
export function stopConnectionForSuspensionImpl(ctx: SessionContext): void {
  appendLog('[SUSPENSION] the account is suspended - closing the gateway socket, no reconnect');
  if (ctx.timers.reconnect !== null) {
    clearTimeout(ctx.timers.reconnect);
    ctx.timers.reconnect = null;
  }
  if (ctx.timers.health !== null) {
    clearInterval(ctx.timers.health);
    ctx.timers.health = null;
  }
  if (ctx.timers.syncWatchdog !== null) {
    clearInterval(ctx.timers.syncWatchdog);
    ctx.timers.syncWatchdog = null;
  }
  stopConnectionWatchdogImpl(ctx);
  try {
    ctx.ensureMls().pauseSocket();
  } catch (e) {
    appendLog(`[SUSPENSION] the gateway socket could not be closed (no service yet): ${String(e)}`);
  }
  ctx.setIsWsConnected(false);
}

/**
 * Starts a periodic watchdog that detects a dead WebSocket while the UI still shows online.
 * No-op if already running. Cleared on logout and pauseConnection.
 */
export function startConnectionWatchdogImpl(ctx: SessionContext, cb: ChatSessionCallbacks): void {
  if (ctx.timers.connectionWatchdog !== null) return;
  ctx.timers.connectionWatchdog = setInterval(() => {
    if (!ctx.isLoggedIn() || !getIsTabLeader()) return;
    try {
      const svc = ctx.ensureMls();
      if (svc?.isWsOpen()) return;
    } catch (e) {
      // Every tick while it lasts: said on the first, then on the 10th, 100th...
      watchdogReadFaults++;
      if (speaksAtCount(watchdogReadFaults)) {
        appendLog(
          `[WS] Watchdog: the socket state could not be read (${watchdogReadFaults} times), reconnecting: ${errorName(e)}`
        );
      }
    }
    if (ctx.isWsConnected()) ctx.setIsWsConnected(false);
    if (ctx.timers.reconnect !== null || ctx.isReconnecting()) return;
    cb.log('[WS] Watchdog: socket inactive, reconnecting...');
    scheduleReconnectImpl(ctx, cb);
  }, CONNECTION_WATCHDOG_MS);
}

/** Stops the connection watchdog interval if running. */
export function stopConnectionWatchdogImpl(ctx: SessionContext): void {
  if (ctx.timers.connectionWatchdog !== null) {
    clearInterval(ctx.timers.connectionWatchdog);
    ctx.timers.connectionWatchdog = null;
  }
}
