import { swallowed } from '$lib/utils/swallowed';
import { Log } from '$lib/utils/Log';
import { errorName } from '$lib/utils/errorName';
import { guardedStorage, guardedStorageRead } from '$lib/utils/browserStorage';
import { GroupDrainAbandonedError, type IMlsService } from '$lib/mls-client/IMlsService';
import { canonicalIdentity } from '$lib/mls-client/leafIdentity';
import { appendLog } from '$lib/utils/sessionLog';
import { forEachBounded, NETWORK_READ_CONCURRENCY } from '$lib/utils/boundedConcurrency';
import { forgetOwedPulls, owedPullsIn, resetOwedPulls } from '$lib/utils/chat/historyOverheardPull';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { coverageFallsShort } from '$lib/utils/chat/historyWindow';

/**
 * When a device asks whether it holds the same history as its peers, and how it stops asking.
 *
 * This replaces the awaiting-history registry and everything built on top of it - the durable
 * marker, the reason ranks, the vouching, the 30-day give-up horizon, the 15-minute sweep, the
 * response-window store and the "history pending" banner. All of that existed to answer one
 * question: *asking is expensive, so what evidence justifies an ask, and what discharges it?* It
 * could not be answered, because the evidence was durable and its discharge condition was
 * unreachable - measured in production, both devices of a two-device DM carried a marker for 1.9
 * days, neither able to vouch for the other.
 *
 * **The question is gone rather than answered: asking is no longer expensive.** A state key is one
 * small frame, one conversation row, and - on a cache hit - no read of the messages at all, so a
 * device may simply ask on every connection and believe the answer. Nothing has to be remembered
 * between sessions, so nothing has to be discharged.
 *
 * "Not expensive" is a claim about the FAN-OUT as much as about this device, and it was measured
 * rather than assumed: the probe is an MLS group broadcast, so the server used to write a queued row
 * and fire a silent push per member device - waking devices that the election can never pick,
 * because it only ever picks one that is online. A transport frame is now delivered to the online
 * members and to nobody else (`messaging.service.ts`, `postApplicationMessage`).
 *
 * IT WAS ONLY EVER A CLAIM ABOUT FRAMES, and the second measurement is the one that matters here: a
 * pass is cheap in traffic and was expensive in TIME. Nine groups took 4.35 s on a device, ~480 ms
 * each, and that cost is the election round trip - HTTP, holding no MLS lock, and serialised for a
 * reason that only ever applied to the sends it precedes. See {@link reconcileAllGroups}. The lesson
 * generalises past this file: "one small frame" bounds the bytes and says nothing about the latency
 * of asking permission to send it.
 *
 * What is left here is small on purpose:
 *
 * - **the triggers**, which are all state EDGES - a connection, a fresh join, a frame that could not
 *   be decrypted, a peer coming back online. The next edge IS the retry, so there is no retry;
 * - **one further edge raised by an ANSWER rather than by this device**: a peer that says its own
 *   history does not reach as far back as we asked. See {@link noteCoverageShortfall}, which is the
 *   only walk here and the only one that needed a termination proof;
 * - **a coalescing window**, so a replay that fails on forty frames of one group asks once;
 * - **the mailbox barrier**: no ask leaves while this device still has inbound frames to apply.
 *   Reconciliation is meant to be EXCEPTIONAL, and a device that compares itself against a peer
 *   while its own queue is still draining reports a difference it is in the middle of closing by
 *   itself - then repairs it by asking for messages already on their way;
 * - **the set of groups whose ask could not even be attempted**, with what blocked it - nobody
 *   online, or no probe sender installed yet. In memory, and it answers exactly that question -
 *   never "is this conversation broken", the conflation that produced the old marker. It exists
 *   because those two triggers arrive with their evidence already spent: the frame that raised them
 *   is acked and gone, so an ask dropped here is a repair nothing will ever ask for again.
 *
 * @see docs/wiki/protocols/history-reconciliation.md
 */

/**
 * How long a group is considered already-asked after a probe goes out.
 *
 * **It schedules nothing and it is not a retry.** Its only job is to collapse a burst of identical
 * triggers into one ask - a replay giving up on forty frames of the same conversation raises forty
 * edges for one difference. Being wrong about it costs at most one duplicated probe (harmless: the
 * responder answers a difference that is now empty) or one repair deferred to the next edge, and
 * the next connection re-asks unconditionally either way.
 */
const PROBE_COALESCE_MS = 30_000;

/**
 * Groups whose probe went out recently, with the instant it stops counting as recent and whether the
 * ask was raised for a frame this device cannot read (`incomplete`, see {@link recentlyAsked}).
 */
const asked = new Map<string, { until: number; incomplete: boolean }>();

/**
 * The ask a burst of unreadable frames has already raised, per group, with how many further
 * triggers it has absorbed. Exists so one group is EVALUATED ONCE per burst, not once per frame.
 *
 * Measured on a Pixel 6a (prod 1.2.7, 2026-10-14): a cold start replayed dozens of unreadable
 * frames of one group in 250 ms, and each one called {@link reconcileGroup}, which answered the
 * second onward with "not asking again" - a line per frame about ONE decision. The line was true
 * and the count was the symptom: the caller asked the same question N times. The fix is at the
 * source and it is a fact, not a clock: while the first ask is still being evaluated (it awaits the
 * mailbox drain, which IS the burst) a further trigger carries no new information.
 */
const raised = new Map<string, { done: Promise<boolean>; absorbed: number }>();

/**
 * How many further triggers each group deferred as `no-probe-sender` absorbed, said once when
 * {@link retryDeferredReconciliations} discharges the deferral. Without it every lost frame of a
 * drain that outran the session's probe sender re-ran the proof walk and logged two lines (~550
 * bytes) for an ask that cannot leave: measured 2026-12-30, one per frame of a 10161 frame drain.
 */
const absorbedWhileNoSender = new Map<string, number>();

/** Whether `groupId` is parked because no probe sender is installed yet. */
function awaitsProbeSender(groupId: string): boolean {
  // With a sender installed the deferral is stale (its discharge is owed): a trigger flows on.
  return deferred.get(groupId) === 'no-probe-sender' && sendProbe === null;
}

/**
 * Whether a reconcile for `groupId` is already RAISED: being evaluated through {@link raiseReconcile},
 * or deferred until a probe sender exists (then it is the same ask, parked, and a further trigger
 * carries nothing new).
 */
export function isReconcileRaised(groupId: string): boolean {
  return raised.has(groupId) || awaitsProbeSender(groupId);
}

/**
 * Raises a reconcile for a group whose frames are unreadable, collapsing a burst into ONE evaluation.
 *
 * The first call runs {@link reconcileGroup}; every call made before it settles is absorbed and
 * counted, and the count is said once when it settles - the one line that replaces N.
 */
export function raiseReconcile(
  mlsService: Parameters<typeof reconcileGroup>[0],
  groupId: string,
  log: (msg: string) => void
): Promise<boolean> {
  const pending = raised.get(groupId);
  if (pending) {
    pending.absorbed++;
    return pending.done;
  }
  // DEFERRED FOR WANT OF A PROBE SENDER COUNTS AS RAISED: the ask is parked, the proof and the walk
  // reopening were done by the trigger that parked it, and nothing can leave until the session
  // installs its sender, whose discharge (`retryDeferredReconciliations`) is the one ask.
  if (awaitsProbeSender(groupId)) {
    // THE FRAME IS STILL THE PROOF: the deferral may have been set by a caller that opened none
    // (recovery, the sweep), and discharging it then would probe with `incomplete: false` - a false
    // proof of completeness. Idempotent, and a new loss reopens the walk exactly as an evaluated one.
    openUnrepairedProof(groupId);
    reopenWalkOnNewLoss(groupId, log);
    absorbedWhileNoSender.set(groupId, (absorbedWhileNoSender.get(groupId) ?? 0) + 1);
    return Promise.resolve(false);
  }
  // THE FRAME IS THE PROOF, so it is recorded before the ask that carries it - and a NEW frame
  // widens the gap every recorded agreement was measured against, so it re-opens the walk.
  openUnrepairedProof(groupId);
  reopenWalkOnNewLoss(groupId, log);
  const entry = { done: Promise.resolve(false), absorbed: 0 };
  raised.set(groupId, entry);
  entry.done = reconcileGroup(mlsService, groupId, log).finally(() => {
    raised.delete(groupId);
    if (entry.absorbed > 0) {
      log(
        `[HISTORY_RECONCILE] ${groupId.slice(0, 8)}… ${entry.absorbed} further unreadable frame(s) raised the same ask while it was being evaluated - one evaluation, not ${entry.absorbed + 1}`
      );
    }
  });
  return entry.done;
}

/**
 * The member the server elected for the ask currently in flight, per group.
 *
 * **The election is RANDOM, and deliberately so**: a backgrounded Android holds its WebSocket open,
 * so `user:online` is true while the app cannot process the frame, and the delivery service
 * randomises the responder precisely *"so those retries rotate past a frozen peer to a genuinely
 * reachable one"*. It says `retries` because it assumes there are some. **There were none**, and
 * this map is what lets there be: it names the member an ask reached, so a trigger raised while that
 * ask is still in flight can go somewhere else instead of being swallowed as a duplicate.
 */
const electedFor = new Map<string, string>();

/**
 * Members already solicited on the current escalation walk for a group, never re-elected while it
 * runs. A fresh, non-escalating ask starts a new walk and clears it.
 */
const chased = new Map<string, Set<string>>();

/**
 * The groups this device can PROVE incomplete, with the members that answered "I hold nothing you
 * lack" to an ask carrying that proof - specified before it was built, because three earlier
 * attempts at carrying "this group is incomplete" across an exchange were each wrong in a different
 * way (a durable marker read as "have I already asked", a coalescing clock, an absence read as
 * silence). See history-reconciliation.md, "HEAL-repair lands on a coin flip".
 *
 * - **WHAT is remembered**: an entry exists while this device holds a frame of the group it cannot
 *   read (an evidence edge opened it: {@link raiseReconcile}, {@link escalateReconciliation}) and no
 *   repair has landed since. Its set names the members that ANSWERED such an ask with
 *   `history_cannot_repair` - each one compared our store against its own over our window and holds
 *   nothing in it we lack. Never an absence: a member that said nothing is not in it.
 * - **For HOW LONG**: in memory, until the repair lands. Not a session-crossing fact - the next boot
 *   replays the frames and proves the gap again, which re-opens it.
 * - **WHAT discharges it**: {@link noteRepairLanded} - a history bundle that added messages to this
 *   group's store. An agreement is a statement about TWO stores, and the one this device can watch
 *   change is its own: once a repair changed it, every recorded agreement compared against a store
 *   that no longer exists. Never a peer saying anything, never the coalescing window, never a clock.
 *
 * WHY IT FIXES THE COIN FLIP: the server elects a random online member, and on the measured run one
 * of three held the messages. Each answer excludes one member that cannot help, the set only grows
 * while the proof stands, and the server answers `no_peer_online` with a positive `excludedOnline`
 * when nobody reachable is left - so the walk reaches the holder or ends on a delivered fact, in at
 * most one election per member.
 */
const unrepaired = new Map<string, Set<string>>();

/**
 * Opens the proof for a group: this device holds a frame of it that it cannot read. Idempotent - a
 * proof already open keeps the members it has already excluded.
 */
function openUnrepairedProof(groupId: string): void {
  if (!unrepaired.has(groupId)) unrepaired.set(groupId, new Set());
}

/**
 * A frame this device had never seen was just LOST: the members that said they hold nothing we lack
 * are no longer excluded.
 *
 * **Their answers compared against a smaller gap.** `history_cannot_repair` states that a member
 * holds nothing in our window that we lack - and a frame lost AFTER that answer is a message we now
 * lack, held first of all by its sender. Keeping the set would skip exactly that member: a walk that
 * had already ended on `no_peer_online` would answer every later loss with the same empty election,
 * for the rest of the session, while the holder sat online (review of #3762). Only a live loss does
 * this: a replay (`escalateReconciliation`) re-accuses frames the walk already asked about, so it
 * keeps the set, and a burst is one call here because `raiseReconcile` absorbs the rest.
 */
function reopenWalkOnNewLoss(groupId: string, log: (msg: string) => void): void {
  const cannotRepair = unrepaired.get(groupId);
  if (!cannotRepair || cannotRepair.size === 0) return;
  log(
    `[HISTORY_RECONCILE] a new frame of ${groupId.slice(0, 8)}… was lost - the ${cannotRepair.size} member(s) that held nothing we lacked may hold it, eligible again`
  );
  cannotRepair.clear();
}

/** Whether this device holds an open proof of incompleteness for `groupId` (see {@link unrepaired}). */
export function holdsUnrepairedProof(groupId: string): boolean {
  return unrepaired.has(groupId);
}

/**
 * Why a reconciliation could not even be ATTEMPTED - which is also the name of the edge that would
 * let it be attempted.
 *
 * Both are facts about a MOMENT rather than about the conversation, and that distinction is the
 * whole design: the durable marker these replace recorded "this conversation is missing history", a
 * claim nothing on this device was ever in a position to withdraw.
 */
type DeferredReason =
  /** The server elected nobody - every other member was offline. Lifted when a peer comes back. */
  | 'no-peer-online'
  /**
   * No probe sender was installed yet, so there was nothing to ask WITH.
   *
   * **This is the one that lost a conversation for good.** The session installs the sender in
   * `sessionAuth` (it is the only place holding the store, the device key and the MLS client at
   * once), and inbound frames are already draining by then. A frame MLS can never decrypt asks for
   * the one repair that exists and is ACKed in the same breath - correctly, since no redelivery can
   * ever make it decrypt - so dropping the ask here destroyed the request and the evidence together,
   * and no later edge could raise it again. Measured on a production DM: permanently unreadable
   * frames at epoch 6, `no probe sender registered` on every boot, and the group never healed.
   *
   * It used to be masked: the connection swept every group unconditionally, so the next connection
   * re-asked by accident. Making the sweep conditional (see {@link connectionSweepDecision}) removed
   * the accident and left the drop, which is what turned a hidden fault into a permanent one.
   */
  | 'no-probe-sender';

/** Groups whose reconciliation could not be attempted, with what is blocking it. */
const deferred = new Map<string, DeferredReason>();

/**
 * What each member has told us about where its OWN completeness begins, per group.
 *
 * **A fact, not a chase state, and that is what keeps it from needing a lifecycle.** A device states
 * its coverage as the later of the shared floor and its own retention window, and a retention window
 * only ever slides FORWARD - so a member that says "I am complete from ninety days ago" can never
 * later cover more of the past. The claim is therefore sound for as long as the session lasts, and
 * nothing has to decide when to forget it or whether a chase is still open.
 *
 * It is read at exactly one moment: building the exclusion list for the next election of a coverage
 * chase. It is deliberately NOT consulted by an ordinary reconciliation - that one is about CONTENT,
 * and a member with a short memory still receives every new message and is a perfectly good peer to
 * compare the recent past against.
 */
const coverageStated = new Map<string, Map<string, number>>();

/**
 * Sends this device's state key for a group, resolving `true` when it went out.
 *
 * Registered by the session rather than threaded through every caller: reconciliation is triggered
 * from four places and only the session holds the store, the device key and the MLS client at once.
 */
export type HistoryProbeSender = (
  groupId: string,
  ask: {
    /**
     * This device holds frames of the group it cannot read and no repair has landed since - see
     * {@link unrepaired}. Carried on the probe so a responder that holds nothing we lack ANSWERS
     * instead of staying silent: the one case where silence would end a walk on a false proof.
     */
    incomplete: boolean;
  }
) => Promise<boolean>;

let sendProbe: HistoryProbeSender | null = null;

/**
 * Installs the probe sender for this session, or clears it on teardown.
 *
 * Its absence is LOGGED at the point of use rather than passed over: a session that forgot to
 * register one would reconcile nothing at all, silently, and look exactly like a fleet with no peers
 * online.
 *
 * **Installing one is an EDGE, and the caller must discharge it**: every group deferred as
 * `no-probe-sender` became askable at this instant, and nothing else will raise those triggers
 * again - the frames that raised them are acked and gone. Call
 * {@link retryDeferredReconciliations} straight after, in the same tick, so no frame drained in
 * between falls in the gap.
 */
export function setHistoryProbeSender(fn: HistoryProbeSender | null): void {
  sendProbe = fn;
}

// ── Whether a connection needs a sweep at all ────────────────────────────────────────────────────

/**
 * The server's message retention window, mirrored from `RETENTION_WINDOW_MS`
 * (`apps/chat-delivery-service/src/retention.constants.ts`).
 *
 * **THE TWO MUST MOVE TOGETHER, and this one may never be the larger.** It decides how long a device
 * may be away before it stops trusting the server's queue to have kept everything for it: shorter
 * than the server's window costs a sweep nobody needed, longer would skip the one sweep that was.
 */
const SERVER_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

const lastConnectedKey = ACCOUNT_KEY.lastConnected;

/**
 * What a device remembers of its last connection: WHEN, and against WHICH message store
 * (`IStorage.messageStoreIncarnation`). `store` is `undefined` for a record written before the store
 * was named (a bare number), which no named store honours.
 */
type ConnectionRecord = { at: number; store: string | null | undefined };

function readLastConnected(userId: string, deviceId: string): ConnectionRecord | null {
  const raw = guardedStorageRead<string | null>(
    'historyReconcile',
    'reading the last connection',
    'taken as not connected recently; the sweep runs',
    () => localStorage.getItem(lastConnectedKey(userId, deviceId)),
    null
  );
  if (!raw) return null;
  try {
    const legacy = Number(raw);
    if (Number.isFinite(legacy)) return { at: legacy, store: undefined };
    const parsed = JSON.parse(raw) as Partial<{ at: unknown; store: unknown }>;
    const at = Number(parsed?.at);
    if (!Number.isFinite(at)) return null;
    return { at, store: typeof parsed.store === 'string' ? parsed.store : null };
  } catch (e) {
    // An unreadable record is not "connected recently" - fall through to sweeping, which is the
    // answer that cannot lose a message.
    Log.w('historyReconcile', 'the last-connection record is malformed - ignored', errorName(e));
    return null;
  }
}

/**
 * Whether this connection should compare every group against its peers, and WHY.
 *
 * **The sweep used to be unconditional, and that was the whole cost.** Every connection asked every
 * local group - nine groups on a device meant nine probes out and their answers back, on a server
 * carrying no other traffic, and the receiving side counted those frames as arriving messages. The
 * mechanism announced itself as a backlog and, for two people talking, was pure noise.
 *
 * It is a HEAL, so it runs on evidence. Three things can leave a gap and only one of them needs a
 * sweep:
 *
 *  - a frame that arrived and could never be applied - already triggers `reconcileGroup` where it
 *    happens (`handleUnreadableFrame`, the replay's `sawUnreadableFrame`), against the one group
 *    that saw it;
 *  - a frame that never arrived - the server still holds it, unacknowledged, and redelivers it. A
 *    frame the client could not apply is deliberately NOT acked (`shouldAckAfterSuccess`), so the
 *    queue itself is the record, and no peer needs asking;
 *  - a frame the server no longer holds, because this device was away longer than it keeps things.
 *    Nothing local witnesses that, and it is the only case a sweep answers.
 *
 * So the question is exactly "could the server have dropped something for me", and the durable
 * answer is when this device last connected. **This is not a clock driving work**: nothing is
 * scheduled, nothing fires on an interval, and being wrong costs one sweep or one deferred repair,
 * never a lost message. An absent record means a new or restored store - which is also the case that
 * needs everything - so one value answers both.
 */
export function connectionSweepDecision(
  userId: string,
  deviceId: string,
  now: number = Date.now(),
  /**
   * The incarnation of the message store this connection reads (`IStorage.messageStoreIncarnation`),
   * `null` when the store cannot name one. THE RECORD ANSWERS "WHEN DID I LAST ASK", NEVER "IS MY
   * STORE WHOLE": a record written against another store - a table lost and made again - is not
   * evidence about this one (2026-11-25, `docs/wiki/frontend/local-store-rebuild.md`). Left out only
   * by tests of the clock alone.
   */
  store?: string | null
): { sweep: boolean; reason: string } {
  const last = readLastConnected(userId, deviceId);
  if (last === null) {
    return { sweep: true, reason: 'no record of an earlier connection - new or restored store' };
  }
  if (store !== undefined) {
    if (store === null) {
      return { sweep: true, reason: 'the local message store cannot name its incarnation' };
    }
    if (last.store !== store) {
      return {
        sweep: true,
        reason:
          'the local message store is not the one the last connection saw - its rows may be gone',
      };
    }
  }

  const awayMs = now - last.at;
  if (awayMs < 0) {
    // The record is in the future: the device clock moved backwards, so the age is unusable. Sweep,
    // for the same reason unreadable storage sweeps.
    return { sweep: true, reason: 'last-connected timestamp is in the future - clock moved back' };
  }

  const awayDays = Math.floor(awayMs / 86_400_000);
  if (awayMs >= SERVER_RETENTION_MS) {
    return { sweep: true, reason: `away ${awayDays} d, past what the server keeps` };
  }
  return { sweep: false, reason: `away ${awayDays} d, inside what the server keeps` };
}

/**
 * Records that this device is connected NOW, which is what the next connection reasons about.
 *
 * Written on every connection whether or not it swept: the question is how long the device was
 * away, not when it last repaired itself.
 */
export function noteConnection(
  userId: string,
  deviceId: string,
  now: number = Date.now(),
  /** The incarnation of the store this connection read - see {@link connectionSweepDecision}. */
  store: string | null = null
): void {
  const record: ConnectionRecord = { at: now, store };
  guardedStorage(
    'historyReconcile',
    'recording this connection',
    'the next connection sweeps every group - the old behaviour, the safe one',
    () => localStorage.setItem(lastConnectedKey(userId, deviceId), JSON.stringify(record))
  );
}

/**
 * How many passes may find ONE group unreachable (its election never left the device while the pass
 * itself was not cut) before the sweep stops waiting for it. A counted fact about that group, not a
 * clock: a group that is always unreachable would otherwise hold the sweep open for ever and make
 * every later connection sweep again.
 */
export const OPEN_SWEEP_UNREACHABLE_ATTEMPTS = 3;

/**
 * THE GROUPS ASKED WITHIN A SWEEP THAT HAS NOT FINISHED, keyed by the message store AND by the
 * generation it was owed for. A sweep cut short - the app left the screen, the link dropped - is not
 * recorded as done, so the next connection sweeps again; restarting from the head every time let the
 * tail of a long list starve behind a head that is asked first and cut again. The next sweep asks
 * only the groups this record does not hold, and a sweep that completes closes it.
 *
 * `owedFor` is the last-connected value the sweep set out to cover (`null`: there was none): a
 * connection that has since been recorded is another generation, and nothing in this record is
 * evidence about it. `openedAt` bounds it by what the server keeps, so a record nobody closed cannot
 * outlive the frames it was about.
 */
type OpenSweep = {
  store: string | null;
  owedFor: number | null;
  openedAt: number;
  groupIds: string[];
  /** Passes that found the group unreachable, never cut by a stop. */
  attempts: Record<string, number>;
};

function readOpenSweepRecord(
  userId: string,
  deviceId: string,
  store: string | null,
  now: number
): OpenSweep | null {
  const raw = guardedStorageRead<string | null>(
    'historyReconcile',
    'reading the open sweep',
    'taken as no sweep open; the sweep starts again',
    () => localStorage.getItem(ACCOUNT_KEY.openSweep(userId, deviceId)),
    null
  );
  if (!raw) return null;
  try {
    const held = JSON.parse(raw) as Partial<OpenSweep>;
    // A sweep owed for another store is another sweep: nothing in it is evidence about this one.
    if (held.store !== store || !Array.isArray(held.groupIds)) return null;
    // ANOTHER GENERATION: a connection was recorded since, so the sweep this record belonged to is
    // over (or was never the one now owed).
    if ((held.owedFor ?? null) !== (readLastConnected(userId, deviceId)?.at ?? null)) return null;
    if (typeof held.openedAt !== 'number' || now - held.openedAt >= SERVER_RETENTION_MS)
      return null;
    return {
      store,
      owedFor: held.owedFor ?? null,
      openedAt: held.openedAt,
      groupIds: held.groupIds,
      attempts: held.attempts && typeof held.attempts === 'object' ? held.attempts : {},
    };
  } catch (e) {
    Log.w('historyReconcile', 'the open-sweep record is malformed - ignored', errorName(e));
    return null;
  }
}

/** The groups an unfinished sweep already asked for this store; empty when none is open. */
export function groupsAskedInOpenSweep(
  userId: string,
  deviceId: string,
  store: string | null,
  now: number = Date.now()
): Set<string> {
  return new Set(readOpenSweepRecord(userId, deviceId, store, now)?.groupIds ?? []);
}

/**
 * Adds `groupIds` to the open sweep (opening it, stamped with the generation it is owed for), so the
 * next one skips them, and counts one more attempt against each of `unreachable`. Returns the groups
 * whose attempts are now exhausted ({@link OPEN_SWEEP_UNREACHABLE_ATTEMPTS}): the caller closes the
 * sweep and reports them, so the defect surfaces instead of holding the sweep open.
 */
export function noteOpenSweepProgress(
  userId: string,
  deviceId: string,
  store: string | null,
  groupIds: Iterable<string>,
  unreachable: Iterable<string> = [],
  now: number = Date.now()
): string[] {
  const exhausted: string[] = [];
  try {
    const held = readOpenSweepRecord(userId, deviceId, store, now);
    const done = new Set(held?.groupIds ?? []);
    const attempts = { ...held?.attempts };
    for (const id of groupIds) {
      done.add(id);
      delete attempts[id];
    }
    for (const id of unreachable) {
      attempts[id] = (attempts[id] ?? 0) + 1;
      if (attempts[id] >= OPEN_SWEEP_UNREACHABLE_ATTEMPTS) exhausted.push(id);
    }
    const record: OpenSweep = {
      store,
      owedFor: held ? held.owedFor : (readLastConnected(userId, deviceId)?.at ?? null),
      openedAt: held ? held.openedAt : now,
      groupIds: [...done],
      attempts,
    };
    guardedStorage(
      'historyReconcile',
      'saving the open sweep',
      'the next sweep restarts from the head - wasteful, never wrong',
      () => localStorage.setItem(ACCOUNT_KEY.openSweep(userId, deviceId), JSON.stringify(record))
    );
  } catch (error) {
    // The record could not even be BUILT (a held record that no longer parses): same consequence.
    Log.w(
      'historyReconcile',
      'open sweep not recorded - the next sweep restarts from the head',
      error
    );
  }
  return exhausted;
}

/** Closes the open sweep: a sweep that covered every group needs no memory. */
export function closeOpenSweep(userId: string, deviceId: string): void {
  guardedStorage('historyReconcile', 'closing the open sweep', 'the next sweep resumes it', () =>
    localStorage.removeItem(ACCOUNT_KEY.openSweep(userId, deviceId))
  );
}

/** Test seam: forgets this device's connection record so a case starts from a known state. */
export function resetConnectionRecord(userId: string, deviceId: string): void {
  guardedStorage('historyReconcile', 'forgetting the connection record', 'a test keeps it', () =>
    localStorage.removeItem(lastConnectedKey(userId, deviceId))
  );
}

// ── The one-shot audit, for damage that predates the mechanism that would have caught it ─────────

/**
 * Which round of the one-shot audit this build asks for. **Bumping it re-runs the audit on every
 * device in the fleet, once**, and that is the only way to run it again.
 *
 * WHY AN AUDIT EXISTS AT ALL. Every other trigger needs a live witness: an unreadable frame, a
 * replay that gave up, a device away past what the server keeps. A conversation damaged BEFORE the
 * repair path worked has none of them left - the frame that would have raised it was acked and
 * deleted at the time, so the local store holds an ABSENCE, and an absence is not detectable from
 * one side. Measured on a production DM (2026-08-13): a clean boot with three devices online raised
 * one line, `no sweep`, and nothing asked, because nothing was left to ask.
 *
 * So the audit is not a repair and not a schedule - it is a one-time reason to COMPARE, on devices
 * that have no reason of their own. Generation 1 is the amnesty for everything that predates the
 * deferred-ask fix.
 *
 * GENERATION 2 (2026-11-26) is the heal for the v23 rebuild of 1.8.1, which lost the whole message
 * table of some Android and desktop devices on their first open (`docs/wiki/frontend/local-store-rebuild.md`).
 * Their connection and audit records survived the table, so they swept nothing and audited nothing,
 * and their peers - who still hold every row - were never asked. One probe per group, once, fleet-wide:
 * the incarnation now carried by both records (`IStorage.messageStoreIncarnation`) is what makes the
 * NEXT table loss raise its own sweep without a bump.
 */
export const HISTORY_AUDIT_GENERATION = 2;

const auditKey = ACCOUNT_KEY.historyAudit;

/** What a device remembers of the audit: which round it ran, and which groups it really asked. */
type AuditRecord = { generation: number; groupIds: string[]; store?: string | null };

/**
 * `store`: the incarnation of the message store asking (`IStorage.messageStoreIncarnation`); a record
 * written against another one is no record - "this group was audited" was a fact about rows that are
 * not this store's (2026-11-25, `docs/wiki/frontend/local-store-rebuild.md`). `undefined` reads the
 * record whatever store wrote it.
 */
function readAuditRecord(
  userId: string,
  deviceId: string,
  store?: string | null
): AuditRecord | null {
  const raw = guardedStorageRead<string | null>(
    'historyReconcile',
    'reading the audit record',
    'taken as owed; the audit runs again',
    () => localStorage.getItem(auditKey(userId, deviceId)),
    null
  );
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AuditRecord>;
    // A record from an EARLIER generation is not a weaker record, it is a record of a different
    // question - discarding it is what makes a bump mean "ask everyone again".
    if (parsed?.generation !== HISTORY_AUDIT_GENERATION) return null;
    const written = typeof parsed.store === 'string' ? parsed.store : null;
    if (store !== undefined && written !== store) return null;
    return {
      generation: parsed.generation,
      groupIds: Array.isArray(parsed.groupIds) ? parsed.groupIds : [],
      store: written,
    };
  } catch (e) {
    // A malformed record owes the audit, for the same reason unreadable storage sweeps: it is the
    // answer that cannot leave a conversation unrepaired.
    Log.w('historyReconcile', 'the audit record is malformed - the audit is owed', errorName(e));
    return null;
  }
}

/**
 * The groups that still owe this generation's audit.
 *
 * PER GROUP, AND THAT IS THE WHOLE DESIGN. Recording the audit against the DEVICE would discharge
 * it on a pass during which some group was never actually compared - every member offline, so the
 * ask was deferred rather than sent - and that group would then never be audited again. Recording
 * only the groups an ask really left for means the ones that could not be asked come back on the
 * next connection, alone, instead of dragging the whole store with them.
 *
 * A group joined AFTER the audit ran is indistinguishable from one that was deferred, and costs
 * exactly one probe, once, ever. That is the price of not keeping a second durable record of when
 * each group was joined, and it is the cheaper of the two.
 *
 * **A GROUP THAT CAN NEVER BE AUDITED NEVER OWES IT** - `cannotBeAudited`, which the caller answers
 * with `isDistributionGroup`. {@link reconcileGroup} returns `false` for a distribution group, by
 * design and for ever, so the discharge above (which writes only groups a probe LEFT for) could
 * never record one: observed 2026-09-05, `auditing 7 group(s) that never have been` then `0/7
 * group(s) asked in 0 ms` on every connection of a clean device - seven groups leaving through the
 * one SILENT `false` in that function, which is the distribution guard. Owing an audit that cannot
 * happen is a line on every connection for the life of the device, and a line its reader learns
 * to skip.
 */
export function groupsOwingAudit(
  userId: string,
  deviceId: string,
  localGroupIds: Iterable<string>,
  cannotBeAudited: (groupId: string) => boolean = () => false,
  /** The asking store's incarnation - see {@link readAuditRecord}. */
  store?: string | null
): string[] {
  const done = new Set(readAuditRecord(userId, deviceId, store)?.groupIds ?? []);
  return [...localGroupIds].filter((id) => !done.has(id) && !cannotBeAudited(id));
}

/**
 * Records that these groups were really asked, and so no longer owe the audit.
 *
 * **Called only with the groups a probe actually LEFT for** - never with the pass's input list. The
 * two differ by exactly the deferred ones, and writing the input would be discharging a deferral on
 * a step that precedes the act, the mistake this module has already paid for once.
 *
 * The one other writer is a creation on this device that SUCCEEDED (`groupCreation.ts`), for a
 * group with no past anybody could hold: there is nothing to ask, so nothing is deferred by
 * recording it. A failed or interrupted creation records nothing, and its group stays owed.
 */
export function noteGroupsAudited(
  userId: string,
  deviceId: string,
  groupIds: Iterable<string>,
  /**
   * The incarnation of the store the asks were made for - see {@link readAuditRecord}. A record of
   * another store is replaced, not added to. `undefined` (a creation, which knows no store) adds to
   * the record held and keeps the store it names.
   */
  store?: string | null
): void {
  const asked = [...groupIds];
  if (asked.length === 0) return;
  try {
    const held = readAuditRecord(userId, deviceId, store);
    const done = new Set(held?.groupIds ?? []);
    for (const id of asked) done.add(id);
    const record: AuditRecord = {
      generation: HISTORY_AUDIT_GENERATION,
      groupIds: [...done],
      store: store !== undefined ? store : (held?.store ?? null),
    };
    guardedStorage(
      'historyReconcile',
      'saving the audit record',
      'every connection re-audits - wasteful, never wrong',
      () => localStorage.setItem(auditKey(userId, deviceId), JSON.stringify(record))
    );
  } catch (error) {
    Log.w('historyReconcile', 'audit record not built - every connection re-audits', error);
  }
}

/** Test seam: forgets this device's audit record so a case starts from a known state. */
export function resetAuditRecord(userId: string, deviceId: string): void {
  guardedStorage('historyReconcile', 'forgetting the audit record', 'a test keeps it', () =>
    localStorage.removeItem(auditKey(userId, deviceId))
  );
}

/** Drops the window `own` reserved, and only that one: a replacement made since is another ask's. */
function releaseWindow(groupId: string, own: { until: number; incomplete: boolean }): void {
  if (asked.get(groupId) === own) asked.delete(groupId);
  else
    Log.d('historyReconcile', `window of ${groupId.slice(0, 8)} was replaced - not releasing it`);
}

/**
 * Whether a probe for `groupId` went out recently enough that another would be a duplicate.
 *
 * **KEYED BY WHAT THIS DEVICE LACKS, NOT BY THE GROUP ALONE.** An ask raised by a frame this device
 * cannot read (`incomplete`) is about a gap THIS device owns, and only a window that was reserved
 * for such a gap is "the exchange that repairs it". A window reserved by a plain ask (the connection
 * audit, a peer coming back, an exchange about someone else's gap) is a different exchange: reading
 * it as the answer to "have I already asked" swallowed every later lost frame while the holder was
 * never asked (read FAIL 2026-11-17, 4 runs). A plain ask is still absorbed by either window.
 *
 * Termination is unchanged: the window still ends by its own expiry or by a release, and an
 * incomplete ask replaces the plain window it overrides, so at most one extra ask goes out per
 * plain window.
 */
function recentlyAsked(groupId: string, now: number, incomplete = false): boolean {
  const held = asked.get(groupId);
  if (held === undefined) return false;
  if (held.until <= now) {
    asked.delete(groupId);
    return false;
  }
  if (incomplete && !held.incomplete) {
    Log.d(
      'historyReconcile',
      `window for ${groupId.slice(0, 8)} was reserved by a plain ask - an ask for an unreadable frame is not covered by it`
    );
    return false;
  }
  return true;
}

/**
 * Runs `answer` once this device's inbound mailbox is drained, WITHOUT blocking the drain.
 *
 * The mirror of the barrier inside {@link reconcileGroup}, for the other half of the rule: a device
 * must neither ASK nor ANSWER while it is still applying its own queue. A responder that describes
 * its store mid-drain describes an incomplete one - it can answer "same state" while frames that
 * would change that answer are still queued, or send a bundle short of the very messages it is
 * about to apply. Both end the exchange with the two devices still apart, and the asker has spent
 * its coalescing window.
 *
 * WHY DEFERRED RATHER THAN AWAITED. Every responder leg runs INSIDE the message pipeline, which is
 * the drain itself - so awaiting the queue to be idle from there is a deadlock: the drain waits for
 * the handler, the handler waits for the drain. Scheduling past it is the same intent that does
 * terminate, and it is the shape the trigger side already uses (`void reconcileGroup(...)`).
 *
 * The frame is acknowledged by the caller as soon as the answer is SCHEDULED, which is a real
 * weakening and a deliberate one: nothing in this exchange is durable by design, the asker re-asks
 * on its next edge, and the alternative is holding the drain open on a peer's request.
 */
export function answerAfterMailboxDrained(
  mlsService: Pick<IMlsService, 'waitForGroupQueueIdle'>,
  /**
   * The conversation being answered ABOUT, and every leg that reaches here knows it.
   *
   * It used to wait for the WHOLE mailbox. That is the right question for something whose answer
   * depends on the whole store and the wrong one for every caller here, all of which describe or
   * serve ONE group: measured 2026-09-05, a device rejoining twenty-nine conversations took 189 s
   * to reach whole-mailbox idle and answered a digest about one of them that long after it was
   * asked. Frames for the other twenty-eight cannot change that group's manifest.
   */
  groupId: string,
  // `Promise<unknown>` rather than `Promise<void>`: every caller hands over a chain already ending
  // in its own `.catch(log)`, whose value is whatever that leg happened to resolve to. Nothing here
  // reads it, and demanding `void` only forces a wrapper at each call site that discards it.
  answer: () => Promise<unknown>
): Promise<void> {
  // RETURNED, never awaited by the drain that scheduled it: the caller that must know when the leg
  // ENDED - run, or not run because the service ended - reads it here (`deferSeedAnswer`); every
  // other caller drops it. It never rejects: each `answer` ends in its own catch, and the wait's
  // failure is caught below.
  return (async () => {
    // The leg runs OUTSIDE the drain that scheduled it and owns no catch-up session, so this waits
    // rather than deadlocking however long the group takes.
    try {
      await mlsService.waitForGroupQueueIdle('history answer', groupId);
    } catch (e) {
      // THE SERVICE ENDED before the group went idle: nobody is left to send the answer, so it is
      // not run. Said by class - the only other trace would be an answer that never left.
      if (e instanceof GroupDrainAbandonedError) {
        console.info(
          `[HISTORY_REQ] an answer about ${groupId.slice(0, 8)} is not sent - ${e.name}: ${e.message}`
        );
        return;
      }
      console.warn(
        `[HISTORY_REQ] the wait for ${groupId.slice(0, 8)} to go idle failed (${e instanceof Error ? e.name : typeof e}) - answering anyway: ${String(e)}`
      );
    }
    await answer();
  })();
}

/**
 * Asks the elected peer whether it holds the same history as this device for `groupId`.
 *
 * EXACTLY ONE ask goes out per coalescing window, and the answer is silence when the two agree - the
 * common case, and the reason this can run for every group on every connection. When they differ the
 * responder asks for a digest and the existing diff exchange takes over from there.
 *
 * @returns what the group came to ({@link ReconcileOutcome}); `reconcileGroup` is `=== 'asked'`.
 */
export async function reconcileGroupOutcome(
  mlsService: Pick<
    IMlsService,
    'sendHistoryRequest' | 'waitForMessageQueueIdle' | 'isDistributionGroup' | 'isGroupActive'
  >,
  groupId: string,
  log: (msg: string) => void,
  now: number = Date.now(),
  /**
   * Members not to elect. Empty for every ordinary trigger - only a chase walks the membership.
   *
   * WHY they are excluded is {@link excludeReason}, and the two reasons are not interchangeable:
   * see the `noPeerOnline` branch, where reading one as the other manufactures a termination proof
   * out of a member that has said nothing at all.
   */
  exclude: readonly string[] = [],
  /**
   * What the exclusions MEAN, carried from the caller because only the caller knows.
   *
   * `stated-coverage` is the coverage chase: each excluded member ANSWERED and said how far back it
   * reaches. `stayed-silent` is {@link escalateReconciliation}: the excluded member was elected and
   * never replied, which is the opposite kind of fact and must not be read as coverage.
   */
  excludeReason: 'stated-coverage' | 'stayed-silent' = 'stated-coverage',
  /**
   * True when {@link reconcileAllGroups} calls: the "no member online" outcome of every group is then
   * COUNTED in the pass line instead of said once per group (measured on a device, 2026-11-27: 714
   * identical lines in one session, one per group per pass). The group is still remembered as
   * deferred; only the line moves. A single-group trigger keeps its own line.
   */
  inPass = false
): Promise<ReconcileOutcome> {
  const short = groupId.slice(0, 8);

  // A DISTRIBUTION GROUP HAS NO HISTORY TO RECONCILE, and this is the one door every trigger comes
  // through, so it is the only place the exclusion has to be written.
  //
  // Found on production 2026-08-20. The connection audit takes its targets from `getLocalGroups()`,
  // which names every group this device holds - the community's seed carrier and, since the salon
  // scopes shipped, one per private salon. Each of them got a `history_state` probe broadcast to
  // every member as an MLS application frame, for a group that carries seeds and has never held a
  // message: the peers answered nothing and logged `distribution frame of kind 'system' ... is not
  // handled by this client` - a warning meant to announce VERSION SKEW, on two clients running the
  // same bundle.
  //
  // WHAT IS ACTUALLY WRONG WITH IT IS NOT THE COST. Both sides compute "empty", agree, and fall
  // silent, so the exchange is a no-op; and a broadcast advances every member's sender ratchet by
  // one, uniformly, which is not the generation GAP the recipients rule warns about. What it costs
  // is traffic - a stored, fanned-out frame per group per connection, queued for whoever is
  // offline, and now N+1 of them for someone who can open N private salons.
  //
  // THE REASON IT IS CLOSED IS THE INVARIANT. A distribution group must never reach the
  // conversation pipeline, and this IS that pipeline's repair arm: `recovery.ts` calls it straight
  // after a re-add. Today it compares and says nothing; the next branch it grows - a purge, a drop,
  // a "this group is damaged" - would act on a group it fundamentally misunderstands. Two defects
  // have already shipped from breaking this same invariant (the sweep that deleted the group, and
  // `getUserGroups` leaking it into the conversation list); this is the third place found.
  //
  // Silent, because there is nothing here for a reader to act on: not asking is the correct and
  // permanent behaviour for this kind of group, not a degradation of anything.
  if (mlsService.isDistributionGroup(groupId)) return 'skipped';

  // AND A GROUP THIS DEVICE HOLDS NO LEAF IN CANNOT BE PROBED, WHICH THE LOCAL STORE KNOWS AND THE
  // SWEEP USED TO LEARN BY BEING REFUSED. Measured on DEL-1, 2026-09-05: seconds after a peer
  // re-added W2 to a group it had been evicted from, and before the Welcome had been processed,
  // the connection audit picked that group up - `getLocalGroups()` names it, because an eviction
  // leaves the state in the WASM store as an INACTIVE group - broadcast a `history_state` probe,
  // and got `403 sender_not_active` back. Nothing was lost: `sendHistoryStateKey` returns `false`
  // and the sweep simply happens later. What was wrong is the ASKING, and it is the rule this
  // repository states as *never learn by failing what a fact could have told you*: whether this
  // device holds a leaf is answerable here, with no network at all, and `isGroupActive` is the
  // same fact `setupMessageHandler` already treats as authoritative for the opposite decision.
  //
  // The server is right to refuse - a device with no leaf mints frames no member can open, which
  // is what turned six production messages into thirty unopenable rows on 2026-09-02 - so this
  // removes a frame, a refusal, and a line that reads like a delivery defect to whoever meets it.
  //
  // A THROW IS NOT A `false`, AND IT PROCEEDS. `isGroupActive` throws for two causes it does not
  // separate - the client is not loaded, or the group is not held at all - and neither may be read
  // as "we were removed". Both mean the LOCAL STORE CANNOT ANSWER, and asking the network what the
  // local store cannot answer is exactly the right thing to do, so the pass continues as before.
  // It is logged because a reconciliation pass running against a client that cannot read its own
  // membership is the visible end of something upstream, not a routine state.
  let holdsLeaf = true;
  try {
    holdsLeaf = await mlsService.isGroupActive(groupId);
  } catch (e) {
    log(
      `[HISTORY_RECONCILE] could not read this device's membership of ${short}…: ${String(e).slice(0, 120)} - asking anyway`
    );
  }
  if (!holdsLeaf) {
    // SAID, NOT SILENT, unlike the distribution case above: that one is permanent and there is
    // nothing for a reader to act on, where this one is a device waiting for a Welcome and the
    // line is what explains the absence of a probe until it arrives. The recovery is the ladder's,
    // and this group comes back on a later trigger once the Welcome installs a leaf.
    log(
      `[HISTORY_RECONCILE] ${short}… is held but this device has no leaf in it - nothing to ask until a Welcome arrives`
    );
    return 'skipped';
  }

  // A FRESH ASK STARTS A FRESH WALK. `exclude` is empty for every ordinary trigger, so this is the
  // seam where "the previous chase is over" is known without a clock: whatever it excluded belonged
  // to an ask that is no longer in flight, and carrying it forward would skip members that may have
  // woken up since.
  if (exclude.length === 0) chased.delete(groupId);

  // AND AN OPEN PROOF RIDES ON EVERY ASK, whatever raised it. The members it names answered that
  // they hold nothing this store lacks, and that stays true until a repair changes this store - so
  // the plain connection pass and the deferred retry exclude them as surely as the walk that heard
  // them. Without this, an ask past the coalescing window re-drew from the whole membership: the
  // coin flip of 2026-09-08, three asks ~33 s apart and each a fresh random draw.
  const cannotRepair = unrepaired.get(groupId);
  const incomplete = cannotRepair !== undefined;
  const excluding = [...exclude];
  for (const member of cannotRepair ?? []) {
    if (!excludes(excluding, member)) excluding.push(member);
  }

  if (recentlyAsked(groupId, now, incomplete)) {
    // SAID, because the caller has usually already announced a repair. `history.ts` prints
    // "holds N frame(s) it can never read - reconciling" and then calls this, and a silent return
    // here made that line a claim about something that did not happen - which is how the P1 of
    // 2026-09-05 read as a product that never retries rather than as a trigger that was swallowed.
    // One line per swallowed CALL, not per frame: the burst this window exists to collapse is
    // already collapsed by the callers, which aggregate a replay into one trigger.
    log(
      `[HISTORY_RECONCILE] ${short}… was asked ${PROBE_COALESCE_MS / 1000}s ago at most - not asking again, that exchange is still the one that repairs this`
    );
    return 'skipped';
  }

  if (!sendProbe) {
    // DEFERRED, NOT DROPPED. The caller that raised this trigger has usually just acked the frame
    // that raised it, so this ask is the only remaining trace of the gap - see `no-probe-sender`.
    deferred.set(groupId, 'no-probe-sender');
    log(`[HISTORY_RECONCILE] no probe sender yet - ${short}… deferred until one is installed`);
    return 'skipped';
  }

  // THE WINDOW IS RESERVED BEFORE THE FIRST AWAIT, and released again on every path that does not
  // end in a probe. It used to be written after the election instead, which was safe only because
  // the passes were strictly sequential - two of them can now overlap (a connection edge and a peer
  // coming back), and both would then read `recentlyAsked` as false for the same group and probe it
  // twice. Reserving here is what makes the coalescing window mean what it claims under concurrency;
  // the releases below keep "the next edge re-asks" exactly as true as it was.
  // The window THIS ask owns: a later ask may replace it (a proof-carrying one replaces a plain one),
  // and a release on a failure path may then only drop its own, never the one that replaced it.
  const mine = { until: now + PROBE_COALESCE_MS, incomplete };
  asked.set(groupId, mine);

  // DRAIN THE MAILBOX BEFORE COMPARING ANYTHING - the ordering guarantee, and it lives HERE because
  // this is the one door every trigger comes through. It used to sit at the connection edge alone
  // (`initializeConnection`, step 5), which left the other three - an unreadable frame, a peer
  // coming back, a replay that gave up - computing a state key over a store still being filled by
  // the drain they fired from. Measured on prod 2026-08-13: `HISTORY_STATE Sent` and `asked` landed
  // BETWEEN a `Drain start` and its `Drain complete` on both a browser and the phone, while the
  // connection path, which does wait, had nothing to ask for at all.
  //
  // What that cost is a round trip, not correctness: the state key is one hash, and the list of
  // what is actually missing is computed later, from the range digest, against the store as it
  // stands by then. But reconciliation is meant to be EXCEPTIONAL, and an ask raised against a
  // difference this device was about to close by itself is the routine case it must not become.
  //
  // AFTER the coalescing reservation above, deliberately: a burst of forty failing frames must
  // produce one waiter, not forty. And it is a BARRIER, never a delay - `waitUntilIdle` resolves on
  // the drain loop ending, so it states a fact about the queue rather than guessing at a duration.
  //
  // `null`, NOT `groupId`, AND THE DIFFERENCE IS THE WHOLE POINT OF THAT PARAMETER. It does not
  // mean "the group I am working on", it means "the group whose catch-up session I am INSIDE" -
  // the barrier refuses that one because the drain would need the mutex that session holds for its
  // whole life. Passing the group being reconciled claimed a nesting that never exists here, so
  // every CONCURRENT session on the same group was reported as an unresolvable deadlock and the
  // barrier was skipped: the ordering guarantee this call exists to take was dropped, and the ask
  // then went out against a mailbox that had never been emptied. Measured by GRP-7 on 2026-08-23 -
  // one `can never resolve` against a session 60 ms old, with `[HISTORY_STATE] holds something
  // different` beside it in the same report, which is what an ask over an unsettled store looks
  // like.
  //
  // THE INVARIANT THAT MAKES `null` TRUE, and it is checkable rather than hoped for:
  // `createDecryptSession` is the only thing that opens a catch-up session, `history.ts` is its
  // only caller, and it reaches this function from a `finally` that has already awaited
  // `session.finish()`. No path into `reconcileGroup` is inside a session. A future one would hang
  // here rather than be told, which is why this paragraph names the three facts a new caller has to
  // break for that to happen.
  await mlsService
    .waitForMessageQueueIdle('history ask', null)
    .catch(swallowed('HISTORY', 'waiting for the delivery queue before a history ask'));

  // ASK THE SERVER FIRST. It elects the responder and answers `no_peer_online` immediately when
  // there is none, so electing first is what keeps the probe conditional: a state key sent before
  // the election is an MLS frame every member decrypts, for an exchange that was never started.
  let outcome;
  try {
    outcome = await mlsService.sendHistoryRequest(groupId, { exclude: excluding });
  } catch (e) {
    // A THROW MEANS IT NEVER LEFT THE DEVICE - offline, DNS, TLS, a 502 from the proxy, an abort.
    // None of them is an answer about anybody else, so nothing is recorded about the peers.
    releaseWindow(groupId, mine);
    log(
      `[HISTORY_RECONCILE] could not reach the service for ${short}…: ${String(e).slice(0, 120)}`
    );
    return 'unreachable';
  }

  if (outcome?.refused) {
    // THE SERVER REFUSED THE ASK ON MEMBERSHIP - an answer, and no election. Read as "elected" (as a
    // non-2xx was until 2026-11-01) it sent a state-key probe that nobody had been asked to wait
    // for; read as "nobody online" it would wait for a peer edge that cannot change a refusal. So
    // nothing is sent and nothing is deferred: what decides this conversation's membership is the
    // groups list and the recovery ladder, not this exchange.
    releaseWindow(groupId, mine);
    log(
      `[HISTORY_RECONCILE] the service refused the history ask for ${short}… (${outcome.refused}) - no member elected, no probe sent`
    );
    return 'skipped';
  }

  if (outcome?.noPeerOnline) {
    releaseWindow(groupId, mine);
    if (outcome.excludedOnline > 0) {
      // A SILENT MEMBER IS NOT A MEMBER THAT STATED ITS COVERAGE, and reading one as the other was a
      // termination proof built out of nothing. `exclude` used to have a single source - the
      // coverage chase, where every excluded member had ANSWERED - so "excluded and online" really
      // did mean "has told us how far back it reaches". The escalation added a second source whose
      // exclusions mean the exact opposite, and this branch could not tell them apart.
      //
      // MEASURED ON HEAL-REVOKE-4, 2026-09-06, on the run that first exercised both together: the
      // only online member was the one the escalation had just skipped, so the server answered
      // `no_peer_online` with `excludedOnline: 1`, and the device logged `every reachable member (1)
      // has stated its coverage - nothing more to ask` about a peer that had said nothing and was at
      // that moment WAITING for this device to describe itself.
      if (excludeReason === 'stayed-silent') {
        // PUT IT BACK. There is exactly one candidate and we have just refused to elect it, so the
        // chase has nowhere to go - and the honest state is the one before the escalation, not a
        // claim that the group is covered. Clearing the walk lets the next trigger elect it again;
        // suppressing it would leave the group with no possible responder for the rest of the
        // session, which is strictly worse than the silence the escalation was answering.
        chased.delete(groupId);
        log(
          `[HISTORY_RECONCILE] the only member online for ${short}… is the one that answered nothing - putting it back rather than claiming a coverage nobody stated`
        );
        return 'skipped';
      }
      if (cannotRepair && cannotRepair.size > 0) {
        // THE END OF THE WALK ON AN ANSWER, not on a silence: every member the server could reach
        // has told us it holds nothing we lack (or was skipped by a coverage chase). Kept, not
        // cleared, because it stays true until a repair changes this store (see `unrepaired`).
        // NOT DEFERRED to a presence edge: the holder of a frame this device cannot read is the
        // device that sent it, which was online to send it - a returning member outside the set is
        // elected by the next evidence edge (a lost frame, a replay), and a presence edge would only
        // replay this same election every time a member flaps.
        log(
          `[HISTORY_RECONCILE] every reachable member (${outcome.excludedOnline}) holds nothing ${short}… lacks - ${cannotRepair.size} said so; the frames this device cannot read wait for a member that holds them`
        );
        return 'skipped';
      }
      // THE TERMINATION PROOF, and the reason this walk cannot run away. Every member that was
      // reachable has already stated its coverage, so there is nobody left who could close the gap -
      // and that is a fact the server delivered, not a duration we waited out. It is NOT a deferral:
      // no edge would discharge it, because nothing about those members is going to change. The next
      // connection compares again from scratch, which is where a member with a longer memory gets
      // its chance.
      log(
        `[HISTORY_RECONCILE] every reachable member (${outcome.excludedOnline}) has stated its coverage for ${short}… - nothing more to ask`
      );
      return 'skipped';
    }
    // The server elects the responder, so it already knows there was none. Remembered only so the
    // peer-online edge can pick it up - it is not evidence that anything is missing.
    deferred.set(groupId, 'no-peer-online');
    waitForAMember(groupId, mlsService, log);
    if (!inPass)
      log(`[HISTORY_RECONCILE] no member online for ${short}… - will ask when one returns`);
    return 'no-peer';
  }

  if (excluding.length > 0 && outcome?.target && excludes(excluding, outcome.target)) {
    // THE SERVER ELECTED SOMEBODY WE ASKED IT TO SKIP, which can only mean it does not honour the
    // exclusion - an older build, mid-rollout. Left alone this is the one shape that would not
    // terminate: the walk advances by adding one member per step, and a step that re-draws a member
    // already in the set adds nothing. So it stops here, loudly, rather than looping politely.
    releaseWindow(groupId, mine);
    log(
      `[HISTORY_COVERAGE] election for ${short}… returned ${outcome.target}, which we asked it to skip - the coverage walk stops here`
    );
    return 'skipped';
  }

  const sent = await sendProbe(groupId, { incomplete }).catch((e) => {
    log(`[HISTORY_RECONCILE] probe failed for ${short}…: ${String(e).slice(0, 120)}`);
    return false;
  });
  if (!sent) {
    // The election went out but the probe did not, so the responder is waiting for something that
    // will never arrive. Let the next edge ask again rather than leaving the group coalesced out.
    releaseWindow(groupId, mine);
    return 'skipped';
  }
  // CLEARED ONLY ONCE AN ASK ACTUALLY LEFT THE DEVICE. Clearing it on the election - which is where
  // it used to sit - discharged the deferral on the strength of a round trip that asks nobody
  // anything, so a group whose probe then failed to encrypt was recorded as attended to.
  deferred.delete(groupId);
  cancelPeerWait(groupId);
  // WHO IT REACHED, recorded only now - on the one path where a probe really left this device. An
  // election that ended in `no_peer_online`, a refused exclusion or a probe that failed to encrypt
  // has nobody waiting on it, and naming a member there would make the next escalation skip a device
  // that was never asked anything.
  if (outcome?.target) electedFor.set(groupId, outcome.target);
  log(`[HISTORY_RECONCILE] asked ${short}… whether we hold the same history`);
  return 'asked';
}

/**
 * What one reconciliation of one group came to, decided where it is thrown (review of #4217: the
 * pass counted "nobody online" from a deferral record that an earlier call could have left behind):
 * - `asked`: a probe left the device;
 * - `no-peer`: the election found nobody online (deferred for the peer-online edge);
 * - `unreachable`: the election never left the device (transport failure) - nothing was learnt;
 * - `skipped`: nothing to ask, by a decision (a distribution group, no leaf, coverage stated, a
 *   probe that failed to encrypt).
 */
export type ReconcileOutcome = 'asked' | 'no-peer' | 'unreachable' | 'skipped';

/** {@link reconcileGroupOutcome} read as the boolean every single-group trigger wants. */
export async function reconcileGroup(
  ...args: Parameters<typeof reconcileGroupOutcome>
): Promise<boolean> {
  return (await reconcileGroupOutcome(...args)) === 'asked';
}

/**
 * A trigger raised while an ask is STILL IN FLIGHT, by a device that can prove it is incomplete.
 *
 * **THE FIFTH TRIGGER, AND THE ONLY ONE THAT ARGUES WITH AN ASK RATHER THAN WITH A STORE.** The
 * coalescing window exists to collapse a burst of identical triggers into one ask, and its written
 * cost is *"one repair deferred to the next edge, and the next connection re-asks unconditionally
 * either way"*. Measured false on 2026-09-05: a session that stays up has no next connection, and
 * the trigger's evidence - a frame this device holds and cannot read - is acked and gone by then.
 *
 * **What the server does with an election is why this matters.** It picks a RANDOM online member,
 * because a backgrounded Android holds its socket open while the app cannot process the frame, and
 * randomising *"lets those retries rotate past a frozen peer to a genuinely reachable one"*. The
 * measurement of that same day, with the server's own log beside the clients':
 *
 *     22:41:50  FORWARDED target=<the phone>   requester=<the returning device>   - silence
 *     22:41:56  the returning device holds 4 frames it cannot read - swallowed, 6 s into 30
 *     22:43:15  FORWARDED target=<the phone>   requester=<a reference device>     - silence
 *     22:43:20  FORWARDED target=<W1>          requester=<a reference device>     - 3 of 3 sent
 *
 * The reference device is whole because it asked twice. The returning device asked once and stayed
 * three messages short for ever. Nothing was slow and nothing was broken on the wire: the rotation
 * the server is built around had no second draw to make.
 *
 * **WHY IT TERMINATES, and it is the coverage walk's proof rather than a new one.** Each escalation
 * adds exactly ONE member to the excluded set and asks again; the set only grows; the server
 * answers `no_peer_online` with a positive `excludedOnline` when every reachable member is in it,
 * which the existing branch reports as the end. So a burst of forty unreadable frames on a group
 * with two online members produces two elections and then a fact - not forty, and not a loop.
 *
 * **It is gated on EVIDENCE, never on suspicion.** Only a caller holding a frame it cannot read may
 * escalate: that device knows its store is incomplete for this group without asking anybody, so
 * silence from a responder has told it nothing. Every other trigger keeps the plain coalescing
 * behaviour, because for them silence genuinely means "we agree".
 */
export async function escalateReconciliation(
  mlsService: Pick<
    IMlsService,
    'sendHistoryRequest' | 'waitForMessageQueueIdle' | 'isDistributionGroup' | 'isGroupActive'
  >,
  groupId: string,
  log: (msg: string) => void,
  now: number = Date.now()
): Promise<boolean> {
  const short = groupId.slice(0, 8);
  // THE CALLER HOLDS A FRAME IT CANNOT READ - this function's precondition - so the proof is open
  // whichever road the ask below takes.
  openUnrepairedProof(groupId);

  // NOT AN ESCALATION AT ALL - no ask is in flight, so this is the ordinary first ask and takes the
  // ordinary road, chase state cleared with it.
  if (!recentlyAsked(groupId, now)) return reconcileGroup(mlsService, groupId, log, now);

  const elected = electedFor.get(groupId);
  if (!elected) {
    // An ask is in flight but no member has been elected for it yet - the round trip is still open.
    // Escalating past nobody would only duplicate it, which is exactly what the window is for.
    log(`[HISTORY_RECONCILE] ${short}… has an ask in flight with no responder named yet - waiting`);
    return false;
  }

  const walked = chased.get(groupId) ?? new Set<string>();
  if (walked.has(elected)) {
    // Already escalated past this one. The walk advances only when the ask it is arguing with
    // reached somebody new; otherwise it would re-draw a member it has already excluded, which is
    // the shape that does not terminate.
    log(
      `[HISTORY_RECONCILE] ${short}… already asked somebody other than ${elected} - nothing to add`
    );
    return false;
  }

  walked.add(elected);
  chased.set(groupId, walked);
  // THE ASK THIS ARGUES WITH IS THE ONE BEING REPLACED, so its window must not suppress the
  // replacement. Same move, and the same reason, as every other path that produced no repair.
  asked.delete(groupId);
  electedFor.delete(groupId);
  log(
    `[HISTORY_RECONCILE] ${short}… still holds frames it cannot read while ${elected} answers nothing - electing somebody else`
  );
  return reconcileGroup(mlsService, groupId, log, now, [...walked], 'stayed-silent');
}

/**
 * A member answered an ask that carried this device's proof of incompleteness with *"I hold nothing
 * in your window that you lack"* - so it is excluded, and somebody else is elected at once.
 *
 * **THE WALK ADVANCES ON AN ANSWER, the only safe form.** The 2026-09-08 attempt that advanced it on
 * an ABSENCE excluded the holder 200 ms after electing it. An answer is a fact the member stated
 * about its own store, compared against ours over our window: it cannot be early, and it cannot be
 * mistaken for a member that is still working.
 *
 * Ignored, and said, when no proof is open any more: the repair landed between the ask and this
 * answer, so the answer is about a store this device no longer has and must not exclude anybody.
 */
export async function noteCannotRepair(
  mlsService: Parameters<typeof reconcileGroup>[0],
  groupId: string,
  from: string,
  log: (msg: string) => void,
  now: number = Date.now()
): Promise<void> {
  const short = groupId.slice(0, 8);
  const cannotRepair = unrepaired.get(groupId);
  if (!cannotRepair) {
    log(
      `[HISTORY_RECONCILE] ${from} holds nothing ${short}… lacks, but no proof of incompleteness is open here any more - a repair landed first, nobody excluded`
    );
    return;
  }
  const member = from.toLowerCase();
  if (cannotRepair.has(member)) {
    // A SECOND answer from a member already excluded: the server re-elected it, which only a server
    // ignoring the exclusion does, and `reconcileGroup` already stops the walk on that, loudly.
    log(
      `[HISTORY_RECONCILE] ${from} already said it holds nothing ${short}… lacks - nothing to add`
    );
    return;
  }
  cannotRepair.add(member);
  // THE ASK THIS ANSWERS IS OVER, so neither its coalescing window nor its elected member may hold up
  // the next step - the same release every other "this ask produced no repair" path makes.
  asked.delete(groupId);
  electedFor.delete(groupId);
  log(
    `[HISTORY_RECONCILE] ${from} holds nothing ${short}… lacks while this device holds frames it cannot read - ${cannotRepair.size} member(s) excluded, electing another`
  );
  await reconcileGroup(mlsService, groupId, log, now);
}

/**
 * A history bundle ADDED messages to this group's store: the repair landed, and the proof of
 * incompleteness is discharged with every member it excluded (see {@link unrepaired}).
 *
 * Silent when no proof was open - a bundle reaching a device that asked for nothing is the ordinary
 * case (a join push, an overheard pull) and the bundle line already says it.
 */
export function noteRepairLanded(groupId: string, from: string, log: (msg: string) => void): void {
  const cannotRepair = unrepaired.get(groupId);
  if (!cannotRepair) return;
  unrepaired.delete(groupId);
  log(
    `[HISTORY_RECONCILE] a repair landed for ${groupId.slice(0, 8)}… from ${from} - proof of incompleteness discharged (${cannotRepair.size} member(s) had said they held nothing we lacked)`
  );
}

/** Whether `member` is in `exclude`, comparing the two spellings one identity has. */
function excludes(exclude: readonly string[], member: string): boolean {
  const wanted = member.toLowerCase();
  return exclude.some((k) => k.toLowerCase() === wanted);
}

/**
 * A peer answered, and told us its own history does not reach as far back as we asked - so we ask
 * SOMEBODY ELSE, and we stop when there is nobody else to ask.
 *
 * **THE FOURTH TRIGGER.** The other three are things this device notices about itself; this one is
 * the only edge raised by an ANSWER. It exists because a clipped answer is the normal case rather
 * than a fault: a phone keeping five years and a browser keeping ninety days will produce one every
 * single time they reconcile, and until now the phone had no way to tell that apart from "the
 * conversation simply has no more history".
 *
 * **WHY IT TERMINATES**, which is the whole difficulty and the reason it was specified before it was
 * built. A naive re-ask is unbounded: the same peer is elected, gives the same clipped answer, and
 * the only thing that could ever stop it is a counter or a clock. Two facts replace both:
 *
 *  - the answer STATES where the answerer's completeness begins, so "shorter than I asked for" is a
 *    comparison of two numbers rather than a guess made from an absence;
 *  - the next election EXCLUDES every member that has stated one, so each step of the walk removes
 *    exactly one member from the reachable set. The set is finite and only ever shrinks, and the
 *    server says when it is empty - `no_peer_online` with a positive `excludedOnline`. That is the
 *    proof, and it is delivered rather than inferred.
 *
 * So the walk visits each member at most once and ends on a fact. Nothing here is scheduled, nothing
 * is retried, and being wrong about any of it costs elections, never a message.
 *
 * A member whose coverage turns out to be adequate simply says nothing - silence is what "I cover
 * what you asked" means - so the walk ends there too, with no state to unwind.
 */
export async function noteCoverageShortfall(
  mlsService: Pick<
    IMlsService,
    'sendHistoryRequest' | 'waitForMessageQueueIdle' | 'isDistributionGroup' | 'isGroupActive'
  >,
  groupId: string,
  from: string,
  coverage: {
    since: number;
    coveredFrom: number;
    /** The server's record of the group's creation, when this device knows it. */
    startedAt?: number;
  },
  log: (msg: string) => void,
  now: number = Date.now()
): Promise<void> {
  const short = groupId.slice(0, 8);
  const stated = coverageStated.get(groupId) ?? new Map<string, number>();
  stated.set(from.toLowerCase(), coverage.coveredFrom);
  coverageStated.set(groupId, stated);

  if (coverage.coveredFrom <= coverage.since) {
    // It covers what we want after all - our window may have moved since the ask (either side of
    // midnight is enough). Recorded, not chased.
    return;
  }

  if (!coverageFallsShort(coverage, now)) {
    // THE GROUP BEGAN AFTER WHERE THAT MEMBER'S MEMORY BEGINS, so the range it does not cover holds
    // nothing that could exist, and no other member can hold it either. Measured on BIG-1
    // (2026-10-26): a phone asking a minutes-old group for its 5 years walked all 8 browser members,
    // each "1735 d short", with the two state keys equal. Said once, because the peer did send a
    // frame (a build that predates this check), and the absence of a walk after it needs a reason.
    log(
      `[HISTORY_COVERAGE] ${from} covers ${short}… from ${new Date(coverage.coveredFrom).toISOString()}, before the group began - nothing older exists, not looking further`
    );
    return;
  }

  const gapDays = Math.round((coverage.coveredFrom - coverage.since) / 86_400_000);
  log(
    `[HISTORY_COVERAGE] ${from} covers ${short}… only from ${new Date(coverage.coveredFrom).toISOString()} - ${gapDays} d short of what we asked, looking for another member`
  );

  // THE ASK THIS ANSWERS IS OVER, so the window that collapses a burst of triggers into one ask has
  // done its job and must not now suppress the next step of the walk. Releasing it here is the same
  // move every other "this ask produced no probe" path already makes, for the same reason.
  asked.delete(groupId);

  // ONLY THE MEMBERS THAT FELL SHORT OF *THIS* ASK. A member states its coverage against the window
  // it was given, and ours can have moved since - either side of midnight is enough - so a claim
  // recorded as a shortfall an hour ago may cover us now. Excluding on "has spoken" rather than on
  // "cannot help" would skip exactly the member the walk is looking for.
  // The same predicate as the decision above, so a member is excluded exactly when IT could not
  // close the gap that is being walked for.
  const shortOfUs = [...stated]
    .filter(([, from]) =>
      coverageFallsShort(
        { since: coverage.since, coveredFrom: from, startedAt: coverage.startedAt },
        now
      )
    )
    .map(([member]) => member);
  await reconcileGroup(mlsService, groupId, log, now, shortOfUs);
}

/** What each member has stated about its coverage of a group. Exposed for tests and diagnostics. */
export function statedCoverage(groupId: string): Array<[string, number]> {
  return [...(coverageStated.get(groupId) ?? new Map())];
}

/**
 * Reconciles every group this device holds locally. The connection path: run it once the mailbox
 * has drained, never before - a comparison made mid-drain reports a difference the device is in the
 * middle of closing by itself.
 *
 * CONCURRENT, WITH A BOUND - and the reason it is no longer sequential is a measurement rather than
 * a preference. This pass used to await each group in turn, justified by the encryption mutex: every
 * probe is an MLS send, and firing them all at once puts them through the same lock anyway. True of
 * the SENDS, and false of what the pass actually spends its time on. Measured on a device
 * (2026-08-13, nine groups):
 *
 *     10:37:13.136  asked 66e1b07e…      ← consecutive asks ~480 ms apart
 *     10:37:13.563  asked 4f87267a…
 *        ...
 *     10:37:17.482  reconciliation pass complete - 9 group(s) asked      = 4.35 s
 *
 * Each `[HISTORY_STATE] Sent` is logged in the same second as the `asked` that follows it, so the
 * encryption and the send are not where the time goes: the ~480 ms sits in `sendHistoryRequest`, the
 * HTTP election round trip - which takes no mutex at all and had no reason to be serialised. Nine of
 * them end to end were 4 s of a reconnect during which the inbound drain, whatever its size,
 * interleaved with them and inherited their duration. That is where the "Synchronisation des
 * messages…" banner's fixed four seconds came from.
 *
 * The MLS sends still serialise, on the mutex, exactly as they did - that part of the old comment
 * was right and nothing here changes it.
 */
export async function reconcileAllGroups(
  mlsService: Pick<
    IMlsService,
    'sendHistoryRequest' | 'waitForMessageQueueIdle' | 'isDistributionGroup' | 'isGroupActive'
  >,
  groupIds: Iterable<string>,
  log: (msg: string) => void,
  /**
   * Why the pass must not go on, read BEFORE each group is asked, or `null` to go on. The pass
   * outlived the connection that started it: measured on a device (2026-11-27) a pass of 157 groups
   * kept asking for 12 s after the app was paused, and the elections then failed in transport and
   * were reported as the server being unreachable. A group not asked is simply owed (the audit
   * discharges only what was asked), so stopping loses nothing; the caller reads
   * {@link ReconcilePassResult.complete}.
   */
  stopReason: () => string | null = () => null
): Promise<ReconcilePassResult> {
  // A SNAPSHOT handed out in order, each group exactly once (`forEachBounded`).
  const queue = [...groupIds];
  const total = queue.length;
  // THE GROUPS AN ASK ACTUALLY LEFT FOR, not the ones the pass was handed. The audit discharges
  // against this list, so the difference between the two - the deferred groups - is exactly what
  // comes back on the next connection.
  const askedGroups: string[] = [];
  // ONE LINE PER SWEEP, NOT ONE PER GROUP. A group asked inside the coalescing window is the
  // EXPECTED outcome of a second sweep (measured 2026-10-14: 45 identical "asked 30s ago" lines in
  // 250 ms at a cold start), so it is counted and reported once in the pass line below. The
  // per-call line in `reconcileGroup` stays for the single-group triggers, where it explains a
  // repair that was announced and did not happen.
  let coalesced = 0;
  // THE GROUPS NOBODY WAS ONLINE FOR, counted from the durable deferral `reconcileGroup` records, so
  // the pass line names them once instead of one line each.
  let noPeer = 0;
  // The first reason the pass was told to stop, and how many groups it left unasked.
  let stoppedBecause: string | null = null;
  let leftUnasked = 0;
  // Elections that never left the device: the pass did not compare those groups, so it is not whole.
  const unreachableGroups: string[] = [];

  const started = Date.now();
  // At most `NETWORK_READ_CONCURRENCY` elections in flight: the pass is bounded by the slowest
  // election rather than by their sum, and the burst stays the size of a page load.
  const failures = await forEachBounded(
    queue,
    NETWORK_READ_CONCURRENCY,
    async (groupId) => {
      const why = stoppedBecause ?? stopReason();
      if (why) {
        stoppedBecause ??= why;
        leftUnasked++;
        return;
      }
      if (recentlyAsked(groupId, Date.now(), unrepaired.has(groupId))) {
        // The same fresh-walk reset `reconcileGroup` performs before it reaches the window check.
        chased.delete(groupId);
        coalesced++;
        return;
      }
      const outcome = await reconcileGroupOutcome(
        mlsService,
        groupId,
        log,
        Date.now(),
        [],
        'stated-coverage',
        true
      );
      if (outcome === 'asked') askedGroups.push(groupId);
      else if (outcome === 'no-peer') noPeer++;
      else if (outcome === 'unreachable') unreachableGroups.push(groupId);
    },
    (groupId) => groupId.slice(0, 8)
  );
  // A GROUP WHOSE ELECTION THREW WAS NOT ASKED, so it is absent from `askedGroups` and the audit
  // owes it again on the next connection - nothing is lost. Said once per pass, at warn: an election
  // that throws (rather than answering) is a path that should not be taken.
  if (failures.length > 0) {
    log(
      `[HISTORY_RECONCILE] ${failures.length} election(s) threw and are owed again: ${failures
        .map((f) => `${f.item.slice(0, 8)}… ${String(f.error)}`)
        .join('; ')}`
    );
  }
  const swallowed =
    coalesced > 0
      ? `, ${coalesced} already asked within ${PROBE_COALESCE_MS / 1000}s and not asked again`
      : '';
  const waiting = noPeer > 0 ? `, ${noPeer} with no member online (asked when one returns)` : '';
  const unreachable = unreachableGroups.length;
  const unreached =
    unreachable > 0 ? `, ${unreachable} whose election never left the device (owed again)` : '';
  // ONE PASS LINE, and it says which end the pass had: a pass that stopped is never also "complete".
  // The stop is EXPECTED and necessary (the app left the screen, the link is down); naming it keeps a
  // reader from looking for an outage.
  if (stoppedBecause) {
    log(
      `[HISTORY_RECONCILE] reconciliation pass stopped, ${stoppedBecause} - ${askedGroups.length}/${total} group(s) asked, ${leftUnasked} left unasked and owed again${swallowed}${waiting}${unreached} in ${Date.now() - started} ms`
    );
  } else {
    log(
      `[HISTORY_RECONCILE] reconciliation pass complete - ${askedGroups.length}/${total} group(s) asked${swallowed}${waiting}${unreached} in ${Date.now() - started} ms`
    );
  }
  return {
    asked: askedGroups,
    // A COALESCED GROUP IS NOT COVERED BY THIS PASS: its ask belongs to another trigger, and if that
    // one failed in transport nothing here would know. It is owed again, never counted as done.
    complete:
      stoppedBecause === null && unreachable === 0 && failures.length === 0 && coalesced === 0,
    stopped: stoppedBecause,
    unreachable: unreachableGroups,
    threw: failures.length,
    coalesced,
  };
}

/**
 * What a {@link reconcileAllGroups} pass settled: the groups a probe left for, and whether it
 * covered every group it was handed (`false`: it was told to stop, so the connection must not be
 * recorded as fully compared).
 */
export interface ReconcilePassResult {
  asked: string[];
  complete: boolean;
  /** Why the pass was told to stop, or `null` when it ran to its end. */
  stopped: string | null;
  /** The groups whose election never left the device. */
  unreachable: string[];
  /** The elections that threw. */
  threw: number;
  /** The groups left to another trigger's ask inside the coalescing window. */
  coalesced: number;
}

/**
 * Retries every group whose reconciliation could not be attempted, because one of the two things
 * blocking it just arrived: a peer came back online, or this session installed its probe sender.
 *
 * ONE PASS FOR BOTH REASONS RATHER THAN ONE EACH. The reason is recorded to explain the group, not
 * to route it: retrying a group whose blocker is still in place costs one election that answers
 * `noPeerOnline` again, or one line saying there is still no sender - and re-deferring is exactly
 * what should happen then. Splitting it would mean a group could be deferred under one reason and
 * discharged only by the other's edge, which is how the `no-probe-sender` gap stayed open.
 *
 * Deliberately NOT every group: these edges are frequent and say nothing about the groups that were
 * already compared. Only the ones that could not be asked at all have anything to gain.
 */
export async function retryDeferredReconciliations(
  mlsService: Pick<
    IMlsService,
    'sendHistoryRequest' | 'waitForMessageQueueIdle' | 'isDistributionGroup' | 'isGroupActive'
  >,
  localGroupIds: Iterable<string>,
  log: (msg: string) => void
): Promise<void> {
  if (deferred.size === 0) return;
  const local = localGroupIds instanceof Set ? localGroupIds : new Set(localGroupIds);
  // A SNAPSHOT, not the live map: `reconcileGroup` writes back into `deferred` whenever the blocker
  // is still there, and iterating the map itself would then re-visit what this pass just re-added.
  for (const groupId of Array.from(deferred.keys())) {
    if (!local.has(groupId)) {
      // The group is gone from this device - nothing to reconcile it against.
      deferred.delete(groupId);
      absorbedWhileNoSender.delete(groupId);
      cancelPeerWait(groupId);
      continue;
    }
    const absorbed = absorbedWhileNoSender.get(groupId);
    if (absorbed !== undefined) {
      absorbedWhileNoSender.delete(groupId);
      log(
        `[HISTORY_RECONCILE] ${groupId.slice(0, 8)}… ${absorbed} further unreadable frame(s) raised the same ask while no probe sender was installed - one ask now, not ${absorbed + 1}`
      );
    }
    await reconcileGroup(mlsService, groupId, log);
  }
}

/**
 * What a group waiting for a peer (`no-peer-online`) is waiting ON: a presence waiter over the users
 * of its own tree, and the identities of this account's OTHER devices on that tree - which presence
 * cannot report (the account is always "online" through this device), so a live frame from one of
 * them is what wakes the group instead ({@link noteOwnDeviceLive}).
 */
interface PeerWait {
  /** Detaches the presence waiter. */
  cancel: () => void;
  /** Canonical `userId:deviceId` of this account's other devices on the group's tree. */
  ownDevices: ReadonlySet<string>;
}

/**
 * Arms the wait of one group: reads who could answer it and watches for them. Installed by the
 * session, which alone holds the MLS client (`sessionAuth.ts`); `null` when the group cannot be
 * watched now (it stays deferred, and the next deferral arms it again).
 *
 * @param retry What the armer calls when a member comes back: asks the group again.
 */
export type PeerWaitArmer = (groupId: string, retry: () => void) => Promise<PeerWait | null>;

let armPeerWait: PeerWaitArmer | null = null;

/** One group's armed wait and the retry it fires. */
interface ArmedWait {
  wait: PeerWait;
  retry: () => void;
}

/**
 * A wait being armed, while the armer reads the tree. Its own token: a resolve that comes back after
 * a teardown, a forget or a re-arm finds a different slot (or none) and cancels what it armed.
 */
interface ArmingWait {
  arming: symbol;
}

/**
 * The waits by group. At most one per group: a second deferral finds it and arms nothing, so two
 * deferrals in a row arm one wait.
 */
const peerWaits = new Map<string, ArmedWait | ArmingWait>();

function isArmed(slot: ArmedWait | ArmingWait | undefined): slot is ArmedWait {
  return slot !== undefined && 'wait' in slot;
}

/** The client {@link reconcileGroupOutcome} asks through. */
type ReconcileService = Parameters<typeof reconcileGroupOutcome>[0];

/** Installs the armer for this session, or clears it (and every wait) on teardown. */
export function setPeerWaitArmer(fn: PeerWaitArmer | null): void {
  armPeerWait = fn;
  if (fn === null) cancelPeerWaits();
}

function cancelPeerWaits(): void {
  for (const armed of peerWaits.values()) if (isArmed(armed)) armed.wait.cancel();
  peerWaits.clear();
}

function cancelPeerWait(groupId: string): void {
  const armed = peerWaits.get(groupId);
  if (isArmed(armed)) armed.wait.cancel();
  peerWaits.delete(groupId);
}

/**
 * Waits for a member of `groupId` to come back, then asks it again - ONLY that group.
 *
 * WHY PER GROUP. The session's one presence edge names whoever this client watches - almost none of
 * them members of the group waiting, and only users already watched for another reason. Retrying
 * every waiting group on that edge re-ran an election the server could only answer `noPeerOnline`
 * again (57 edges, 114 `no member online`, owner web log `1.8.3`), while a member nobody watched woke
 * nothing. So the wait watches the group's own tree (`whenAnyComesOnline` through the armer, as
 * `graine/repair.ts` parks a seed ask), and this account's other devices are woken by their live
 * frames ({@link noteOwnDeviceLive}).
 */
function waitForAMember(
  groupId: string,
  mlsService: ReconcileService,
  log: (msg: string) => void
): void {
  const armer = armPeerWait;
  if (!armer || peerWaits.has(groupId)) return;
  const slot: ArmingWait = { arming: Symbol(groupId) };
  peerWaits.set(groupId, slot);
  const short = groupId.slice(0, 8);
  const retry = () => {
    cancelPeerWait(groupId);
    // Asked again only while it still waits for a peer: another edge may have asked it meanwhile.
    if (deferred.get(groupId) !== 'no-peer-online') return;
    log(`[HISTORY_RECONCILE] a member of ${short}… came back online - asking it again`);
    void reconcileGroup(mlsService, groupId, log);
  };
  armer(groupId, retry).then(
    (wait) => {
      if (peerWaits.get(groupId) !== slot) {
        wait?.cancel(); // forgotten, reset, torn down or armed again while this one read the tree
        return;
      }
      if (wait) peerWaits.set(groupId, { wait, retry });
      else peerWaits.delete(groupId);
    },
    (e: unknown) => {
      if (peerWaits.get(groupId) === slot) peerWaits.delete(groupId);
      log(
        `[HISTORY_RECONCILE] the wait for a member of ${short}… could not be armed: ${String(e)}`
      );
    }
  );
}

/**
 * A live frame proved `identity` (`userId:deviceId`) online now. Every group waiting for a peer with
 * that device of OUR OWN account on its tree is asked again: presence cannot say our other device is
 * back, because our account is always online through this one.
 */
export function noteOwnDeviceLive(identity: string): void {
  const device = canonicalIdentity(identity);
  if (device === null) return;
  // A snapshot: each retry removes its own entry.
  for (const armed of Array.from(peerWaits.values())) {
    if (isArmed(armed) && armed.wait.ownDevices.has(device)) armed.retry();
  }
}

/** Groups with an armed or arming wait. Exposed for tests and diagnostics. */
export function groupsWaitingForAMember(): string[] {
  return [...peerWaits.keys()];
}

/** Groups whose reconciliation could not be attempted, and why. Exposed for tests and diagnostics. */
export function deferredReconciliations(): Array<[string, DeferredReason]> {
  return [...deferred];
}

/**
 * Forgets everything held about a conversation, because the CONVERSATION is gone - deleted here,
 * deleted by a peer, or purged as an orphan.
 *
 * One seam rather than a line in each deletion path, for the reason the old registry learnt the hard
 * way: state describing a conversation may not outlive one, and three separate pieces of it once
 * did, one of them user-visible.
 */
export function forgetGroupReconciliation(groupId: string): void {
  // The seam exists because this state once outlived its conversation, so a run leaves evidence of
  // WHAT it held - the one thing a reader wants when it leaks again.
  appendLog(
    `[HISTORY_RECONCILE] forgetting ${groupId.slice(0, 8)}…: asked=${asked.has(groupId)} deferred=${deferred.get(groupId) ?? 'none'} owedPulls=${owedPullsIn(groupId)} coverageStated=${coverageStated.get(groupId)?.size ?? 0} peer(s) electedFor=${electedFor.has(groupId)} chased=${chased.get(groupId)?.size ?? 0} unrepaired=${unrepaired.get(groupId)?.size ?? 'none'}`
  );
  asked.delete(groupId);
  deferred.delete(groupId);
  absorbedWhileNoSender.delete(groupId);
  cancelPeerWait(groupId);
  coverageStated.delete(groupId);
  electedFor.delete(groupId);
  chased.delete(groupId);
  unrepaired.delete(groupId);
  forgetOwedPulls(groupId);
}

/** Drops everything (session teardown, logout, test cleanup). */
export function resetHistoryReconciliation(): void {
  asked.clear();
  raised.clear();
  deferred.clear();
  absorbedWhileNoSender.clear();
  cancelPeerWaits();
  coverageStated.clear();
  electedFor.clear();
  chased.clear();
  unrepaired.clear();
  resetOwedPulls();
}
