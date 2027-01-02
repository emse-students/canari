import type { IMlsService } from './IMlsService';
import { mintSocketTicketFor, SocketTicketMintError } from '$lib/mls-client/socketTicket';
import { getStorage } from '$lib/db';
import { GatewayOpenAbandonedError } from './gatewaySocketOpen';
import { republishBaseIfStale } from '$lib/utils/chat/staleBase';
import { isStrandedSeat } from '$lib/utils/chat/welcomeOwed';
import { DeviceLimitReachedError } from './mlsDeliveryApi';
import { KeyPackageRoundNotWrittenError } from './keyPackages';
import {
  getToken,
  SessionExpiredError,
  SignOutInProgressError,
  signOutGeneration,
} from '$lib/stores/auth';
import { AccountSuspendedError } from '$lib/stores/authErrors';
import { connectivity } from '$lib/stores/connectivity.svelte';
import {
  isAppInForeground,
  isAppOnScreen,
  onAppForegroundChange,
  onAppScreenChange,
} from '$lib/utils/appForeground';
import { isSuspendedFailure } from '$lib/utils/suspensionEpoch';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { onPageDeparture } from '$lib/utils/pageUnload';
import { getIsTabLeader } from './tabLeader';
import { adminQueuesChanged } from '$lib/admin/adminQueueCounts.svelte';
import { liveListChanged } from '$lib/live/liveListSignal';
import { siblingCallChanged } from '$lib/utils/siblingCallSignal';
import { isGroupInCreation } from '$lib/utils/chat/groupsInCreation';
import { showToast } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';
import { dropGroupState } from '$lib/utils/chat/dropGroupState';
import { persistMlsStateAfterMutation } from '$lib/utils/chat/groupActions';
import {
  forgetGroupsAbsentFromServer,
  readGroupSweepSnapshot,
  type AbsentGroupVerdicts,
} from '$lib/utils/chat/groupSweep';
import type { GroupDeparture } from '$lib/mls-client/mlsDeliveryApi';
import { removeStrayLeaves } from '$lib/utils/chat/strayLeaves';
import { swallowed } from '$lib/utils/swallowed';
import { inPageDocument } from '$lib/utils/pageScope';
import {
  closeOpenSweep,
  connectionSweepDecision,
  groupsAskedInOpenSweep,
  groupsOwingAudit,
  noteConnection,
  noteGroupsAudited,
  noteOpenSweepProgress,
  OPEN_SWEEP_UNREACHABLE_ATTEMPTS,
  reconcileAllGroups,
} from '$lib/utils/chat/historyReconcile';

/** Dependencies injected into initializeConnection; only the tab-leader tab calls this function. */
export interface ConnectionDeps {
  mlsService: IMlsService;
  userId: string;
  deviceKeyB64: string;
  scheduleReconnect: () => void;
  setIsWsConnected: (value: boolean) => void;
  /**
   * Called once per opened socket, AFTER the post-connect catch-up (`settleUnresolvedCommits`, then
   * `fetchPendingMessages`). The signal a call answered on the native ring waits for: joined
   * earlier, its `exportSecret` and its answered notice would run at an epoch the pending frames
   * are about to move (calls-answer-from-ring.md, "An answer from the ring joins on the ring's facts").
   */
  onCaughtUp: () => void;
  setReconnectAttempts: (value: number) => void;
  processDeviceInvitationsLocally: () => Promise<void>;
  log: (msg: string) => void;
  /**
   * Called for each group absent from WASM at connection time. Drives the single recovery seam
   * (`requestReAdd`: external join first, `welcome_request` only when no base can be used).
   *
   * REQUIRED, AND IT USED TO HAVE A FALLBACK. When it was omitted this pass called
   * `sendWelcomeRequest` directly, which skips the whole ladder: no self-service external join, no
   * `readWelcomeOwed` (so it could race a member's in-flight Add into a duplicate leaf), no
   * throttle, and no terminal reading of a 403. Both call sites - `sessionAuth` and
   * `sessionConnection` - have always passed it, so the fallback was a path that existed only to be
   * silently worse than the one next to it.
   */
  onGroupMissing: (groupId: string) => Promise<void>;
  /**
   * Called for a group this device HOLDS the tree of while the server says its own seat is a
   * `pending` roster seat nothing follows (`isStrandedSeat`). Drives `recoverRosterDisagreement` -
   * the same repair a refused send reaches, for the device that never sends. REQUIRED, for the
   * reason `onGroupMissing` is: an optional seam is a path that silently does less.
   */
  onStrandedSeat: (groupId: string) => Promise<void>;
  /**
   * Draws the "X left" line of the self-leaves the roster read named (RM-8,
   * `departureNotices.ts`). REQUIRED, for the reason `onGroupMissing` is.
   */
  onDeparted: (groupId: string, departures: readonly GroupDeparture[]) => Promise<void>;
  /**
   * Called when sync detects that a group was deleted server-side (deletedAt set). Lets the UI
   * mark the conversation `deletedRemotely` instead of removing it silently.
   */
  onGroupDeletedRemotely?: (groupId: string) => void;
}

export type SyncAfterConnectDeps = Pick<
  ConnectionDeps,
  | 'mlsService'
  | 'userId'
  | 'deviceKeyB64'
  | 'processDeviceInvitationsLocally'
  | 'log'
  | 'onGroupMissing'
  | 'onStrandedSeat'
  | 'onDeparted'
> & {
  /**
   * Called when sync detects that a group was deleted server-side (deletedAt set) and the
   * conversation still exists locally. The callback must set deletedRemotely=true on the
   * conversation so the UI shows the remote-deletion banner.
   */
  onGroupDeletedRemotely?: (groupId: string) => void;
};

/**
 * A handshake started ahead of the code that will use the socket, settled either way.
 *
 * `null` means the socket opened; an `Error` is the rejection {@link openGatewayConnection} would
 * have caught had it called `connect` itself. IT NEVER REJECTS, and that is the point: this promise
 * is created long before anything awaits it, and a rejecting one left in flight for the length of
 * an MLS state load is an unhandled rejection - which on this path also means a `SessionExpiredError`
 * reported by the wrong mechanism, at the wrong time, to nobody.
 */
export type StartedHandshake = Promise<Error | null>;

/**
 * Starts the gateway handshake WITHOUT waiting for it, so it runs beside the MLS state load.
 *
 * The socket carries a device id and a token, both of which exist before a byte of MLS state is
 * decrypted. Measured on production 2026-09-16, the handshake was 182 ms of a 1308 ms cold start and
 * every one of those milliseconds was spent waiting for a state the socket never reads.
 *
 * ONE DEPENDENCY RUNS THE OTHER WAY, AND IT IS THE DEVICE ID: the state load can ROTATE it (a lost
 * state re-enrolled, a credential naming someone else). The rotation itself reopens the socket under
 * the new id (`BaseMlsService.reopenGatewaySocketAfterRotation`), and {@link openGatewayConnection}
 * waits for that reopen before the post-connect half. The overlap is kept: only a rotating login pays
 * the second handshake.
 *
 * WHAT MAKES IT SAFE IS NOT HERE BUT AT THE OTHER END: an early socket can be handed a frame before
 * the MLS client that must interpret it exists, so `BaseMlsService` holds every inbound frame until
 * the login calls `markInboundReady`. **Do not call this without that call.** The caller that
 * awaits the result is {@link openGatewayConnection}, which does the whole of the post-connect half
 * exactly as it does for a handshake it started itself.
 *
 * @returns the started handshake, or `null` on a follower tab, which opens no socket at all.
 */
export function startGatewayHandshake(
  deps: Pick<ConnectionDeps, 'mlsService' | 'log'>
): StartedHandshake | null {
  if (!getIsTabLeader()) {
    deps.log('[TAB] Follower tab - skipping openGatewayConnection.');
    return null;
  }
  deps.log('Connecting to Gateway…');
  // The fence is read BEFORE the token fetch, which is the await a pause can land in.
  const fence = deps.mlsService.socketFence();
  return (async () => {
    const token = await getToken();
    const ticket = await mintSocketTicketFor(deps.mlsService, token);
    await deps.mlsService.connect(token, fence, ticket);
  })().then(
    () => null,
    (e: unknown) => (e instanceof Error ? e : new Error(String(e)))
  );
}

/**
 * Opens the WebSocket to the chat gateway (leader tab only).
 * Returns true when the socket is up; false when skipped or connect failed.
 *
 * @param started a handshake already in flight from {@link startGatewayHandshake}. Omitted, this
 *   function starts one itself and awaits it, which is what the reconnect path does - it has
 *   nothing to overlap the wait with.
 * @param onCatchUpStarted the login's: when given, the post-connect pull is the boot pull (the
 *   login armed `IMlsService.holdInboundUntilRowsSeeded`, so it is issued once the restore has
 *   seeded the conversation rows), and the catch-up (that pull, then `onCaughtUp`) is handed here STARTED rather
 *   than awaited - the restore that releases it runs after this function returns. Never rejects.
 */
export async function openGatewayConnection(
  deps: ConnectionDeps,
  started?: StartedHandshake | null,
  onCatchUpStarted?: (caughtUp: Promise<void>) => void
): Promise<boolean> {
  const { mlsService, scheduleReconnect, setIsWsConnected, setReconnectAttempts, log } = deps;

  if (!getIsTabLeader()) {
    log('[TAB] Follower tab - skipping openGatewayConnection.');
    return false;
  }

  /** Set when the open succeeded and the reopen a rotation queued behind it is what failed. */
  let reopenFailed = false;
  try {
    if (started) {
      // The failure is RE-THROWN rather than returned, so both routes reach the one catch below
      // and a `SessionExpiredError` is still re-thrown to the caller that must stop retrying.
      const failure = await started;
      if (failure) throw failure;
    } else {
      log('Connecting to Gateway…');
      // Read BEFORE the token fetch: a backgrounded phone parks this await, and the pause that lands
      // in it must not be followed by a socket (`IMlsService.connect`).
      const fence = mlsService.socketFence();
      const token = await getToken();
      const ticket = await mintSocketTicketFor(mlsService, token);
      await mlsService.connect(token, fence, ticket);
    }
    // THE SOCKET THAT OPENED MAY NOT BE THE ONE THAT STAYS. The login's handshake runs beside the MLS
    // state load, and that load can rotate the device identity; the rotation queues a reopen under
    // the new id. Nothing below runs - not the pending fetch, not the KeyPackage round - until the
    // socket carries the id it will keep, and a failed reopen fails this connection like any open.
    try {
      await mlsService.gatewaySocketSettled();
    } catch (settleErr) {
      reopenFailed = true;
      throw settleErr;
    }
    setIsWsConnected(true);
    setReconnectAttempts(0);
    void import('$lib/utils/suspensionProbe').then((p) => p.rearmSuspensionProbe());
    log('Connected to network!');
    console.log('[WS] Connected to Chat Gateway');
    // Register the disconnect handler BEFORE fetching pending messages
    // to avoid missing a WebSocket close that happens during the fetch.
    mlsService.onDisconnect(scheduleReconnect);
    // A COMMIT WHOSE OUTCOME IS UNKNOWN IS ANSWERED BEFORE ANYTHING IS READ: the pending frames may
    // be sealed at the epoch it creates, readable only once it is merged (`commitSubmission.ts`).
    try {
      await mlsService.settleUnresolvedCommits();
    } catch (e) {
      log(`[WARN] Failed to settle unresolved commits: ${String(e)}`);
    }
    // THE LOGIN'S PULL WAITS FOR THE RESTORE'S ROWS, and the login must not wait for it here: the
    // rows are seeded by the restore it runs AFTER this function returns, so awaiting the pull on
    // this line would wait for the very thing waiting on us. Handed back started, and awaited by the
    // login once its restore returned. Every other connection pulls at once and waits, as before.
    // The pull is the same call on both: while the login's hold is armed, ANY ask - this one, or a
    // reconnect's racing it - joins the boot pull the seeding issues (`fetchPendingMessages`).
    const caughtUp = (async () => {
      try {
        await mlsService.fetchPendingMessages();
      } catch (e) {
        log(`[WARN] Failed to fetch initial pending messages: ${String(e)}`);
      }
      // A DESTROYED CLIENT CAUGHT NOTHING UP: its destroy released the pull with nothing listed,
      // and saying "caught up" now would mark a session ready over a client that was let go of.
      if (mlsService.isDestroyed()) {
        log('[WS] catch-up ended on a destroyed MLS client - not reported as caught up');
        return;
      }
      // THE CATCH-UP IS DONE (attempted, each failure said above): the groups are at the epoch the
      // server holds, so a call joined from here derives its keys and sends its notices there.
      deps.onCaughtUp();
    })();
    if (onCatchUpStarted) onCatchUpStarted(caughtUp);
    else await caughtUp;

    if (inPageDocument()) {
      // The `disconnect` control frame is the ONLY departure signal, and it is deliberately the
      // only one. A close code was added here on 2026-08-15 to spend `1001 - going away` instead of
      // letting a dying document report `1006`, and it was measured inert the same day: the gateway
      // then handled `disconnect` with `handle_disconnect(...); break`, so it had already left its read
      // loop before any close frame could be read (since 2026-11-14 it reads on to answer the Close,
      // see docs/wiki/services/chat-gateway.md) - 0 `Client closed connection` lines in 25 minutes
      // of production traffic - while the browser fills the page's own `CloseEvent` with `1006`
      // regardless, because a closing handshake cannot complete inside an unload. Do not re-add it:
      // this frame already tells the gateway everything a close code would, and earlier.
      //
      // SAID AT THE DEPARTURE, NEVER AT `beforeunload` (review of #4251): an unsaved-changes prompt
      // answered "Stay", or a `mailto:` link, fires `beforeunload` and the page stays - and the frame
      // made the gateway drop a socket the page then kept for good. `utils/pageUnload.ts` decides the
      // departure (the `pagehide` after a `beforeunload`); listened once per service, so a page that
      // stays and leaves later still says it, and a reconnect does not register a second listener.
      sayDisconnectAtDeparture(mlsService);
    }
    return true;
  } catch (wsErr: unknown) {
    // A SIGN-OUT STOPPED IT: nothing failed, so nothing is logged as a failure, and it is re-thrown
    // like an expiry so no caller schedules a backoff reconnect into a session being ended.
    if (wsErr instanceof SignOutInProgressError) {
      setIsWsConnected(false);
      log('Gateway connection stopped - a sign-out is in progress.');
      throw wsErr;
    }
    // A PAUSE ABANDONED THE OPEN (backgrounded, or this login released by a sign-out): nothing was
    // refused, so nothing accuses and nothing is scheduled - the resume opens the next socket.
    if (wsErr instanceof GatewayOpenAbandonedError) {
      setIsWsConnected(false);
      log(`Gateway connection abandoned - ${wsErr.reason}; the next resume opens it.`);
      return false;
    }
    const msg = String(wsErr);
    setIsWsConnected(false);
    // A DEAD SESSION IS AN ANSWER, NOT AN UNREACHABLE GATEWAY: re-thrown so callers stop retrying
    // instead of scheduling backoff reconnects, and said as what it is - never as a gateway failure.
    // By TYPE, never by name: the revocation's subclass carries a name of its own (DEV-3, 2026-10-25).
    if (wsErr instanceof SessionExpiredError) {
      log(`Gateway connection stopped - the session has ended: ${msg}`);
      throw wsErr;
    }
    // A SUSPENDED ACCOUNT IS AN ANSWER TOO, AND NO RETRY CHANGES IT: re-thrown by type so the callers
    // stop their ladder (the person's screen is up, a lift ends it - `sessionConnection.ts`).
    if (wsErr instanceof AccountSuspendedError) {
      log('Gateway connection stopped - the account is suspended.');
      throw wsErr;
    }
    // ONE LINE, BY WHAT IS KNOWN. It was two - `log` and `console.error` - on every attempt, an
    // absent link included: offline, the reconnect ladder logged an ERROR per rung (6 in 61 s on the
    // Mi 9T, a DNS failure at a cold start on a Pixel, production 1.5.1). A socket that could not
    // open while the link is KNOWN down - the failure is a transport failure (the token's refresh
    // got no answer), or the browser reports no network, or a request got no answer since - is the
    // expected state, said as what is owed. The socket's own rejection cannot say it: a browser
    // hides why a WebSocket failed, and the native plugin hands over a sentence. Any other failure
    // is a gateway that should have answered, and accuses.
    if (isTransportFailure(wsErr) || connectivity.isOffline) {
      log(`[WS] Gateway connection failed - the link is down, the next reconnect opens it: ${msg}`);
    } else {
      console.error('[WS] Gateway connection failed:', msg);
      // A refused upgrade (a suspended account's) is a bare failure on a native socket: ask once.
      void import('$lib/utils/suspensionProbe').then((p) => p.probeSuspensionOnce(log));
    }
    // THE REOPEN AFTER A ROTATION FAILED ON A HANDED-IN HANDSHAKE - the login's. No disconnect
    // handler was registered to hear it (that happens above, after the settle), and the login has
    // no ladder of its own, so the reconnect is scheduled HERE rather than left to the watchdog. The
    // reconnect path needs none: its own failure arms the next rung.
    if (reopenFailed && started) {
      log('[WS] the socket reopened under the rotated device id failed - reconnect scheduled.');
      scheduleReconnect();
    } else if (wsErr instanceof SocketTicketMintError && started) {
      // THE LOGIN'S TICKET MINT FAILED, and a failed mint opens no socket (the token is never a
      // substitute): the same reconnect ladder (RECONNECT_DELAYS, 30 s cap, reset on open) owns the next
      // mint, so recovery never waits for the 60 s watchdog. On the reconnect path (`started` absent)
      // its own failure arms the next rung.
      log('[WS] the login handshake could not mint a socket ticket - reconnect scheduled.');
      scheduleReconnect();
    }
    return false;
  }
}

/**
 * Post-WS-open: publish KeyPackages and reconcile group state with the server.
 *
 * Single pass over getUserGroups. Every group active on the server with no local WASM state goes to
 * `onGroupMissing` - the single recovery seam - and nowhere else.
 *
 * Deleted groups (tombstones): WASM state purged and the UI notified.
 *
 * @returns what the server said this pass about each local group its list leaves out, for the
 *   discovery that follows in the same pass ({@link AbsentGroupVerdicts}); `undefined` on a follower
 *   tab, which sweeps nothing.
 */
export async function syncConnectionAfterWsOpen(
  deps: SyncAfterConnectDeps
): Promise<AbsentGroupVerdicts | undefined> {
  const { mlsService, userId, deviceKeyB64, processDeviceInvitationsLocally, log } = deps;

  if (!getIsTabLeader()) return undefined;
  // WHICH SIGN-OUT THIS CONNECTION BEGAN AFTER: a sign-out that starts while it runs (a passing
  // computer's deadline in an open tab) must not be followed by a write for the account it ended.
  const signOutsAtStart = signOutGeneration();
  // A frame sent while the socket was down is never replayed: the admin badges ask again.
  adminQueuesChanged('socket-open');
  // The same for the feed's live card: a start sent while the socket was down is never replayed.
  liveListChanged('socket-open');
  // And for the "another device is in a call" notice: the resume of a native shell reopens the socket.
  siblingCallChanged('socket-open');
  const verdicts: AbsentGroupVerdicts = new Map();

  // 1. Publish KeyPackages
  // welcome_requests must only be sent if this step succeeds:
  // a device sending a welcome_request must have its KPs available on
  // the server so the host can invite it immediately after.
  let keyPackagePublished = false;
  try {
    // FRESH: a round already in flight was started before this socket opened - on a reconnect, it
    // is often the login's round dying on the link that just died. Joining it would hand this sync
    // that round's failure and defer every welcome_request below to a next connection that may
    // never come. A fresh round queues behind it (no overlap) and runs on the link this open proved.
    await mlsService.generateKeyPackage(deviceKeyB64, { fresh: true });
    log('KeyPackage published.');
    keyPackagePublished = true;
    // Proactive reconciliation (best-effort, background): purge orphaned one-time
    // prekeys from the server (local private key lost) so no peer consumes a
    // KeyPackage we cannot honour (NoMatchingKeyPackage loop).
    void mlsService
      .reconcilePublishedKeyPackages()
      .catch((e) => log(`[KP] Prekey reconciliation failed (non-blocking): ${e}`));
  } catch (e) {
    // A REFUSAL IS NOT A DEFERRAL, AND ONLY THE THROW KNOWS WHICH THIS IS. Every failure here used
    // to be logged as "deferred to next connection", which is true of a 502 and false of the device
    // cap: the server refuses a 16th device with a 400 forever, so the next connection is refused
    // identically and the device never becomes addressable. Measured on prod 2026-08-28 - an account
    // sat at 15/15 while its client reported a deferral every reconnection, published no KeyPackage,
    // and was answered `reason=no_key_package` on every membership activation. Nothing healed, and
    // nothing said so. The distinction is carried as a TYPE from the seam that reads the status.
    if (e instanceof DeviceLimitReachedError) {
      log(
        `[KP] REFUSED - this account is at its device limit (${e.max ?? 'unknown'}).` +
          ' This device cannot register and NOTHING will heal it: an unused device must be deleted.'
      );
      // The only actor who can lift it is the user, so the only useful place to say so is the UI.
      //
      // AND THE TOAST IS THE ONLY CLAIM THE PRODUCT MAKES ABOUT IT, which is the answer to the
      // question this branch otherwise leaves open: what do the groups below, skipped one by one
      // with `welcome_request deferred (KP not published)`, look like to the reader? Nothing at
      // all. Their sidebar tiles carry no "Sync" chip - removed 2026-09-04 as a product decision
      // about machinery in general - and `ChatArea`'s catch-up banner is gated on REAL decrypted
      // messages arriving, which a device with no published KeyPackage never receives. So a
      // refusal no longer has rows claiming a repair is in progress behind it.
      showToast(m.chat_device_limit_reached({ max: e.max ?? '' }), 'error', { durationMs: 12_000 });
    } else if (e instanceof KeyPackageRoundNotWrittenError) {
      // NOT A DEFERRAL EITHER (review of #4461): a state that cannot be written refuses the next
      // connection's round identically, so "deferred to next connection" would be the lie the device
      // cap branch above was written against. Said ONCE per connection, at ERROR with the cause; the
      // round published nothing and took back what it minted, and each connection's round retries
      // the write from durable state.
      console.error(
        `[KP] NOT published - ${e.message}. No welcome_request is sent until a round's write lands; every connection retries it, and nothing else heals it.`
      );
    } else if (isSuspendedFailure(e)) {
      // The OS stopped the request (`suspensionEpoch.ts`); nothing failed on the server.
      log(
        "[KP] Publication cut by the app's suspension - welcome_request deferred to next connection"
      );
    } else {
      log(`[KP] Publication failed (${e}) - welcome_request deferred to next connection`);
    }
  }

  // 2. Groupes du serveur, and the local set that will be compared against them.
  //
  // ONE SEAM READS BOTH, because the ORDER between them is load-bearing and a caller stating it is
  // a caller that can get it wrong - which both sweeps did, and both were fixed separately hours
  // apart on 2026-08-30. `groupSweep.ts` carries the measurement and the other three ways these two
  // copies had drifted. A failed fetch is not thrown: the device invitations below still run.
  const snapshot = await readGroupSweepSnapshot(mlsService, userId, log);
  const { localGroups } = snapshot;

  let stateMutated = false;
  const strayCandidates: string[] = [];

  for (const g of snapshot.serverGroups) {
    // Group deleted server-side (tombstone) -> purge WASM state and notify the UI.
    if (g.deletedAt) {
      if (localGroups.has(g.groupId)) {
        // Deferred: the sync walks every group and its own checkpoint follows the loop, so awaiting
        // one encrypted save per deleted group would serialise the whole connection behind them.
        await dropGroupState(mlsService, g.groupId, {
          reason: 'deleted server-side',
          checkpoint: 'deferred',
          log,
        });
        stateMutated = true;
        log(`[SYNC] WASM removed (group deleted): ${g.groupId.slice(0, 8)}…`);
      }
      deps.onGroupDeletedRemotely?.(g.groupId);
      continue;
    }

    // Group absent from WASM -> drive recovery.
    if (!localGroups.has(g.groupId)) {
      // Do not send a welcome_request if KPs are not published:
      // the host would not find our KP and could not invite us.
      if (!keyPackagePublished) {
        log(
          `[SYNC] ${g.groupId.slice(0, 8)}… absent - welcome_request deferred (KP not published)`
        );
        continue;
      }
      // `requestReAdd` logs the outcomes it classifies, but not every throw out of it (a read after
      // its own try blocks): nobody else reads this rejection, so it is logged here and the sweep
      // goes on to the next group.
      await deps
        .onGroupMissing(g.groupId)
        .catch(
          swallowed(
            '[SYNC]',
            `recovery of the group ${g.groupId.slice(0, 8)} absent from the device`
          )
        );
      continue;
    }

    // THE THIRD CASE: HOLDS THE TREE, AND THE SERVER HOLDS NO LEAF FOR IT. A device given a roster
    // seat nobody honoured that never SENDS is refused nothing, so `recoverRosterDisagreement` (entered
    // by a refused send) never sees it, while every frame the group produces is sealed to a tree its
    // leaf is absent from. The row says so on the read made here - no timer, no new trigger. Only
    // when no Welcome is queued, no add is in flight and no commit admitted it, so a device in its
    // first seconds after a legitimate add is left alone; the repair is self-throttled and re-reads
    // the same facts before it serves itself. `continue`: the repair checkpoints its own forget, and a tree being forgotten has no base to mint.
    if (isStrandedSeat(g, true)) {
      log(
        `[ROSTER] ${g.groupId.slice(0, 8)}... this device holds the tree but the server holds only a ` +
          'pending roster seat for it (no Welcome queued, no add in flight) - handing it to the repair'
      );
      await deps
        .onStrandedSeat(g.groupId)
        .catch((e) =>
          log(`[ROSTER] ${g.groupId.slice(0, 8)}... repair failed: ${String(e).slice(0, 120)}`)
        );
      continue;
    }

    // THE SYMMETRIC BRANCH, AND IT WAS MISSING. Above: this device holds no state for the group and
    // asks somebody. Here: this device HOLDS the tree, which makes it the only kind of thing that
    // can mint an external-join base - so it is the one that repairs a base that has fallen behind.
    //
    // A base used to be minted only as a follow-up to a commit (`void refreshGroupInfo`); every
    // commit now carries its own (COMM-22), and this repair covers the OTHER causes of a base left
    // behind - a legacy client's commit, a failed server write. Losing the base strands it one
    // epoch behind for ever: the epoch gate accepts
    // `baseEpoch == activeEpoch` and nothing else, so every stateless device is refused from that
    // moment on. Measured on production 2026-09-04 - four groups stale, all by exactly one epoch,
    // two of them for five days with three devices waiting on them. The repair existed for
    // distribution groups only, and three of those four are conversations.
    //
    // It belongs HERE because this loop is the one read every device already makes on every
    // connection, and both epochs now travel on it: no timer, no queue, and no second copy of a
    // fact the server holds authoritatively. See `staleBase.ts` for the four properties.
    await republishBaseIfStale(mlsService, g, log).catch((e) =>
      log(`[BASE] ${g.groupId.slice(0, 8)}… republish check failed: ${String(e).slice(0, 120)}`)
    );

    // AND THE SECOND THING ONLY A HOLDER CAN DO: EVICT A LEAF ITS OWNER WALKED AWAY FROM - after the
    // loop, for every held group at once, so the rosters are ONE read rather than one per group.
    strayCandidates.push(g.groupId);
  }

  // Leaving stages no Remove for the leaver's own leaf and cannot - a departing member is exactly
  // the party that may not commit its own eviction - so the leaf stays in every remaining tree,
  // holding key material for a conversation its owner has left. See `strayLeaves.ts` for the diff,
  // the one roster read it pays, the order that keeps it sound and why nothing is broadcast.
  //
  // NEVER STARTED OFF SCREEN. The pass is one roster read for every held group and then commits: begun
  // after the app left the screen, the OS cut that read (owner's Android log, 2026-12-09: 23 of 156
  // passes started hidden, `[ROSTER] batch of 170 group(s) could not be sent` seven times) and
  // nothing was decided anyway. What it owes is the comparison, which the return makes from the
  // durable tree and roster - never a clock - so it is armed for the foreground instead.
  disarmStrayOwed();
  if (!isAppOnScreen()) {
    log(
      `[STRAY] not started: the app is off screen - ${strayCandidates.length} group(s) are compared at the return`
    );
    armStrayAtForeground(deps, strayCandidates);
  } else {
    const strayChanged = await removeStrayLeaves(
      mlsService,
      strayCandidates,
      userId,
      log,
      deps.onDeparted
    ).catch((e) => {
      log(`[STRAY] reconciliation failed: ${String(e).slice(0, 120)}`);
      return [];
    });
    if (strayChanged.length > 0) stateMutated = true;
  }

  // 3. Purge WASM state for groups no longer known to the server - the same call discovery makes,
  // over the same snapshot, with the same guard and the same log vocabulary. The guard used to live
  // here and NOT in discovery, while a comment here asserted that it did; that divergence is `D5`.
  if (await forgetGroupsAbsentFromServer(mlsService, snapshot, log, verdicts)) stateMutated = true;

  if (stateMutated) {
    await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
  }

  // 4. Invitations de nos autres devices (multi-device sync)
  //
  // WAIT FOR THE DRAIN, DO NOT SLEEP THROUGH IT. There used to be `await new Promise(r =>
  // setTimeout(r, 500))` here, described as "a small delay to let the first batch of messages
  // arrive" - a guess that is too long on a fast network and far too short on a slow one.
  // `waitForMessageQueueIdle` is the same intent stated as a fact: the queue is empty, whenever
  // that happens to be.
  //
  // IT NO LONGER CARRIES THE RECONCILIATION GUARANTEE, and that is the point. Ordering the mailbox
  // ahead of the comparison here protected exactly ONE of the four triggers - the three reactive
  // ones fire from wherever they are raised - so the barrier now lives inside `reconcileGroup`,
  // where every trigger present and future must pass. What is left of this line is what it also
  // always did: the device invitations below are read from a store the drain is still writing.
  // `null`: this is the connection edge itself, about every group and inside no decrypt session.
  await mlsService
    .waitForMessageQueueIdle('connection sync', null)
    .catch(swallowed('[SYNC]', 'the wait for the message queue before the device invitations'));

  processDeviceInvitationsLocally().catch(
    swallowed('[SYNC]', 'device invitation sweep after the drain')
  );

  // 5. Reconciliation. LAST, and after the drain above for a reason that is the whole shape of this
  // mechanism: a device comparing what it holds while its own mailbox is still being applied
  // reports a difference it is in the middle of closing by itself, and then repairs it by asking a
  // peer for messages already on their way.
  //
  // AND ONLY WHEN THE SERVER COULD HAVE DROPPED SOMETHING. This used to sweep every group on every
  // connection; the drain above is what makes that unnecessary, because anything the server still
  // holds for this device has just been delivered by it, and anything that could not be applied
  // raised its own trigger where it failed. `connectionSweepDecision` states the one remaining
  // case - see it for why the other two need nobody asked.
  const deviceId = mlsService.getDeviceId();
  if (signOutGeneration() !== signOutsAtStart) {
    // A late write after a clear leaves an empty store and a per-user key behind (visitor-ended).
    log(
      '[HISTORY_RECONCILE] a sign-out began during the connection - nothing is reconciled or recorded'
    );
    return verdicts;
  }
  await reconcileOnConnection(mlsService, userId, deviceId, log, signOutsAtStart);
  return verdicts;
}

/** The one armed stray comparison a connection sync deferred because the app was off screen. */
let strayOwedOff: (() => void) | null = null;

/** Drops the armed stray comparison: a newer sync (or the session teardown) supersedes it. */
export function disarmStrayOwed(): void {
  strayOwedOff?.();
  strayOwedOff = null;
}

/**
 * Compares `candidates` at the next return to the screen, ONCE (see the step-5 comment in
 * {@link syncConnectionAfterWsOpen}). A resume that reopens the socket runs a sync of its own, which
 * disarms this one and compares on screen; this is for the socket that survived the background.
 */
function armStrayAtForeground(deps: SyncAfterConnectDeps, candidates: string[]): void {
  const { mlsService, userId, deviceKeyB64, log } = deps;
  const off = onAppScreenChange((onScreen) => {
    if (!onScreen) return;
    off();
    if (strayOwedOff === off) strayOwedOff = null;
    // A group left while the app was away has no tree to compare.
    const still = new Set(mlsService.getLocalGroups());
    const owed = candidates.filter((id) => still.has(id));
    if (owed.length === 0) return;
    log(
      `[STRAY] back on screen - comparing the ${owed.length} group(s) deferred in the background`
    );
    void removeStrayLeaves(mlsService, owed, userId, log, deps.onDeparted)
      .then(async (changed) => {
        if (changed.length > 0) {
          await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
        }
      })
      .catch((e: unknown) => log(`[STRAY] reconciliation failed: ${String(e).slice(0, 120)}`));
  });
  strayOwedOff = off;
}

/** The reason a pass is stopped by the app leaving the screen - the one a foreground return cures. */
const BACKGROUND_STOP = 'the app went to the background';

/** The one armed rerun of a pass that stopped in the background (replaced by a newer one). */
let foregroundRerunOff: (() => void) | null = null;

/** The connection pass in flight: ONE at a time, so two triggers cannot hide each other's failures. */
let passInFlight: Promise<boolean> | null = null;

/**
 * Drops the armed foreground rerun. Called by the session teardown: a rerun left armed would run a
 * pass for a session that no longer exists (the next sign-in's, or none).
 */
export function disarmForegroundRerun(): void {
  foregroundRerunOff?.();
  foregroundRerunOff = null;
}

/**
 * Re-runs the connection reconciliation ONCE when the app returns to the foreground, for a pass that
 * stopped because it was not on screen. A resume that reopens the socket runs a new connection pass
 * anyway; this is for the socket that SURVIVED the background, which would otherwise leave the
 * unasked groups owed until the next connection. Already on screen when it is armed (the pass ended
 * after the return): it runs at once.
 */
function armForegroundRerun(
  mlsService: IMlsService,
  userId: string,
  deviceId: string,
  log: (msg: string) => void
): void {
  const rerun = (): void => {
    log('[HISTORY_RECONCILE] back on screen - re-running the pass that stopped in the background');
    void reconcileOnConnection(mlsService, userId, deviceId, log).catch((e: unknown) =>
      log(`[HISTORY_RECONCILE] the rerun after the background failed: ${String(e).slice(0, 120)}`)
    );
  };
  disarmForegroundRerun();
  if (isAppInForeground()) {
    rerun();
    return;
  }
  const off = onAppForegroundChange((foreground) => {
    if (!foreground) return;
    off();
    if (foregroundRerunOff === off) foregroundRerunOff = null;
    rerun();
  });
  foregroundRerunOff = off;
}

/**
 * Step 5 of the connection, ONE PASS AT A TIME. The reconnect's pass and a foreground rerun can be
 * asked at once; run side by side, the second finds the first's groups inside the coalescing window
 * and would report them covered whatever became of the first one's asks. A caller that finds a pass
 * in flight awaits it and runs again only when that pass was cut short.
 */
async function reconcileOnConnection(
  mlsService: IMlsService,
  userId: string,
  deviceId: string,
  log: (msg: string) => void,
  signOutsAtStart: number = signOutGeneration()
): Promise<void> {
  for (let running = passInFlight; running; running = passInFlight) {
    const cutShort = await running.catch(() => true);
    if (!cutShort) return;
  }
  // No await between the loop's exit and the assignment: a second caller cannot slip between them.
  const run = runConnectionPass(mlsService, userId, deviceId, log, signOutsAtStart).finally(() => {
    if (passInFlight === run) passInFlight = null;
  });
  passInFlight = run;
  await run;
}

/**
 * The sweep or the audit of the groups this device holds, recorded per group asked. Resolves `true`
 * when the pass was cut short (so a waiting caller runs again), once the foreground rerun is armed
 * for a pass the BACKGROUND cut - whatever the foreground state is by the time it ends.
 */
async function runConnectionPass(
  mlsService: IMlsService,
  userId: string,
  deviceId: string,
  log: (msg: string) => void,
  signOutsAtStart: number
): Promise<boolean> {
  // A SIGN-OUT DURING THIS PASS ends it: every await below can outlive `clearAuth`, and what it then
  // wrote (the store open, the connection stamp, the audit records) was a per-user key and an empty
  // database left on a passing computer after the wipe. Compared on the FACT, never a clock.
  // `signOutsAtStart` is the CONNECTION's: a sign-out during the wait for an earlier pass counts too.
  const endedBySignOut = (where: string): boolean => {
    if (signOutGeneration() === signOutsAtStart) return false;
    log(`[HISTORY_RECONCILE] a sign-out began ${where} - the pass writes nothing more`);
    return true;
  };
  if (endedBySignOut('before the pass started')) return false;
  // READ AGAIN HERE, deliberately: the `localGroups` snapshot taken before the sync loop predates
  // the joins and purges it performs, and reconciling a stale list would audit groups this device
  // has just left and miss the ones it has just joined.
  //
  // A GROUP THIS DEVICE IS CREATING IS LEFT OUT, read in this same turn as the local groups, before
  // the mode is chosen - so neither the sweep nor the audit asks about it. It is local from
  // `createGroup` on, long before the creation ends, and has no past to compare; a creation that
  // succeeds records it audited, one that fails leaves it owed (`groupsInCreation.ts`,
  // `dischargeCreatedGroupAudit`).
  const groupsNow = [...mlsService.getLocalGroups()].filter((id) => !isGroupInCreation(id));
  // WHICH STORE the records below were written against (`IStorage.messageStoreIncarnation`): both
  // answer "have I already asked", and a store whose rows were lost inherited them and asked nobody
  // (2026-11-25, `docs/wiki/frontend/local-store-rebuild.md`). A store that cannot say is a new one.
  const store = await readMessageStoreIncarnation(userId, log);
  if (endedBySignOut('while the store was read')) return false;
  const { sweep, reason } = connectionSweepDecision(userId, deviceId, Date.now(), store);

  // TWO INDEPENDENT REASONS TO COMPARE, and only one of them is about this connection. The sweep
  // asks "could the server have dropped something for me"; the audit asks "was this group damaged
  // before anything on this device was able to notice". A device that answers no to the first can
  // still owe the second, and it owes it exactly once per group - see `groupsOwingAudit`.
  const owing = groupsOwingAudit(
    userId,
    deviceId,
    groupsNow,
    (groupId) => mlsService.isDistributionGroup(groupId),
    store
  );
  // A SWEEP CUT SHORT BEFORE restarts where it stopped: the groups it already asked are not asked
  // again, so the tail of a long list cannot starve behind a head asked first and cut again.
  const alreadyAsked = sweep ? groupsAskedInOpenSweep(userId, deviceId, store) : new Set<string>();
  const targets = sweep ? groupsNow.filter((id) => !alreadyAsked.has(id)) : owing;

  // A SWEEP CUT SHORT IS NOT RECORDED AS DONE: the connection record is what stops the next
  // connection sweeping, so a sweep that stopped before every group was asked leaves it unwritten
  // and the next connection sweeps again.
  let sweepCutShort = false;
  let incomplete = false;
  let stoppedInBackground = false;
  if (targets.length > 0) {
    log(
      sweep
        ? `[HISTORY_RECONCILE] sweeping every group - ${reason}`
        : `[HISTORY_RECONCILE] no sweep - ${reason}; auditing ${owing.length} group(s) that never have been`
    );
    const pass = await reconcileAllGroups(
      mlsService,
      targets,
      log,
      // A PASS THAT OUTLIVES ITS CONNECTION is stopped on the fact, never on a clock: the app left
      // the screen (the OS suspends what is in flight and every election then fails in transport),
      // or the server is known unreachable.
      () =>
        !isAppInForeground()
          ? BACKGROUND_STOP
          : connectivity.isOffline
            ? 'offline or server unreachable'
            : null
    );
    if (endedBySignOut('during the pass')) return false;
    // DISCHARGED ON THE ASK ITSELF. `reconcileAllGroups` returns the groups a probe really left for,
    // which is shorter than `targets` by whatever was deferred - and those come back next time.
    noteGroupsAudited(userId, deviceId, pass.asked, store);
    incomplete = !pass.complete;
    stoppedInBackground = pass.stopped === BACKGROUND_STOP;
    sweepCutShort = sweep && incomplete;
    if (sweep) {
      // ATTEMPTS ARE COUNTED ONLY FROM A PASS NOBODY CUT: an election that failed while the app was
      // being suspended says nothing about its group. A group unreachable on its own every time
      // exhausts its attempts, and then stops holding the sweep open - named, so it surfaces.
      const exhausted = noteOpenSweepProgress(
        userId,
        deviceId,
        store,
        pass.asked,
        pass.stopped === null ? pass.unreachable : []
      );
      if (exhausted.length > 0) {
        log(
          `[HISTORY_RECONCILE] WARN ${exhausted.length} group(s) stayed unreachable for ${OPEN_SWEEP_UNREACHABLE_ATTEMPTS} passes and no longer hold the sweep open (still owed by the audit): ${exhausted
            .map((id) => id.slice(0, 8))
            .join(', ')}`
        );
        const blocked =
          pass.stopped !== null ||
          pass.threw > 0 ||
          pass.coalesced > 0 ||
          pass.unreachable.some((id) => !exhausted.includes(id));
        if (!blocked) sweepCutShort = false;
      }
    }
  } else {
    log(`[HISTORY_RECONCILE] no sweep - ${reason}; every group already audited`);
  }
  if (!sweepCutShort) {
    noteConnection(userId, deviceId, Date.now(), store);
    closeOpenSweep(userId, deviceId);
  }
  // A PASS THAT STOPPED BECAUSE THE APP WAS NOT ON SCREEN has nothing to restart it when the socket
  // survived the background (no reconnect, so no new connection): the return to the foreground does.
  // ARMED WHATEVER THE FOREGROUND STATE IS NOW: the app may be back already, and then it runs at once.
  // Deferred a microtask so this pass has returned first; the rerun then awaits it like any other caller.
  if (stoppedInBackground) {
    queueMicrotask(() => armForegroundRerun(mlsService, userId, deviceId, log));
  }
  return incomplete;
}

/**
 * The incarnation of `userId`'s message store, or `null` when the store cannot be opened or read -
 * which the decision reads as a new store, the answer that cannot leave a lost row unasked. Said at
 * warn: a connection that cannot read its own store is not the ordinary case.
 */
async function readMessageStoreIncarnation(
  userId: string,
  log: (msg: string) => void
): Promise<string | null> {
  try {
    return await (await getStorage(userId)).messageStoreIncarnation();
  } catch (e) {
    log(`[HISTORY_RECONCILE] WARN the message store cannot name its incarnation: ${String(e)}`);
    return null;
  }
}

/**
 * Opens the WebSocket, publishes a fresh KeyPackage, and reconciles
 * group state with the server.
 *
 * Steps on each (re-)connection:
 *  1. Guard: leader tab only.
 *  2. Connect to the chat gateway.
 *  3. Publish KeyPackages.
 *  4. Single pass over getUserGroups: welcome_request for any group
 *     absent from WASM, purge of stale states.
 *  5. Process invitations from our own other devices.
 */
export async function initializeConnection(
  deps: ConnectionDeps
): Promise<AbsentGroupVerdicts | undefined> {
  if (!getIsTabLeader()) {
    deps.log('[TAB] Follower tab - skipping initializeConnection.');
    return undefined;
  }

  const connected = await openGatewayConnection(deps);
  if (!connected) return undefined;

  return syncConnectionAfterWsOpen(deps);
}

/** The services whose `disconnect` is already said at the page's departure. */
const disconnectSaidAtDeparture = new WeakSet<IMlsService>();

/**
 * Sends the gateway's `disconnect` control frame when the page LEAVES - the departure
 * `utils/pageUnload.ts` decides, never a `beforeunload` that may be cancelled. Once per service.
 */
function sayDisconnectAtDeparture(mlsService: IMlsService): void {
  if (disconnectSaidAtDeparture.has(mlsService)) return;
  disconnectSaidAtDeparture.add(mlsService);
  onPageDeparture({ left: () => mlsService.sendDisconnect() });
}
