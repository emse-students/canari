/**
 * THE EXIT THIS DEVICE DECIDED AND THE SERVER HAS NOT ANSWERED YET.
 *
 * WHAT WAS WRONG, MEASURED. DEL-10 deletes a group with the link cut and reconnects. It recorded, on
 * `c6eb7b20`: one DELETE attempted while offline, zero on the first reconnect, zero on the second,
 * the group still listed on the server, and the deleter's own log carrying `[MLS] Message for absent
 * conversation ... - retry after restore`. The deletion had been LOST, and lost silently: the local
 * MLS state and the conversation row were destroyed anyway, so the server kept a group the client
 * could no longer open, and `discoverMissingGroups` handed it straight back as a placeholder.
 *
 * The seam was one `try/catch` in `exitGroupAndCleanup` that treated "the server said 404" and "there
 * was no server" as the same outcome, and then purged either way - a fallback used as a PATH. The two
 * are not the same fact and the difference is the whole defect: a status is an ANSWER, a transport
 * failure is the absence of one.
 *
 * WHAT REPLACES IT, AND WHY NOTHING HERE IS TIMED. The decision is written down BEFORE the call, in
 * durable storage. The row is removed only when the server ANSWERS - success, or a status saying the
 * group is already gone. A transport failure leaves it exactly where it is, logged at a level that
 * accuses, and the reconnect that follows replays it. So:
 *
 *  - IDEMPOTENCE comes from the row: one per `groupId`, so deciding twice cannot queue two calls, and
 *    a drain that runs twice over one row makes one call.
 *  - TERMINATION comes from a PROOF - the server's answer - never from an attempt count or a clock.
 *    An exit owed to a server that is down stays owed, which is the only honest state.
 *  - The TRIGGER is {@link ConnectivityStore.onReconnect}, an event, plus one pass at chat start for
 *    the app that was killed while offline and will never see an `online` event for that link.
 *
 * WHY IT IS NOT THE MESSAGE OUTBOX. `OutboxEntry`'s flusher sends THROUGH the MLS group, and the
 * purge this path performs is what destroys that group's state. The two calls replayed here are plain
 * authenticated HTTP and need no MLS tree at all, which is precisely why they can still be completed
 * after the local state is gone.
 *
 * WHAT IS DELIBERATELY NOT RECOVERED: the MLS broadcast that would have told the other members
 * immediately. It cannot be replayed - the group state it needed is gone - and it does not have to
 * be: the members learn of a deleted group from the server on their next pull, which is the same path
 * every offline member already uses.
 */
import type { IStorage, PendingGroupExit } from '$lib/db/types';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { GroupExitRefusedError } from '$lib/mls-client/mlsDeliveryApi';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { AccountSuspendedError } from '$lib/stores/authErrors';

/** Logger shape shared with the rest of `utils/chat` - the caller owns where the line goes. */
type Log = (message: string) => void;

/**
 * Whether a refusal says THE EXIT ALREADY HAPPENED, so the row has done its job and goes.
 *
 * ONE ANSWER, AND ONLY FROM THE DELIVERY SERVICE: a 403 in its JSON - the caller is not a member of
 * the group, the end state an exit asks for (`NotAGroupMemberError` reads it the same way next door).
 * An edge's or a portal's 403 page says nothing about the group. A 404 is never it: neither exit
 * route sends one (the delete tombstones idempotently and answers `{ status: 'deleted' }`, the leave
 * answers `{ status: 'removed' }`), so a 404 is an edge, a portal or a misrouted deploy.
 *
 * Every other refusal is a defect somewhere and NOT a reason to forget the decision.
 */
function exitAlreadyHappened(error: GroupExitRefusedError): boolean {
  return error.status === 403 && error.origin === 'gateway';
}

/**
 * What happened to an exit call that did not simply succeed. Three outcomes, two behaviours:
 *
 *  - `already-gone` - the server answered that the end state is reached. Nothing is owed.
 *  - `refused`      - the server is reachable and said no. The exit is KEPT: a server that is up and
 *                     refusing is a defect to find, never a decision to forget.
 *  - `unreachable`  - no answer at all. The exit is KEPT and the next reconnect replays it.
 */
export type ExitFailure = 'already-gone' | 'refused' | 'unreachable';

/**
 * Classify a failed exit call, ONCE, where both callers can ask.
 *
 * `exitGroupAndCleanup` and {@link drainPendingGroupExits} face the same three outcomes and must
 * agree about them: one deciding a 403 means "gone" while the other reads it as "refused" is a group
 * that is purged locally and never released server-side, which is DEL-10 all over again with the two
 * halves swapped. A shared classifier is the only way that disagreement cannot arise.
 */
export function classifyExitFailure(error: unknown): ExitFailure {
  // A SUSPENSION SAYS NOTHING ABOUT THE GROUP: no verdict, so the exit is KEPT and replayed once the
  // account is lifted (never `already-gone`, which would drop an owed leave). Not a defect either: it
  // is said by the suspension screen, so it does not accuse as `refused` does.
  if (error instanceof AccountSuspendedError) return 'unreachable';
  if (error instanceof GroupExitRefusedError) {
    return exitAlreadyHappened(error) ? 'already-gone' : 'refused';
  }
  // NOT "everything else is unreachable": a bug in this path throws too, and calling that a network
  // problem would keep a row for ever while blaming the link. `isTransportFailure` is the same
  // predicate `apiFetch` uses to decide the server is unreachable, so the two cannot drift.
  return isTransportFailure(error) ? 'unreachable' : 'refused';
}

/**
 * The one log line of a BEST-EFFORT server delete whose failure nothing retries (an orphan group a
 * failed creation or a merged duplicate leaves behind). Every swallowed branch logs, at the level its
 * TYPED outcome earns ({@link classifyExitFailure}): no answer or the service's own refusal is a
 * warning (the orphan stays for the server's collection); anything else is a defect of ours, an error.
 *
 * @param groupId The group the delete was for.
 * @param error What `deleteGroupOnServer` threw.
 * @param why What the delete was cleaning up, for the line.
 */
export function logBestEffortGroupDeleteFailure(
  groupId: string,
  error: unknown,
  why: string
): void {
  const short = groupId.slice(0, 8);
  const failure = classifyExitFailure(error);
  if (failure === 'unreachable' || error instanceof GroupExitRefusedError) {
    console.warn(
      `[EXIT] ${short}... ${why}: server delete not done (${failure}) - left to the server's collection:`,
      error
    );
    return;
  }
  console.error(`[EXIT] ${short}... ${why}: server delete failed on our side:`, error);
}

/**
 * Write down that this device owes the server an exit for `groupId`, before attempting it.
 *
 * Best-effort by necessity - a storage that refuses must not stop the user leaving a group - but a
 * FAILURE to record is never silent: without this row the exit is exactly as recoverable as it was
 * before DEL-10, so that loss is the one thing a reader needs if the deletion later comes back.
 *
 * WRITING THE ROW LOGS NOTHING, and that is deliberate. It happens on every single leave and delete,
 * and the obligation it announced is discharged a moment later by a `clearPendingGroupExit` that is
 * silent too - so the line said "owed to the server" about something that was not owed by the time
 * anyone read it. A reader learns to skip a line like that, and then skips the next one. Every
 * branch that leaves work behind still accuses, here and at the call site, so an `[EXIT]` line in a
 * log is now always an event: something could not be recorded, kept, or replayed.
 */
export async function recordPendingGroupExit(
  storage: IStorage | null | undefined,
  groupId: string,
  kind: PendingGroupExit['kind'],
  log: Log,
  noticeId?: string
): Promise<void> {
  if (!storage) {
    log(
      `[EXIT] ${groupId.slice(0, 8)}... ${kind} NOT recorded durably - no storage; a transport ` +
        'failure now would lose it'
    );
    return;
  }
  try {
    await storage.savePendingGroupExit({
      groupId,
      kind,
      requestedAt: Date.now(),
      ...(noticeId ? { noticeId } : {}),
    });
  } catch (e) {
    log(
      `[EXIT] ${groupId.slice(0, 8)}... ${kind} could NOT be recorded (${String(e)}) - a transport ` +
        'failure now would lose it'
    );
  }
}

/** Forget the exit owed for `groupId`. Called only where the server has answered. */
export async function clearPendingGroupExit(
  storage: IStorage | null | undefined,
  groupId: string,
  log: Log
): Promise<void> {
  if (!storage) return;
  try {
    await storage.deletePendingGroupExit(groupId);
  } catch (e) {
    // The call SUCCEEDED and only the bookkeeping failed, so the exit is done; the row that stayed
    // will be replayed once more on the next reconnect and answered with a 404, which clears it.
    // Logged because a row that will not clear is how a drain becomes a loop.
    log(`[EXIT] ${groupId.slice(0, 8)}... could not clear its pending row (${String(e)})`);
  }
}

/**
 * The groupIds this device owes an exit for - what discovery must refuse to re-create.
 *
 * Returns an EMPTY set when storage is absent or unreadable, and that is the safe direction here: an
 * empty set only means discovery re-creates a placeholder the drain will delete a moment later,
 * whereas inventing ids would hide real groups from a user who never asked to leave them.
 */
export async function pendingGroupExitIds(
  storage: IStorage | null | undefined
): Promise<Set<string>> {
  if (!storage) return new Set();
  try {
    return new Set((await storage.getPendingGroupExits()).map((e) => e.groupId));
  } catch {
    return new Set();
  }
}

/**
 * HOW LONG THIS EXIT HAS BEEN OWED, which is the one fact the kept-row lines could not carry.
 *
 * `requestedAt` has been written since this store existed and was read for ORDERING only, so a row
 * the link dropped a minute ago and a row a reachable server has refused on every reconnect for a
 * week produced the identical line. Those two call for opposite actions - wait, and go and find out
 * why - and the drain is the only place that sees both the decision's age and its outcome.
 *
 * NOT A COUNTER AND NOT AN EXPIRY. Nothing here decides anything from this number: the row is still
 * removed only by an answer, because termination comes from a proof. It is evidence for the reader,
 * which is what separates a mechanism that is merely correct from one that can be FOUND when it
 * stops being correct.
 *
 * Coarse on purpose - one unit, no decimals. The question it answers is "minutes or weeks", and a
 * precise duration in a line printed on every reconnect is precision nobody reads.
 */
export function owedFor(requestedAt: number, now = Date.now()): string {
  const ms = Math.max(0, now - requestedAt);
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min}min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/** One replayed exit, as the drain reports it. */
export type DrainOutcome = {
  groupId: string;
  kind: PendingGroupExit['kind'];
  /** `answered` - the server responded and the row is gone. `kept` - no answer, still owed. */
  result: 'answered' | 'kept';
};

/**
 * Replay every exit still owed, once each, and clear the ones the server answers.
 *
 * SAFE TO RE-ENTER, which {@link ConnectivityStore.onReconnect} requires of its listeners: a flapping
 * link fires it repeatedly, and a second pass over a row whose call already landed asks the server to
 * delete a group that is already gone - answered with a 404, which clears the row. The re-entrancy
 * guard is there so a flap during a slow call cannot make two in-flight copies of it.
 *
 * A ROW IS NEVER DROPPED FOR FAILING. There is no attempt counter and no expiry: a delete the server
 * has not answered is still owed a week later, and a row deleted "after N tries" would be this
 * defect wearing a budget. The one thing that removes a row is an answer.
 *
 * **AND "STILL OWED A WEEK LATER" IS NOW SOMETHING A READER CAN SEE.** Every line that keeps a row
 * carries how long it has been owed ({@link owedFor}), and the header line carries the oldest. That
 * is evidence and not a budget - nothing decides anything from the number - but without it the one
 * state this design deliberately allows, an exit owed indefinitely, was indistinguishable from a
 * link that flapped a minute ago, on a device whose log nobody reads until somebody asks why a
 * conversation vanished.
 */
let draining = false;

export async function drainPendingGroupExits(params: {
  storage: IStorage | null | undefined;
  mlsService: IMlsService;
  userId: string;
  log: Log;
}): Promise<DrainOutcome[]> {
  const { storage, mlsService, userId, log } = params;
  // BOTH REFUSALS ACCUSE, and DEL-10 is why. A drain that returns silently is indistinguishable
  // from a trigger that never fired, so a reconnect replaying nothing left a reader with two
  // causes and no way to tell them apart - which is exactly what the run of 2026-08-26 could not
  // settle. Neither branch is routine: storage is present by the time either trigger can run, and
  // re-entrancy needs a link flapping inside one drain. `owed.length === 0` below stays silent
  // because it IS routine - it happens on every reconnect of every session that owes nothing.
  if (!storage) {
    log('[EXIT] reconnect replayed nothing - no storage to read the owed exits from');
    return [];
  }
  if (draining) {
    log('[EXIT] reconnect replayed nothing - a drain is already running');
    return [];
  }
  draining = true;
  try {
    let owed: PendingGroupExit[];
    try {
      owed = await storage.getPendingGroupExits();
    } catch (e) {
      log(`[EXIT] pending exits unreadable (${String(e)}) - nothing replayed`);
      return [];
    }
    if (owed.length === 0) return [];
    // THE OLDEST, because the rows are sorted oldest-first and one number decides whether this line
    // is routine. A reconnect replaying three exits from thirty seconds ago is a link that flapped;
    // the same line naming nine days is a defect that has been surviving every reconnect since.
    log(
      `[EXIT] replaying ${owed.length} exit(s) the server never answered - oldest owed for ${owedFor(owed[0].requestedAt)}`
    );

    const outcomes: DrainOutcome[] = [];
    for (const entry of owed) {
      const short = entry.groupId.slice(0, 8);
      try {
        if (entry.kind === 'delete' || entry.kind === 'delete-self') {
          // Resolves only on the delivery service's own answer (an absent group is answered
          // `deleted` too). A throw lands below: only the service's own 403 clears the row
          // (`classifyExitFailure`), every other refusal and every non-answer keeps it. "Mes notes"
          // says it knows its kind, or the server refuses it (`SELF_CONVERSATION_KIND_UNSTATED`).
          if (entry.kind === 'delete-self')
            await mlsService.deleteGroupOnServer(entry.groupId, 'self');
          else await mlsService.deleteGroupOnServer(entry.groupId);
          log(`[EXIT] ${short}... ${entry.kind} replayed - server deleted it`);
        } else {
          // THE NOTICE'S ID GOES WITH IT: a leave replayed here could not send its `memberLeft`, so
          // the server records the departure and the members draw the line (RM-8).
          await mlsService.removeMemberFromServer(entry.groupId, userId, entry.noticeId);
          log(`[EXIT] ${short}... leave replayed - server removed this user`);
        }
        // The per-user dismiss is what stops the OTHER devices of this account showing the group
        // again (rules 3 & 5). It was lost with the exit, so it is replayed with it - and its own
        // failure may not keep the row, because the exit itself has been answered.
        await mlsService.dismissGroup(entry.groupId).catch((e: unknown) => {
          log(`[EXIT] ${short}... dismiss not recorded on the server (${String(e)})`);
        });
        await clearPendingGroupExit(storage, entry.groupId, log);
        outcomes.push({ groupId: entry.groupId, kind: entry.kind, result: 'answered' });
      } catch (e) {
        const failure = classifyExitFailure(e);
        if (failure === 'already-gone') {
          // The same outcome, its own line: a key-distribution group is ended with its community and
          // never by this route, so "already done" would name something that did not happen.
          log(
            e instanceof GroupExitRefusedError && e.code === 'KEY_DISTRIBUTION_GROUP'
              ? `[EXIT] ${short}... ${entry.kind} refused KEY_DISTRIBUTION_GROUP - a key-distribution group is ended with its community, never by this device; nothing owed - clearing`
              : `[EXIT] ${short}... ${entry.kind} already done server-side - clearing`
          );
          await clearPendingGroupExit(storage, entry.groupId, log);
          outcomes.push({ groupId: entry.groupId, kind: entry.kind, result: 'answered' });
          continue;
        }
        // KEPT, AND THE TWO REASONS ARE LOGGED SEPARATELY, because they call for different actions:
        // no answer means try again when the link is back, while a refusal with a status means the
        // server is up and something is wrong with the request or with it.
        const age = owedFor(entry.requestedAt);
        if (failure === 'unreachable') {
          log(
            `[EXIT] ${short}... ${entry.kind} still unreachable - kept, will retry on reconnect (owed for ${age})`
          );
        } else {
          log(
            `[EXIT] ${short}... ${entry.kind} REFUSED by a reachable server (${String(e)}) - kept (owed for ${age})`
          );
        }
        outcomes.push({ groupId: entry.groupId, kind: entry.kind, result: 'kept' });
      }
    }
    return outcomes;
  } finally {
    draining = false;
  }
}

/** What the registered drain needs, read lazily - storage and MLS both arrive after login. */
type DrainDeps = {
  getStorage: () => IStorage | null | undefined;
  ensureMls: () => IMlsService;
  getUserId: () => string;
  log: Log;
};

let registered: DrainDeps | null = null;
let unsubscribeReconnect: (() => void) | null = null;

/**
 * Bind the drain to connectivity returning, for one session.
 *
 * ONE LIFECYCLE, like the outbox next door: login registers, logout unregisters, and no flag decides
 * whether a listener exists. The teardown matters as much as the install - a listener left behind
 * would replay the previous user's exits with the next user's token.
 *
 * `connectivity.onReconnect` and not `window.online`, for the reason WP-OUTBOX-1 measured: offline is
 * `!isOnline || !serverReachable`, two facts restored by two different events, and only this seam
 * means "the condition that blocked you has cleared".
 */
export function registerPendingGroupExitDrain(deps: DrainDeps): void {
  unregisterPendingGroupExitDrain();
  registered = deps;
  unsubscribeReconnect = connectivity.onReconnect(() => {
    void flushPendingGroupExits();
  });
}

/** Detach the reconnect listener and forget the session it closed over. */
export function unregisterPendingGroupExitDrain(): void {
  unsubscribeReconnect?.();
  unsubscribeReconnect = null;
  registered = null;
  draining = false;
}

/**
 * Replay the owed exits of the registered session, now.
 *
 * Called on reconnect AND once from startup, and the second call is not redundant: an app KILLED
 * while offline comes back with the link already up, so no `online` edge ever fires for it and the
 * event alone would leave the row owed until the next flap. One pass at startup is what makes the
 * recovery independent of how the app came back.
 */
export async function flushPendingGroupExits(): Promise<DrainOutcome[]> {
  if (!registered) return [];
  const { getStorage, ensureMls, getUserId, log } = registered;
  const userId = getUserId();
  if (!userId) return [];
  return drainPendingGroupExits({ storage: getStorage(), mlsService: ensureMls(), userId, log });
}

/**
 * Reset the re-entrancy guard. Tests only - a module-level flag left set by a rejected drain would
 * silence every later one in the same process, and a test file is the only place that can happen.
 */
export function resetDrainGuardForTests(): void {
  draining = false;
}
