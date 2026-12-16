/**
 * Promotion of an offline session to a fully connected one.
 *
 * A session unlocked with no network (see `offlineCapable` in `sessionAuth.ts`) holds a working
 * MLS state, a readable local message store and an accepting outbox - but no access token, no
 * WebSocket, and no push registration. This module performs the one sequence that turns it into an
 * ordinary session, and it is the only place that decides what "reconnecting" means.
 *
 * Nothing about authentication is deferred to here. The two paths that can unlock offline are
 * exactly the paths that never ask the server about the PIN even when online, so there is no
 * verification debt to settle. What IS settled here is whether the session is still alive at all:
 * a refresh answering 401/403 is the server saying this session is gone (expired, or revoked while
 * the device was away), and that logs the user out. A transport failure says nothing, and leaves
 * the session offline for the next attempt.
 */
import { swallowed } from '$lib/utils/swallowed';
import { getToken, SessionExpiredError, SignOutInProgressError } from '$lib/stores/auth';
import { IdentitySplitError } from '$lib/stores/tokenIdentity.svelte';
import { bindCurrentSessionDevice, DeviceBindingRefusedError } from '$lib/services/authSessions';
import { bindMustPrecedePublishing, noteDeviceBound } from '$lib/stores/visitorSession';
import { ensureRestoreKey } from '$lib/services/restoreCredential';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { startPushService } from '$lib/services/PushNotificationService';
import { sessionPushAuth } from '$lib/services/sessionPushAuth';
import { initializeConnection, getIsTabLeader } from '$lib/utils/chat/connection';
import type { AbsentGroupVerdicts } from '$lib/utils/chat/groupSweep';
import { flushOutbox, applyOutboxPendingStatuses } from '$lib/utils/chat/outbox';
import { isTauriRuntime } from '$lib/utils/openExternal';
import { runGroupDiscoveryImpl, startConnectionWatchdogImpl } from './sessionConnection';
import { startSyncWatchdogImpl } from './sessionWatchdogs';
import type { SessionContext, ChatSessionCallbacks } from './sessionTypes';
import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';

/**
 * Builds the argument for `initializeConnection`. Injected rather than imported from
 * `sessionAuth`, which is what owns `makeConnectionDeps`: importing it here would close an import
 * cycle between the two modules for a single function reference.
 */
export type ConnectionDepsFactory = () => Parameters<typeof initializeConnection>[0];

/**
 * Single-flight guard. A flapping link fires `online` repeatedly and the browser may report it
 * alongside a visibility change, so without this the promotion stacks - and each copy opens its
 * own WebSocket. This is the same failure `checkPresenceNow` shows without an in-flight guard.
 */
let promotionInFlight: Promise<void> | null = null;

/** Unsubscribes the currently registered reconnect listener, if any. */
let unsubscribe: (() => void) | null = null;

/**
 * Promotes the session if it is offline. A no-op on a session that already holds a token: an
 * ordinary session that loses its socket is the reconnect watchdog's business, not this module's.
 *
 * Safe to call repeatedly; concurrent calls share one run.
 */
export function promoteOfflineSession(
  ctx: SessionContext,
  cb: ChatSessionCallbacks,
  makeConnectionDeps: ConnectionDepsFactory
): Promise<void> {
  if (!ctx.isLoggedIn() || !ctx.isOfflineSession()) return Promise.resolve();
  if (promotionInFlight) return promotionInFlight;

  promotionInFlight = runPromotion(ctx, cb, makeConnectionDeps).finally(() => {
    promotionInFlight = null;
  });
  return promotionInFlight;
}

/** The promotion sequence proper. Never throws: a failed attempt simply leaves the session offline. */
async function runPromotion(
  ctx: SessionContext,
  cb: ChatSessionCallbacks,
  makeConnectionDeps: ConnectionDepsFactory
): Promise<void> {
  cb.log('[PROMOTE] Network is back - promoting the offline session.');

  // 1. The token. This is the only step whose failure is meaningful.
  try {
    await getToken();
  } catch (err) {
    // The user is signing out: the session stays offline until the sign-out ends it. Neither an
    // expiry (a second sign-out) nor an unreachable server (it may well be reachable).
    if (err instanceof SignOutInProgressError) {
      cb.log('[PROMOTE] Stopped - a sign-out is in progress.');
      return;
    }
    if (err instanceof SessionExpiredError) {
      // The server answered: this session is dead. Log out. The local encrypted store is NOT
      // touched - this is not a PIN reset - so signing back in restores the full history.
      cb.log('[PROMOTE] Session expired while offline - signing out.');
      cb.onSessionExpired?.();
      return;
    }
    if (err instanceof IdentitySplitError) {
      // The server was reached and a token exists, but it is for another account than the local
      // one. The blocking notice owns the next step; promoting would send under the wrong identity.
      cb.log(
        `[PROMOTE] IDENTITY SPLIT (token ${err.split.tokenSub} vs local ${err.split.localId}) - staying offline until sign-out.`
      );
      return;
    }
    // Still no usable network. Stay offline and wait for the next reconnect signal.
    cb.log(`[PROMOTE] Token still unavailable, staying offline: ${String(err)}`);
    connectivity.notifyServerUnreachable('token still unavailable');
    return;
  }

  ctx.setIsOfflineSession(false);
  cb.log('[PROMOTE] Access token acquired - session is online.');

  // 1b. The notification switches, skipped at login for the same reason.
  void notificationPreferences.load();

  // 2. Push registration, skipped at login. The FCM/APNs token may have rotated while the device
  //    was away, so this re-registers rather than merely retries.
  if (isTauriRuntime()) {
    void startPushService(ctx.getHistoryBaseUrl(), sessionPushAuth, ctx.getMyDeviceId())
      .then(() => cb.log('[PROMOTE] Push token registered.'))
      .catch((e) => cb.log(`[PROMOTE] Push registration failed (non-blocking): ${String(e)}`));
  }

  // 2b. The session/device binding, skipped at login for the same reason push was: it needs a
  //     token. Not cosmetic - a session that never binds is listed in the security settings as a
  //     row with NO device, which is the shape reserved for a holder that could not unlock MLS.
  //     Skipping it here would make an ordinary reconnect look like a stolen cookie.
  //     A PASSING COMPUTER awaits it, and a refusal stops the promotion before the connection below
  //     publishes a key package: its session's ending retires the device it names, so an unnamed one
  //     would be a device nothing ends (docs/wiki/visitor-sign-in.md). The next reconnect retries. So
  //     does an ordinary session that took a passing device over, which the passing session still names.
  if (bindMustPrecedePublishing(ctx.getUserId())) {
    try {
      await bindCurrentSessionDevice(ctx.getMyDeviceId());
      noteDeviceBound(ctx.getUserId());
      cb.log(
        '[PROMOTE] [VISITOR] Device named to its passing session before anything is published.'
      );
    } catch (e) {
      // A TYPED REFUSAL NAMES ITS REASON (review of #4427). The promotion only stays offline: the
      // device's reset is the login's to run, with its own wipe sequencing, at the next start.
      cb.log(
        e instanceof DeviceBindingRefusedError
          ? `[PROMOTE] [VISITOR] Session/device binding refused (${e.refusal}) - staying offline, nothing published; the next start answers it.`
          : `[PROMOTE] [VISITOR] Session/device binding failed - staying offline, nothing published: ${String(e)}`
      );
      return;
    }
  } else {
    void bindCurrentSessionDevice(ctx.getMyDeviceId()).catch((e) =>
      cb.log(`[PROMOTE] Session/device binding failed (non-blocking): ${String(e)}`)
    );
  }
  // 2c. The restore key of this session (WP-RESTORE-1), skipped at login for the same reason.
  void ensureRestoreKey(ctx.getUserId()).catch((e) =>
    cb.log(`[PROMOTE] Restore key registration failed (non-blocking): ${String(e)}`)
  );

  // 3. The WebSocket and the post-connect reconciliation: the same sequence login runs, so the
  //    KeyPackages get published, `fetchPendingMessages` drains everything the server queued while
  //    we were away, and group state is reconciled under its own anti-purge guard.
  //    Its answers about absent local groups go to the discovery of step 5, the same pass.
  let passVerdicts: AbsentGroupVerdicts | undefined;
  try {
    passVerdicts = await initializeConnection(makeConnectionDeps());
  } catch (e) {
    cb.log(`[PROMOTE] Connection failed: ${String(e)}`);
    // initializeConnection already scheduled its own reconnect backoff; the watchdogs below take
    // it from here now that a real token exists.
  }

  // 4. Only NOW may the outbox drain, and this line is the ONLY thing that can say so. The
  //    justification here used to be that the outbox's own `online` listener would have fired
  //    before step 1 and failed every send against an empty token - which the `canFlush` gate
  //    (`!isOfflineSession()`) has made impossible since: it is shut until step 1, so nothing the
  //    outbox hears for itself could have drained it.
  //
  //    The real reason for the ordering is that step 1 OPENS that gate without being the moment to
  //    send. A token is not a socket, and `initializeConnection` at step 3 is the socket. Binding
  //    the flush to the gate - the obvious move, since `connectivity.onReconnect` binds one to
  //    `isOffline` clearing - fires it three steps early, against a connection that does not exist
  //    yet, and burns an attempt and a longer backoff on every entry.
  flushOutbox();
  await applyOutboxPendingStatuses().catch(
    swallowed('AUTH', 'marking the queued sends after the offline session was promoted')
  );

  // 5. Background upkeep that login skips on an offline session. Starting the connection watchdog
  //    earlier would have burnt the reconnect budget against a network that was not there and left
  //    the circuit open.
  if (getIsTabLeader()) {
    runGroupDiscoveryImpl(ctx, cb, ctx.ensureMls(), '', passVerdicts);
    startSyncWatchdogImpl(ctx, cb);
    startConnectionWatchdogImpl(ctx, cb);
  }

  cb.log('[PROMOTE] Offline session fully promoted.');
}

/**
 * Subscribes the promotion to connectivity being regained. Called once per login; the returned
 * teardown also runs from `endSessionImpl` (every sign-out, through `clearAuth`) so a stale context
 * cannot be promoted after sign-out.
 */
export function registerOfflinePromotion(
  ctx: SessionContext,
  cb: ChatSessionCallbacks,
  makeConnectionDeps: ConnectionDepsFactory
): void {
  unregisterOfflinePromotion();
  unsubscribe = connectivity.onReconnect(() => {
    void promoteOfflineSession(ctx, cb, makeConnectionDeps);
  });
}

/** Detaches the reconnect listener and forgets any in-flight promotion. */
export function unregisterOfflinePromotion(): void {
  unsubscribe?.();
  unsubscribe = null;
  promotionInFlight = null;
}
