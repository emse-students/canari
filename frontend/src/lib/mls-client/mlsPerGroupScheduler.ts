import { isGroupAwaiting } from '$lib/mls-client/messagePipeline/unackedFrames';
import { yieldToMainThread } from '$lib/utils/scheduling/yieldToMainThread';
import { startVisibleStopwatch } from '$lib/utils/visibleClock';
import { checkpointPhasesSoFar } from './checkpointPhases';
import type { DeliveryChannel } from '$lib/mls-client/incomingDelivery';
import { takeLeadHold } from '$lib/mls-client/leadHolds';

/**
 * THE DRAIN'S ONE SUMMARY LINE, INFO, so it reaches the exported log (owner's Android `1.7.3`,
 * 2026-11-24: a resume's 148-frame catch-up could only be timed by subtracting `Drain start` from
 * `Drain complete` and counting `Processing` lines by hand). The frames the loop handed to the
 * handler and the time from the start to the window's close (`onDrainEnd` included, which is when
 * the open conversation receives the drain's rows) - once per drain, never per frame. The prefix
 * `[QUEUE] Drain complete` is what the cross-client rig counts.
 */
export function drainCompleteLine(frames: number, elapsedMs: number, spent?: DrainSpent): string {
  const line = `[QUEUE] Drain complete: ${frames} frame(s) in ${Math.round(elapsedMs)} ms`;
  // ONLY FOR A DRAIN THAT RAN PARTLY HIDDEN: a hidden tab's drains took 50-100 s (owner web log
  // 1.8.3) and nothing said which await was throttled. A drain watched on screen keeps its line.
  if (!spent || spent.hiddenMs <= 0) return line;
  const ms = (n: number) => `${Math.round(n)} ms`;
  return `${line} (hidden ${ms(spent.hiddenMs)}; waiting for the lock ${ms(spent.lockMs)}, handling frames ${ms(spent.handlerMs)}, yielding ${ms(spent.yieldMs)}, closing ${ms(spent.closeMs)}${checkpointClause(spent)})`;
}

/** The checkpoints written while the drain ran (mostly inside its close), split by await. */
function checkpointClause({ sealMs, storeMs }: DrainSpent): string {
  if (sealMs + storeMs <= 0) return '';
  return `; checkpoints meanwhile: export and seal ${Math.round(sealMs)} ms, IndexedDB transaction ${Math.round(storeMs)} ms`;
}

/** Where a drain's wall time went, per await kind, beside how much of it the page was hidden. */
export interface DrainSpent {
  hiddenMs: number;
  /** Waiting for the MLS mutex. */
  lockMs: number;
  /** In the frame handlers: decrypt (worker round trip) and what each frame writes. */
  handlerMs: number;
  /** In the yields between two frames. */
  yieldMs: number;
  /** In `onDrainEnd`: the store flush and the checkpoint. */
  closeMs: number;
  /** Checkpoint export and seal, and its IndexedDB transaction, while the drain ran. */
  sealMs: number;
  storeMs: number;
}

/** Sentinel bucket key for messages without a `groupId`. */
export const MLS_QUEUE_ORPHAN_KEY = '__no_group__';

/** Message waiting in a per-conversation MLS processing queue. */
export interface MlsQueuedMessage {
  senderId: string;
  /** The sender device the envelope names - self-asserted by the sending client, see `verifiedSender`. */
  senderDeviceId?: string;
  ciphertext: Uint8Array;
  groupId?: string;
  isWelcome: boolean;
  isCommit: boolean;
  ratchetTreeBytes?: Uint8Array;
  queuedMessageId?: string;
  queuedCreatedAt?: number;
  /**
   * The server routed this copy to this device ALONE (`queued_message.addressed`). MLS encrypts for
   * the whole group, so only this says it - read by the conversation gate of step A
   * (docs/wiki/protocols/history-answer-addressing.md, rule 5).
   */
  addressed?: boolean;
  /** Tauri: persisted control frame (e.g. `group_reset`). */
  type?: string;
  /**
   * The route of the copy that was ADMITTED - set by `enqueueMessage` alone, never by a caller,
   * because the same row can be offered by both routes and only the dedup decides which one counts.
   */
  channel?: DeliveryChannel;
  /**
   * A LIVE copy that arrived before a pull had listed the whole mailbox on this link - stamped by
   * `enqueueMessage` at ARRIVAL, the one moment that says it. The scheduler is an arrival-order
   * FIFO, so such a frame sits AHEAD of every row the reconnect's pull lists after it, and the
   * pull's own copy of it is dropped as a repeat: by the time the frame is handled the mailbox may
   * read as listed while the frames queued before it on the server are still behind it here.
   */
  aheadOfMailbox?: boolean;
}

/** `web`: Welcome at front of each group's message list. `tauri`: separate control/welcome tiers. */
export type MlsPerGroupQueueMode = 'web' | 'tauri';

interface GroupBuckets {
  control: MlsQueuedMessage[];
  welcome: MlsQueuedMessage[];
  messages: MlsQueuedMessage[];
}

/** A frame the drain took out of its bucket, and where it came from. */
interface PickedFrame {
  key: string;
  tier: keyof GroupBuckets;
  msg: MlsQueuedMessage;
}

export interface MlsPerGroupDrainHooks {
  /** `pendingCount` is what this drain can apply now - frames a commit holds back are not counted. */
  onDrainStart?: (pendingCount: number) => void;
  onDrainEnd?: (hadWork: boolean) => void | Promise<void>;
  /**
   * A LEADING group ({@link MlsPerGroupScheduler.leadGroup}) has nothing left to apply: its buckets
   * are empty, nothing of its is parked behind a Welcome and no frame of it is in flight - the
   * scheduler's own proof ({@link MlsPerGroupScheduler.isGroupIdle}), never a clock. Called right after
   * the frame that emptied it, while the drain goes on for the other groups, so the reader of that
   * conversation sees its rows without waiting for the whole mailbox. Not awaited by the drain; a
   * throw is logged and costs nothing.
   */
  onLeadGroupDrained?: (groupId: string) => void;
}

/**
 * How a commit's groups are named in a log line: the group, or the batch's count and first group.
 * `cut` shortens the ids (the holder label); the full id is kept everywhere else, as before.
 */
function describeGroups(groups: readonly string[], cut?: number): string {
  const id = (g: string | undefined) => (g === undefined ? 'none' : cut ? g.slice(0, cut) : g);
  if (groups.length === 1) return id(groups[0]);
  return `${groups.length} groups (${id(groups[0])}...)`;
}

/** One acquirer waiting for the MLS client mutex. */
interface MlsLockWaiter {
  /**
   * The bucket key of the ONE frame the drain wants to apply, or `null` for every other acquirer -
   * which is exclusive of everything, a commit and its loans included. Only a frame-scoped acquirer
   * may borrow a loan ({@link MlsPerGroupScheduler.lendMlsLockWhile}).
   */
  readonly frameKey: string | null;
  /**
   * The groups whose commits this acquirer runs, READ as the mutex is GRANTED - see
   * `committingGroups`. A function, because a batch of commits learns its members only at the grant
   * (`commitBatch.ts`). `null` for every acquirer that runs no commit.
   */
  readonly commitGroups: (() => readonly string[]) | null;
  /**
   * For ONE commit run alone ({@link MlsPerGroupScheduler.runCommitUnderMlsLock}): its group and
   * the stamp of its request on the scheduler's arrival order, which a batch read at its grant
   * compares with its own members' ({@link MlsPerGroupScheduler.loneCommitWaitsBefore}). Absent for
   * every other acquirer, a batch of commits included.
   */
  readonly loneCommit?: { readonly groupId: string; readonly arrival: number };
  /** What a plain acquirer names itself as while it holds the mutex - see `holderLabel`. */
  readonly holder?: string;
  readonly grant: (release: () => void) => void;
  /**
   * Ends a frame-scoped acquisition WITHOUT the mutex, because the commit now holding it holds that
   * frame back ({@link MlsPerGroupScheduler.isFrameHeldBack}): the drain puts the frame back rather
   * than wait for the whole commit. `null` for every other acquirer.
   */
  readonly bounce: (() => void) | null;
}

/** The mutex lent by a commit to the drain while that commit's request is on the network. */
interface MlsLockLoan {
  /** What lends it, for the log: the committing group, or the batch of them. */
  readonly label: string;
  /** A frame of another group is being applied under the loan right now. */
  borrowed: boolean;
  /** The network answered: no new borrower, and the commit waits for the current one to finish. */
  closing: boolean;
  /** Wakes the commit once the borrower in progress at `closing` has released. */
  reclaim: (() => void) | null;
  /** Releases the borrower in progress before its frame ends ({@link MlsPerGroupScheduler.returnBorrowedMlsLock}). */
  returnBorrowed: (() => void) | null;
}

/**
 * Per-`groupId` MLS message queues with round-robin scheduling across conversations.
 * Ordering within a group is preserved; only one message is processed at a time on the
 * shared MLS client (global mutex).
 *
 * ## Why the drain terminates, and why that is a proof rather than a deadline
 *
 * Every iteration of {@link drain} REMOVES exactly one message from a bucket and nothing in the
 * loop puts that message back. The only thing that ever adds to a bucket from inside the loop is
 * {@link releaseWelcomeBuffer}, which moves a buffer that is finite and can be moved at most once
 * per Welcome, since it deletes the entry as it goes. So the loop is a strict decrease over
 * "messages this scheduler holds", plus whatever genuinely NEW work arrives while it runs.
 *
 * That last clause is why elapsed time is not evidence here. A drain running for ten minutes under
 * sustained traffic is doing its job; a drain running for ten minutes on one message is frozen.
 * Only a phase that never returns tells the two apart, which is what {@link guarded} watches - and
 * it reports rather than cancels, for the reason written there.
 *
 * ## What the proof does not cover, and what that cost
 *
 * The proof is about the BUCKETS, and this class holds messages outside them:
 * {@link pendingWelcomeGroups} parks a group's frames while its Welcome is in flight, so they are
 * applied after the Welcome that makes them readable rather than before it. Two paths used to close
 * that window by DISCARDING what it held rather than releasing it:
 *
 * - a SECOND Welcome for the same group replaced the buffer array outright - and a second Welcome
 *   is ordinary (a re-add, a server re-delivery);
 * - a FAILED Welcome deleted it, on the assumption that the server would re-deliver what it held.
 *   That holds only for a frame carrying a `queuedMessageId`; a live WebSocket frame need not carry
 *   one, and for those the drop was permanent.
 *
 * Neither path logged a line, which is the part that made them survivable: a dropped frame and a
 * frame that never arrived are the same thing on screen.
 *
 * STATED PRECISELY, BECAUSE IT IS EASY TO OVERSTATE: the buffer never LEAKED, so {@link isIdle} was
 * not observably wrong - it stayed true by throwing frames away. {@link getHeldCount} now counts the
 * buffer and `isIdle` accounts for it, which makes the definition match what the mailbox barrier
 * claims of it ("nothing left to APPLY") instead of depending on a drop to stay true. What makes
 * counting it SAFE - rather than a new way to hang every barrier - is
 * {@link releaseStrandedWelcomeBuffers}: a window nothing can close is reported and released.
 *
 * ## A commit waiting on the network does not hold other conversations' frames (DUP-6)
 *
 * A commit holds the mutex from stage to merge ({@link runCommitUnderMlsLock}), and its request can
 * wait two write deadlines for an answer. While it waits it LENDS the mutex
 * ({@link lendMlsLockWhile}) to the drain, one frame at a time, for any group but its own; and from
 * the moment it holds the mutex the drain skips the frames that would have to wait for it anyway
 * ({@link isHeldBackByCommit}). A held-back frame is still pending, so the termination proof above
 * is unchanged - a pick that finds only held-back frames ends the drain, and the commit's end
 * resumes it.
 *
 * ONE PATH DOES PUT A FRAME BACK, and the proof survives it: a frame picked BEFORE a commit holding
 * it back was granted is bounced from its mutex wait ({@link acquireMlsLockForFrame}) and returned
 * to the front of its tier. A bounce needs that commit to hold the mutex, and while it does the pick
 * skips the frame - so a frame is put back at most once per commit, and the loop's next pick is a
 * different frame or none.
 *
 * WHAT IS LEFT: a Welcome picked before the commit was granted. Its handler runs a network
 * preamble unlocked and then takes the mutex EXCLUSIVELY (`runUnderMlsLock`), so a commit granted
 * during the preamble makes that Welcome - and the drain inside it - wait for the whole commit. It
 * is not bounced because the handler is half-way through and cannot be put back, and it does not
 * borrow because installing a group is not a frame of another group: see
 * docs/wiki/protocols/mls-protocol.md.
 */
export class MlsPerGroupScheduler {
  private readonly buckets = new Map<string, GroupBuckets>();
  private readonly rrKeys: string[] = [];
  /** Mirror set of rrKeys for O(1) lookups instead of rrKeys.includes(). */
  private readonly rrKeySet = new Set<string>();
  private rrIndex = 0;
  private isDraining = false;
  private readonly pendingWelcomeGroups = new Map<string, MlsQueuedMessage[]>();
  private readonly queueIdleWaiters: Array<() => void> = [];

  /**
   * The bucket the drain is applying RIGHT NOW, or `null` between frames.
   *
   * Only {@link isGroupIdle} reads it, and it is the difference between "this group has nothing
   * queued" and "this group has nothing left" - a frame that has been picked is out of its bucket
   * and not yet applied, so a group-scoped barrier that looked only at the buckets would resolve in
   * the middle of the one message it was waiting for.
   */
  private currentGroupKey: string | null = null;

  /**
   * Whether the frame the drain is applying RIGHT NOW is a Welcome. Read only by
   * {@link isGroupIdle}'s `welcomesToo` arm: a Welcome is applied outside its bucket's identity (the
   * group it installs is known only once it is processed), so "which bucket" says nothing about it.
   */
  private currentIsWelcome = false;

  /**
   * Welcomes waiting in a bucket (either tier), counted at enqueue and at pick so that
   * {@link hasWelcomeAnywhere} is O(1): the replay's barrier asks it after every frame of a drain.
   */
  private queuedWelcomes = 0;

  /**
   * The groups (envelope tag, or the orphan key) whose Welcome the drain that is still running has
   * applied. Cleared when that drain ENDS, after
   * its `onDrainEnd` hook - which is where the client asks for the re-fetch the Welcome discharges
   * (frames left unacknowledged for a group that was unknown). Releasing a `welcomesToo` waiter per
   * frame would release it before that ask exists, and the replay would decrypt rows the re-fetch is
   * about to hand to live delivery.
   */
  private readonly welcomedInDrain = new Set<string>();

  /** Waiters for ONE group's queue, by bucket key. See {@link waitUntilGroupIdle}. */
  private readonly groupIdleWaiters = new Map<
    string,
    Array<{ resolve: () => void; reject: (e: Error) => void; welcomesToo: boolean }>
  >();

  /**
   * Groups whose frames the drain applies AHEAD of every other group's, with how many holders ask
   * for it ({@link leadGroup}). A call answered on the native ring needs ONE group at its current
   * epoch - its media keys are that group's `exportSecret` - and the round-robin otherwise serves it
   * one frame in N while a resume's catch-up applies hundreds of other conversations' frames.
   */
  private readonly leadGroups = new Map<string, number>();
  /** Leading groups with a frame applied since their last drained edge ({@link announceLeadGroupDrained}). */
  private readonly leadEdgesOwed = new Set<string>();

  /** Waiters for the NEXT frame of one group to be applied, by bucket key. See {@link whenGroupFrameApplied}. */
  private readonly groupFrameWaiters = new Map<
    string,
    Array<{ resolve: () => void; reject: (e: Error) => void }>
  >();

  /**
   * Set by {@link abandonGroupIdleWaiters} when the client that owns this scheduler ends: what a
   * group-idle wait is rejected with from then on, since no frame will ever be applied here again.
   */
  private groupIdleAbandonedWith: ((groupId: string) => Error) | null = null;

  /** Whether the MLS client mutex has a holder (a loan does not change it: the commit still holds). */
  private lockHeld = false;
  /** Acquirers waiting for the mutex, in arrival order. */
  private readonly lockWaiters: MlsLockWaiter[] = [];
  /** The last stamp {@link stampArrival} handed out. */
  private arrivals = 0;
  /**
   * The groups whose commits HOLD the mutex - one ({@link runCommitUnderMlsLock}) or a batch of them
   * ({@link runCommitsUnderMlsLock}) - or `null`.
   *
   * While it is set, {@link pickNext} holds back every frame that could touch those groups - theirs,
   * the unaddressed ones, and a group whose next frame is a Welcome (a Welcome takes the mutex
   * exclusively, so picking one would stall the drain behind the commit). Everything else can be
   * applied under the commit's loan, which is the point: see {@link lendMlsLockWhile}.
   */
  private committingGroups: ReadonlySet<string> | null = null;
  /** The loan currently open, or `null`. At most one: only the commit holding the mutex lends it. */
  private loan: MlsLockLoan | null = null;
  /**
   * Who holds the mutex right now - `commit in <group>`, `frame of <bucket>`, or the label a plain
   * acquirer passed ({@link acquireMlsLock}) - or `null` when nobody does. Set at the grant, cleared
   * at the release. It is what turns an ARGUED lock order into a CHECKED one: the catch-up gate reads
   * it to accuse the one state its ordering makes impossible (`BaseMlsService.passCatchUpGate`).
   */
  private holderLabel: string | null = null;

  /**
   * How long any ONE await inside {@link drain} may take before it is reported as stuck, and how
   * often the report then repeats.
   *
   * It is a REPORTING deadline, not a cancellation: nothing is abandoned when it fires. A hung
   * phase keeps the drain's mutual exclusion, which is what it is for - see {@link guarded}.
   */
  private static readonly PHASE_STUCK_MS = 60_000;
  /**
   * How often a guarded phase re-reads its on-screen time. Finer than {@link PHASE_STUCK_MS}
   * because a phase that spent part of its life hidden crosses the deadline between two whole
   * minutes of wall time.
   */
  private static readonly STUCK_CHECK_MS = 5_000;

  constructor(private readonly mode: MlsPerGroupQueueMode) {}

  /**
   * The ONE way to await inside {@link drain}, and the reason it exists is that there is no other
   * way to make this safe by construction.
   *
   * `isDraining` is lowered only when the whole drain - loop AND flush - has returned, so every
   * await between those two points is a potential freeze of ALL inbound traffic, in silence:
   * `enqueue` sees `draining === true`, declines to start a second drain, and the messages sit
   * there forever with nothing in the log distinguishing "still working" from "stuck". Two
   * different awaits have already done exactly that on production - a `requestAnimationFrame`
   * yield in a hidden document (WP-HIDDEN-1) and a recovery re-acquiring the MLS mutex the drain
   * already holds (WP-DRAIN-1) - and each was fixed in place while the SHAPE was left open.
   *
   * WHY IT REPORTS RATHER THAN CANCELS. Abandoning a phase on deadline would release the exclusion
   * while the flush is still running, and a second drain would then call `beginBulkIngest` across
   * a live `endBulkIngest`: a UI buffer cleared without being flushed, which is WP-ECHO-1's exact
   * failure and a strictly worse one - a freeze loses nothing durable, a lost buffer does. So the
   * flush stays inside the window and the deadline buys the only thing it safely can: evidence.
   *
   * It repeats rather than firing once because the elapsed time IS the diagnosis. A single line
   * says a phase was slow; a line every minute for twenty minutes says it will never return.
   */
  private async guarded<T>(
    label: string,
    work: () => Promise<T>,
    consequence = 'the inbound queue is frozen: every message arriving now is enqueued and will not be processed until this returns'
  ): Promise<T> {
    // ON-SCREEN TIME, NOT WALL TIME: a page hidden (throttled, frozen, asleep) runs nothing, and a
    // phase it started just before is not stuck for the time it was away - a hidden tab reported
    // 101s the instant it was shown, and the phase ended right after (owner web log `1.8.3`,
    // 2026-11-27 18:02:05). A phase hung on a visible page still reports at 60s, every 60s.
    const watch = startVisibleStopwatch();
    let reportAtMs = MlsPerGroupScheduler.PHASE_STUCK_MS;
    const timer = setInterval(() => {
      const visibleMs = watch.visibleMs();
      if (visibleMs < reportAtMs) return;
      reportAtMs += MlsPerGroupScheduler.PHASE_STUCK_MS;
      const hiddenS = Math.round(watch.hiddenMs() / 1000);
      console.error(
        `[QUEUE] STUCK in ${label} for ${Math.round(visibleMs / 1000)}s on screen` +
          `${hiddenS > 0 ? ` (+${hiddenS}s hidden)` : ''} - ` +
          `${consequence}. pending=${this.getPendingCount()} held=${this.getHeldCount()}`
      );
    }, MlsPerGroupScheduler.STUCK_CHECK_MS);
    try {
      return await work();
    } finally {
      clearInterval(timer);
    }
  }

  /** Whether the drain loop is currently running. */
  get draining(): boolean {
    return this.isDraining;
  }

  /**
   * Messages parked behind a Welcome still in flight, across all groups.
   *
   * Counted SEPARATELY from {@link getPendingCount} because the two answer different questions and
   * exactly one of them is the drain loop's condition. `pending` is what this loop can pick up now;
   * `held` is work it owns and cannot pick up yet. Folding held into pending would make the loop
   * spin on messages `pickNext` cannot return.
   */
  getHeldCount(): number {
    let n = 0;
    for (const buffered of this.pendingWelcomeGroups.values()) n += buffered.length;
    return n;
  }

  /** Total messages waiting across all groups. */
  getPendingCount(): number {
    let n = 0;
    for (const b of this.buckets.values()) {
      n += b.control.length + b.welcome.length + b.messages.length;
    }
    return n;
  }

  /**
   * Whether a frame admitted by `channel` is still waiting here - in a group's queue, runnable or
   * held back by a commit, or parked behind a Welcome. Not "runnable work": a frame a commit holds
   * is not runnable and is still unacknowledged, and a pull issued past it would list it again.
   * Read from the queues themselves, so no count can drift from them.
   */
  hasQueuedFrom(channel: DeliveryChannel): boolean {
    for (const b of this.buckets.values()) {
      for (const tier of [b.control, b.welcome, b.messages]) {
        if (tier.some((m) => m.channel === channel)) return true;
      }
    }
    for (const buffered of this.pendingWelcomeGroups.values()) {
      if (buffered.some((m) => m.channel === channel)) return true;
    }
    return false;
  }

  /** Queue stats for logging. */
  getStats(): { groups: number; control: number; welcome: number; messages: number } {
    let control = 0;
    let welcome = 0;
    let messages = 0;
    for (const b of this.buckets.values()) {
      control += b.control.length;
      welcome += b.welcome.length;
      messages += b.messages.length;
    }
    return { groups: this.rrKeys.length, control, welcome, messages };
  }

  /**
   * No drain running, no message queued, and none parked behind a Welcome.
   *
   * The third term is the one that was missing, and it is a DEFINITION rather than a bug fix: the
   * mailbox barrier states "nothing left to apply", and a frame parked behind a Welcome is exactly
   * something left to apply. It was never observably wrong only because both paths that closed the
   * window discarded what it held - see the class docblock.
   */
  isIdle(): boolean {
    return !this.isDraining && this.getPendingCount() === 0 && this.getHeldCount() === 0;
  }

  /** Resolves when all queues are drained and no drain loop is active. */
  waitUntilIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise((resolve) => {
      this.queueIdleWaiters.push(resolve);
    });
  }

  /**
   * Nothing left to apply FOR ONE GROUP: its buckets are empty, nothing of its is parked behind a
   * Welcome, and the drain is not in the middle of one of its frames.
   *
   * **THE ORPHAN BUCKET COUNTS TOO, and that is deliberate.** A frame the server did not tag with a
   * group lands in {@link MLS_QUEUE_ORPHAN_KEY}, and this class cannot know whether it belongs to
   * the group being asked about. Waiting for it keeps the answer honest at the cost of one bucket
   * that is normally empty - where ignoring it would make this barrier claim a completeness it
   * cannot see.
   */
  isGroupIdle(groupId: string, welcomesToo = false): boolean {
    if (this.currentGroupKey === groupId || this.currentGroupKey === MLS_QUEUE_ORPHAN_KEY) {
      return false;
    }
    for (const key of [groupId, MLS_QUEUE_ORPHAN_KEY]) {
      const b = this.buckets.get(key);
      if (b && b.control.length + b.welcome.length + b.messages.length > 0) return false;
      if ((this.pendingWelcomeGroups.get(key)?.length ?? 0) > 0) return false;
    }
    return !welcomesToo || !this.hasWelcomeAnywhere(groupId);
  }

  /**
   * Whether ANY Welcome is queued, in flight or still holding a buffering window, whatever bucket
   * carries it.
   *
   * A Welcome is tagged with its envelope's group, but the group it INSTALLS is the one the engine
   * reads out of it (`processWelcome`), and a re-admission drops the envelope group's state first.
   * So the bucket of a Welcome says nothing certain about which group it changes - the replay's
   * barrier cannot scope it, and waits for every one instead (they are rare, and short).
   */
  private hasWelcomeAnywhere(groupId: string): boolean {
    if (this.currentIsWelcome || this.queuedWelcomes > 0 || this.pendingWelcomeGroups.size > 0) {
      return true;
    }
    // THE DRAIN-END HOLD, filtered by the ledger: only a group a Welcome of this drain named, an
    // untagged Welcome (whose group is unknown), or a group with frames recorded as left behind
    // while it was unknown - the ones the drain's re-fetch is asked for. Still bounded by the
    // drain's end, never by the ledger's entry.
    if (this.welcomedInDrain.size === 0) return false;
    return (
      this.welcomedInDrain.has(groupId) ||
      this.welcomedInDrain.has(MLS_QUEUE_ORPHAN_KEY) ||
      isGroupAwaiting('unknown-group', groupId)
    );
  }

  /**
   * Resolves when {@link isGroupIdle} holds for this group.
   *
   * **WHY IT EXISTS RATHER THAN {@link waitUntilIdle}.** The whole-mailbox barrier answers "have I
   * applied EVERYTHING", which is what a device sending a re-encrypted bundle needs and is
   * proportional to the size of the account. A device describing its store for ONE conversation
   * needs a different fact - frames for twenty-eight other conversations cannot change this group's
   * manifest. Measured 2026-09-05: a device rejoining twenty-nine groups took **189 seconds** to
   * reach whole-mailbox idle, and answered a digest that long after it was asked; the messages
   * arrived, three minutes late, on a repair that had already been fixed twice that evening.
   *
   * @param welcomesToo also wait for every Welcome anywhere in the queue (the archive replay's
   *   barrier, which decrypts under the group's own ratchet and so must not overlap a Welcome that
   *   may install or replace that group).
   */
  waitUntilGroupIdle(groupId: string, welcomesToo = false): Promise<void> {
    if (this.groupIdleAbandonedWith) return Promise.reject(this.groupIdleAbandonedWith(groupId));
    if (this.isGroupIdle(groupId, welcomesToo)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiters = this.groupIdleWaiters.get(groupId) ?? [];
      waiters.push({ resolve, reject, welcomesToo });
      this.groupIdleWaiters.set(groupId, waiters);
    });
  }

  /**
   * Applies `groupId`'s frames ahead of every other group's until the returned release is called.
   *
   * ORDER WITHIN THE GROUP IS UNCHANGED - only which group the drain serves next. Across groups the
   * scheduler promises nothing but round-robin fairness, and no frame of one conversation waits on a
   * frame of another, so moving one group to the front reorders nothing a frame depends on. A frame
   * the commit holding the mutex holds back stays held back ({@link isHeldBackByCommit}). Holders
   * are counted, so two leads of the same group end only when both are released; the release is
   * idempotent.
   */
  leadGroup(groupId: string): () => void {
    this.leadGroups.set(groupId, (this.leadGroups.get(groupId) ?? 0) + 1);
    console.log(
      `[QUEUE] group ${groupId.slice(0, 8)} leads the drain (${this.leadGroups.get(groupId)} holder(s))`
    );
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const n = (this.leadGroups.get(groupId) ?? 1) - 1;
      if (n > 0) this.leadGroups.set(groupId, n);
      else this.leadGroups.delete(groupId);
      console.log(`[QUEUE] group ${groupId.slice(0, 8)} lead released (${n} holder(s) left)`);
    };
  }

  /**
   * Resolves once the NEXT frame of `groupId` has been applied (its handler returned), or the next
   * commit of it run under the mutex has settled ({@link runCommitUnderMlsLock}) - an EVENT for a
   * caller re-reading a fact that only that group's frames and commits can change, such as its
   * epoch. Never resolves on its own while nothing of the group arrives: pair it with a wait that
   * does ({@link waitUntilGroupIdle}, or the service's drained proof). Rejected with the abandon
   * reason once the owning client ended ({@link abandonGroupIdleWaiters}).
   *
   * @param signal aborting it REMOVES the waiter and rejects with the signal's reason, so a caller
   *   that stopped waiting leaves nothing registered.
   */
  whenGroupFrameApplied(groupId: string, signal?: AbortSignal): Promise<void> {
    if (this.groupIdleAbandonedWith) return Promise.reject(this.groupIdleAbandonedWith(groupId));
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      const waiters = this.groupFrameWaiters.get(groupId) ?? [];
      waiters.push(waiter);
      this.groupFrameWaiters.set(groupId, waiters);
      signal?.addEventListener(
        'abort',
        () => {
          const left = (this.groupFrameWaiters.get(groupId) ?? []).filter((w) => w !== waiter);
          if (left.length > 0) this.groupFrameWaiters.set(groupId, left);
          else this.groupFrameWaiters.delete(groupId);
          reject(signal.reason);
        },
        { once: true }
      );
    });
  }

  /** How many {@link whenGroupFrameApplied} waiters are registered, across groups (tests, logs). */
  get groupFrameWaiterCount(): number {
    let n = 0;
    for (const waiters of this.groupFrameWaiters.values()) n += waiters.length;
    return n;
  }

  /**
   * Wakes `groupId`'s {@link whenGroupFrameApplied} waiters for a change of its state that went
   * through neither the queue nor {@link runCommitUnderMlsLock}: an external join of it settled
   * (accepted, refused or dropped). Its commit is this device's too, and a waiter re-reading the
   * group's epoch must hear its end like any other commit's.
   */
  noteGroupCommitSettled(groupId: string): void {
    this.notifyGroupFrameApplied(groupId);
  }

  /** Wakes the {@link whenGroupFrameApplied} waiters of the bucket whose frame was just applied. */
  private notifyGroupFrameApplied(key: string): void {
    const waiters = this.groupFrameWaiters.get(key);
    if (!waiters) return;
    this.groupFrameWaiters.delete(key);
    for (const { resolve } of waiters) resolve();
  }

  /**
   * Rejects every pending {@link waitUntilGroupIdle} with `reason(groupId)`, and every later one at
   * once: the client that owns this scheduler is ending and will apply nothing more. Without it a
   * wait on a group with frames still queued hung until a reload - a deferred answer and everything
   * it held with it. Called by the client's `destroy`.
   */
  abandonGroupIdleWaiters(reason: (groupId: string) => Error): void {
    this.groupIdleAbandonedWith = reason;
    let pending = 0;
    for (const waiters of this.groupIdleWaiters.values()) pending += waiters.length;
    for (const waiters of this.groupFrameWaiters.values()) pending += waiters.length;
    if (pending > 0) console.info(`[QUEUE] destroy - ${pending} group-idle waiter(s) abandoned`);
    const waiting = [...this.groupIdleWaiters, ...this.groupFrameWaiters];
    this.groupIdleWaiters.clear();
    this.groupFrameWaiters.clear();
    for (const [groupId, waiters] of waiting) {
      for (const { reject } of waiters) reject(reason(groupId));
    }
  }

  /**
   * Tells the drain's hooks that a LEADING group has nothing left ({@link MlsPerGroupDrainHooks.onLeadGroupDrained}).
   * Called after EVERY frame, and it re-checks every leading group that had a frame applied since its
   * last edge, not only the one just picked: the frame that empties the ORPHAN bucket (which
   * {@link isGroupIdle} counts against every group) can be what makes the lead idle, and no frame of
   * the lead follows it. A group is announced once per stretch of its own frames, so an idle lead is
   * not announced after every frame of the others. The others keep the batched close, which keeps the
   * UI from re-rendering per conversation. The orphan bucket is never a group.
   */
  private announceLeadGroupDrained(appliedKey: string, hooks?: MlsPerGroupDrainHooks): void {
    if (this.leadGroups.has(appliedKey)) this.leadEdgesOwed.add(appliedKey);
    for (const key of this.leadEdgesOwed) {
      if (!this.leadGroups.has(key)) {
        this.leadEdgesOwed.delete(key);
        continue;
      }
      if (key === MLS_QUEUE_ORPHAN_KEY || !this.isGroupIdle(key)) continue;
      this.leadEdgesOwed.delete(key);
      try {
        hooks?.onLeadGroupDrained?.(key);
      } catch (e) {
        console.error(`[QUEUE] onLeadGroupDrained failed for ${key.slice(0, 8)}:`, e);
      }
    }
  }

  /** Whether some caller asked {@link leadGroup} for this group and has not released it. */
  isLeadingGroup(groupId: string): boolean {
    return this.leadGroups.has(groupId);
  }

  /**
   * Wakes every group waiter whose group has gone idle.
   *
   * Called after each frame rather than only at the end of a drain, which is the point: a group's
   * work is usually finished long before the account's is.
   */
  private notifyGroupIdle(): void {
    // Iterated live rather than over a copy: the only entry touched is the one being visited, which
    // a Map iterator handles by definition.
    for (const [groupId, waiters] of this.groupIdleWaiters) {
      const ready = waiters.filter((w) => this.isGroupIdle(groupId, w.welcomesToo));
      if (ready.length === 0) continue;
      const rest = waiters.filter((w) => !ready.includes(w));
      if (rest.length === 0) this.groupIdleWaiters.delete(groupId);
      else this.groupIdleWaiters.set(groupId, rest);
      for (const { resolve } of ready) resolve();
    }
  }

  /**
   * Acquires the global MLS client mutex and resolves with its release function.
   * Use when a single logical operation spans several awaits (e.g. a paged catch-up
   * decrypt session) and must keep exclusive access to the client the whole time.
   * The returned release is idempotent; the caller MUST call it (typically in `finally`).
   *
   * Non-reentrant: the lock has no notion of "current holder" in async JS, so a depth
   * counter would grant access to any concurrent acquirer while the lock is held - not just
   * a genuinely nested one. History catch-up (createDecryptSession) is decoupled from the
   * drain via a fire-and-forget onWelcomeProcessed callback, so it queues behind the drain
   * here rather than re-entering; never re-acquire while already holding the lock.
   */
  acquireMlsLock(holder = 'MLS mutex'): Promise<() => void> {
    return this.acquireExclusive(null, holder);
  }

  /** Who holds the mutex right now, or `null` - see {@link holderLabel}. */
  get mutexHolder(): string | null {
    return this.holderLabel;
  }

  /**
   * Runs `fn` under the global MLS client mutex so WASM/native state is never mutated concurrently.
   */
  async runUnderMlsLock<T>(fn: () => Promise<T>): Promise<T> {
    const release = await this.acquireMlsLock();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * Runs ONE commit of `groupId` - stage through merge or clear - under the mutex, exclusive of
   * every other acquirer exactly as {@link runUnderMlsLock} is, and names the group while it holds:
   * that name is what lets the commit lend the mutex across its network round trip
   * ({@link lendMlsLockWhile}) and what holds that group's frames back meanwhile.
   *
   * The name is set AS THE MUTEX IS GRANTED, synchronously, not after the caller resumes: a drain
   * picking a frame in the microtask between the two would otherwise pick one of this group's.
   */
  async runCommitUnderMlsLock<T>(groupId: string, fn: () => Promise<T>): Promise<T> {
    return this.runCommitHold(
      () => [groupId],
      () => fn(),
      { groupId, arrival: this.stampArrival() }
    );
  }

  /**
   * Runs a BATCH of commits - at most one per group - under ONE hold of the mutex, exactly as
   * {@link runCommitUnderMlsLock} runs one: exclusive of every other acquirer, holding back the
   * frames of EVERY group it names, and able to lend the mutex across its requests
   * ({@link lendMlsLockWhile} with those groups). `groupsAtGrant` is called once, in the grant's
   * synchronous step, and its answer is what `fn` receives (`commitBatch.ts`: a batch is what
   * waited for the mutex).
   */
  async runCommitsUnderMlsLock<T>(
    groupsAtGrant: () => readonly string[],
    fn: (groups: readonly string[]) => Promise<T>
  ): Promise<T> {
    return this.runCommitHold(groupsAtGrant, fn, undefined);
  }

  /**
   * A stamp on the ONE arrival order shared by every commit asking for the mutex: a lone commit's
   * request ({@link runCommitUnderMlsLock}) takes one, and so does a commit joining a batch queue
   * (`BaseMlsService.runCommitTransaction`). A counter, never a clock: it orders, and nothing else.
   */
  stampArrival(): number {
    return ++this.arrivals;
  }

  /**
   * Whether a commit of `groupId` run ALONE asked for the mutex before `arrival` and still waits for
   * it. A batch reads it at its grant (`CommitBatchQueue.takeAtGrant`) and leaves such a group's
   * commit for its next batch, so the group's commits are granted in the order they asked - a Remove
   * or a leaf refresh is never overtaken by a later Add batched into an earlier hold.
   */
  loneCommitWaitsBefore(groupId: string, arrival: number): boolean {
    return this.lockWaiters.some(
      (w) => w.loneCommit?.groupId === groupId && w.loneCommit.arrival < arrival
    );
  }

  /** {@link runCommitUnderMlsLock} and {@link runCommitsUnderMlsLock}: one hold of commits. */
  private async runCommitHold<T>(
    groupsAtGrant: () => readonly string[],
    fn: (groups: readonly string[]) => Promise<T>,
    loneCommit: MlsLockWaiter['loneCommit']
  ): Promise<T> {
    let granted: readonly string[] = [];
    const release = await this.acquireExclusive(
      () => {
        granted = groupsAtGrant();
        return granted;
      },
      undefined,
      loneCommit
    );
    try {
      return await fn(granted);
    } finally {
      release();
      // The commits SETTLED (merged or cleared): each group's state may have moved without a frame -
      // our own accepted commit is merged here, never through the queue.
      for (const groupId of granted) this.notifyGroupFrameApplied(groupId);
    }
  }

  /**
   * Lends the mutex to the drain while `work` - a commit request of `groupId` on the network - is
   * pending, then takes it back before returning.
   *
   * WHY IT EXISTS (DUP-6, 2026-10-25). The commit transaction holds the mutex from stage to merge,
   * and its request may wait two 30 s write deadlines for an answer. The drain takes the same mutex
   * for every frame, so a message in ANY other conversation waited the whole minute, its ACK with
   * it, and the server's push fallback duplicated it. Nothing the network wait does touches the MLS
   * state, so nothing about a frame of ANOTHER group needs to wait for it.
   *
   * WHAT A BORROWER MAY DO, and why it is safe:
   * - only a frame-scoped acquirer ({@link acquireMlsLockForFrame}, the drain) borrows, and never for
   *   `groupId` itself nor for an unaddressed frame. Every other acquirer - a catch-up that swaps the
   *   whole client, a Welcome, a settlement, another commit - stays exclusive of the commit as before;
   * - ONE borrower at a time, so two frames are never applied concurrently: the drain's own
   *   one-frame-at-a-time rule is unchanged, only its gate moved;
   * - the staged commit and its record are already ON DISK when the first request leaves
   *   (`checkpointStageBeforeSend`), and a borrower can neither merge nor clear another group's stage.
   *   A checkpoint taken during the loan therefore holds the stage AND the borrower's ratchet - the
   *   same state a reload after the merge-less crash already had to settle;
   * - the commit takes the mutex back before it merges or clears: the reclaim waits for the borrower
   *   in progress to release, and admits no new one.
   *
   * THE INVARIANT IT ADDS, AND THE DEADLOCK IT WOULD COST: a borrower must never await anything the
   * commit's caller holds outside the mutex, nor anything that needs the commit to finish - its send
   * barrier, a send of `groupId`, a lock or a promise the commit's caller keeps. The commit waits in
   * the reclaim for the borrower and the borrower would wait for the commit, for good. The drain's
   * frames satisfy it because the pipeline awaits no send (see `epochSendBarrier.ts`); a new await in
   * the frame path must be read against it. The reclaim wait is reported, never cut, if it hangs.
   *
   * A slow borrower also spends the commit's lock-hold budget: the reclaim waits for it, so the
   * commit's next request may no longer be allowed to start (`mayStartCommitRequest`) and its
   * outcome is kept as unknown where it would have been resubmitted.
   *
   * MUST be called by the holder of {@link runCommitUnderMlsLock} for `groupId`; anything else is a
   * defect, refused before `work` starts so no request leaves under a wrong lock.
   */
  async lendMlsLockWhile<T>(
    groupIds: string | readonly string[],
    work: () => Promise<T>
  ): Promise<T> {
    const groups = typeof groupIds === 'string' ? [groupIds] : groupIds;
    const label = describeGroups(groups);
    const committing = this.committingGroups;
    if (
      !this.lockHeld ||
      committing === null ||
      groups.length === 0 ||
      !groups.every((g) => committing.has(g)) ||
      this.loan !== null
    ) {
      const why =
        this.loan !== null
          ? `a loan for ${this.loan.label} is already open`
          : `the mutex is held for ${committing ? describeGroups([...committing]) : this.lockHeld ? 'no commit' : 'nobody'}`;
      console.error(
        `[MLS_LOCK] refused to lend the MLS mutex for ${label}: ${why} - only the commit holding it may lend it`
      );
      throw new Error(`MLS mutex loan refused for ${label}: ${why}`);
    }
    const loan: MlsLockLoan = {
      label,
      borrowed: false,
      closing: false,
      reclaim: null,
      returnBorrowed: null,
    };
    this.loan = loan;
    this.offerLoan();
    try {
      return await work();
    } finally {
      loan.closing = true;
      if (loan.borrowed) {
        console.log(
          `[MLS_LOCK] the commit of ${label} has its answer - waiting for the frame applied under its loan`
        );
        await this.guarded(
          `the reclaim of the MLS mutex lent by the commit of ${label}`,
          () =>
            new Promise<void>((resolve) => {
              loan.reclaim = resolve;
            }),
          `the commit cannot merge until the frame applied under its loan releases - a borrower awaiting anything this commit or its caller holds never will`
        );
      }
      this.loan = null;
    }
  }

  /**
   * The drain's acquisition for ONE frame of bucket `frameKey`: exclusive like
   * {@link acquireMlsLock}, except that it may borrow the mutex a commit of ANOTHER group lends
   * while its request is on the network ({@link lendMlsLockWhile}).
   *
   * Resolves with `null` - and WITHOUT the mutex - when the commit holding it, or the commit it was
   * queued behind once that commit is granted, holds this frame back ({@link isFrameHeldBack}): the
   * drain puts the frame back and goes on with the frames it can apply, instead of sitting inside
   * the whole commit. A frame picked BEFORE the commit was granted is exactly that case.
   */
  acquireMlsLockForFrame(frameKey: string): Promise<(() => void) | null> {
    return new Promise((resolve) => {
      this.enqueueWaiter({
        frameKey,
        commitGroups: null,
        grant: resolve,
        bounce: () => resolve(null),
      });
    });
  }

  /** Whether a commit holding the mutex right now is a commit of `groupId` (alone or in a batch). */
  isCommittingIn(groupId: string): boolean {
    return this.committingGroups?.has(groupId) === true;
  }

  /** Whether a commit - one, or a batch - holds the mutex right now. Diagnostics and tests. */
  get commitHolds(): boolean {
    return this.committingGroups !== null;
  }

  /** An acquirer exclusive of everything, a commit of the groups `commitGroups` names at the grant. */
  private acquireExclusive(
    commitGroups: (() => readonly string[]) | null,
    holder?: string,
    loneCommit?: MlsLockWaiter['loneCommit']
  ): Promise<() => void> {
    return new Promise((resolve) => {
      this.enqueueWaiter({
        frameKey: null,
        commitGroups,
        ...(loneCommit ? { loneCommit } : {}),
        holder,
        grant: resolve,
        bounce: null,
      });
    });
  }

  private enqueueWaiter(waiter: MlsLockWaiter): void {
    if (waiter.frameKey !== null && this.isFrameHeldBack(waiter.frameKey)) {
      this.bounceFrame(waiter);
    } else if (!this.lockHeld && this.lockWaiters.length === 0) {
      this.grantMain(waiter);
    } else if (this.mayBorrow(waiter)) {
      this.grantBorrow(waiter);
    } else {
      this.lockWaiters.push(waiter);
    }
  }

  /**
   * Whether the commit holding the mutex holds back a frame of bucket `frameKey` - its own group's,
   * or an unaddressed one, which could be its group's. THE ONE PREDICATE: the pick skips such a
   * frame, an acquisition for one is bounced, and none may borrow the loan. A frame of the
   * committing group applied while its stage is in flight - another member's commit above all -
   * would clear or fork that stage.
   */
  private isFrameHeldBack(frameKey: string): boolean {
    const committing = this.committingGroups;
    return committing !== null && (committing.has(frameKey) || frameKey === MLS_QUEUE_ORPHAN_KEY);
  }

  private bounceFrame(waiter: MlsLockWaiter): void {
    console.log(
      `[MLS_LOCK] a frame of ${waiter.frameKey} waits for the commit of ${describeGroups([...(this.committingGroups ?? [])])} - put back, applied after it`
    );
    waiter.bounce?.();
  }

  /** Hands the mutex itself to `waiter`, naming the commit it runs - in the same synchronous step. */
  private grantMain(waiter: MlsLockWaiter): void {
    this.lockHeld = true;
    // READ HERE, IN THE GRANT'S SYNCHRONOUS STEP: a batch learns its members now (`commitBatch.ts`),
    // and a drain picking a frame in the next microtask must already see them held back.
    const groups = waiter.commitGroups?.() ?? null;
    this.committingGroups = groups !== null && groups.length > 0 ? new Set(groups) : null;
    // THE ONE CHOKEPOINT OF EVERY MLS STATE CHANGE HOLDS THE TAB'S LEAD (`leadHolds.ts`, second
    // review of #4053): a frame, a Welcome, a catch-up, a rejoin, a commit - whatever runs under the
    // mutex holds the lead from its GRANT to its release, so a session ending meanwhile gives the
    // lead up only once that change and the checkpoints it awaits inside have settled. Taken at the
    // grant, never at the request: a wait for the mutex holds nothing. A borrower of a commit's loan
    // runs inside that commit's hold.
    const holder =
      this.committingGroups !== null
        ? `commit in ${describeGroups([...this.committingGroups], 8)}`
        : waiter.frameKey !== null
          ? `frame of ${waiter.frameKey.slice(0, 8)}`
          : (waiter.holder ?? 'MLS mutex');
    this.holderLabel = holder;
    const releaseLead = takeLeadHold(holder);
    if (this.committingGroups !== null) {
      // THE FRAMES PICKED BEFORE THIS COMMIT WAS GRANTED and queued behind it: the ones it holds back
      // would hold the drain for the whole commit, so they go back to their buckets now.
      for (let i = this.lockWaiters.length - 1; i >= 0; i--) {
        const queued = this.lockWaiters[i];
        if (queued.frameKey === null || !this.isFrameHeldBack(queued.frameKey)) continue;
        this.lockWaiters.splice(i, 1);
        this.bounceFrame(queued);
      }
    }
    let released = false;
    waiter.grant(() => {
      if (released) return;
      released = true;
      if (this.loan !== null) {
        // `lendMlsLockWhile` closes its loan before returning, so a holder releasing with one open
        // released from inside its own loan - a defect, said as one. The loan is left to its owner.
        console.error(
          `[MLS_LOCK] the MLS mutex was released while its loan for ${this.loan.label} was still open`
        );
      }
      this.committingGroups = null;
      this.lockHeld = false;
      this.holderLabel = null;
      const next = this.lockWaiters.shift();
      if (next) this.grantMain(next);
      // After the next grant: a queued holder takes its own hold first, so the count never touches
      // zero between two holders of the mutex.
      releaseLead();
    });
  }

  /**
   * Whether `waiter` may take the open loan now.
   *
   * `closing` is what stops a second borrower in the window between the borrower's release (which
   * wakes the reclaim) and the commit resuming to drop the loan: `borrowed` is already false there,
   * and the commit is about to merge. The committing group's frames and the unaddressed ones are
   * not tested HERE because none of them ever waits while that commit holds the mutex: they are
   * bounced as it is granted and as they ask ({@link enqueueWaiter}), by the one predicate
   * {@link isFrameHeldBack} - a second copy of it here would be a check no test could reach.
   */
  private mayBorrow(waiter: MlsLockWaiter): boolean {
    const loan = this.loan;
    return loan !== null && !loan.borrowed && !loan.closing && waiter.frameKey !== null;
  }

  private grantBorrow(waiter: MlsLockWaiter): void {
    const loan = this.loan!;
    loan.borrowed = true;
    console.log(
      `[MLS_LOCK] a frame of ${waiter.frameKey} is applied while the commit of ${loan.label} awaits its answer`
    );
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      loan.borrowed = false;
      loan.returnBorrowed = null;
      if (loan.closing) loan.reclaim?.();
      else this.offerLoan();
    };
    // A LOAN GIVEN BACK EARLY LEAVES ITS FRAME STILL WRITING, and the commit's own lead hold ends
    // with the commit: the frame takes one of its own, so a session ending meanwhile keeps the lead
    // until the frame is done, as for every other change ({@link grantMain}).
    let releaseLead: (() => void) | null = null;
    loan.returnBorrowed = () => {
      releaseLead = takeLeadHold(`frame of ${waiter.frameKey?.slice(0, 8)}`);
      release();
    };
    waiter.grant(() => {
      release();
      releaseLead?.();
      releaseLead = null;
    });
  }

  /**
   * Gives back the loan the frame being applied has borrowed, BEFORE its application ends; does
   * nothing when that frame holds the mutex itself.
   *
   * For a frame whose decrypt is done and whose application is long and changes no MLS state the
   * lender could merge over: a `history_bundle` (store writes, authorship checks, an encrypted
   * checkpoint) outlasted a commit's round trip and held its merge (DEV-6, 2026-10-26). The commit
   * then merges as soon as its answer arrives, instead of waiting in the reclaim and spending its
   * lock-hold budget. The drain stays one frame at a time: it is still awaiting this frame, and its
   * own release becomes a no-op.
   *
   * ONLY THE DRAIN'S FRAME BORROWS, so this must be called from the handler of the frame the drain
   * is applying - never from a replay, which would give back a loan it does not own.
   */
  returnBorrowedMlsLock(why: string): void {
    const loan = this.loan;
    if (!loan?.borrowed || !loan.returnBorrowed) return;
    console.log(
      `[MLS_LOCK] ${why} - the frame gives back the loan of ${loan.label} before it is applied`
    );
    loan.returnBorrowed();
  }

  /** Grants the open loan to the first waiter allowed to borrow it, if any. */
  private offerLoan(): void {
    const idx = this.lockWaiters.findIndex((w) => this.mayBorrow(w));
    if (idx < 0) return;
    const [waiter] = this.lockWaiters.splice(idx, 1);
    this.grantBorrow(waiter);
  }

  /**
   * Enqueues a message. Welcome handling and per-group buffering match prior global-queue semantics.
   */
  enqueue(msg: MlsQueuedMessage): void {
    const groupId = msg.groupId;
    const key = this.queueKey(groupId);

    if (msg.type === 'group_reset' && this.mode === 'tauri') {
      this.getBucket(key).control.push(msg);
      return;
    }

    if (groupId && this.pendingWelcomeGroups.has(groupId) && !msg.isWelcome) {
      const held = this.pendingWelcomeGroups.get(groupId)!;
      // ONE LINE PER WINDOW, NOT PER FRAME. The window has one cause - this group's Welcome is in
      // flight - and `releaseWelcomeBuffer` already reports how many frames it held when it closes.
      // A per-frame line printed that one cause once per frame: 150 identical lines in 19 ms on a
      // Pixel 6a cold start (prod 1.2.7, 2026-10-14), ahead of the one line that carried the count.
      // The buffer itself says whether this is the window's first frame, so nothing else is kept.
      if (held.length === 0) {
        console.log(
          `[QUEUE] Buffering messages for group ${groupId} behind its Welcome - the count is reported when the Welcome ends`
        );
      }
      held.push(msg);
      return;
    }

    const bucket = this.getBucket(key);

    if (msg.isWelcome) {
      // A second Welcome for the same group used to `set(groupId, [])`, which DROPPED whatever the
      // first one was already holding - silently, and for a live frame carrying no
      // `queuedMessageId` there was nothing left to re-fetch it by. A second Welcome is a normal
      // event (a re-add, a server re-delivery), so the buffer is kept: it is released by whichever
      // Welcome completes first, and the frames were parked for that group either way.
      if (groupId && !this.pendingWelcomeGroups.has(groupId)) {
        this.pendingWelcomeGroups.set(groupId, []);
      }
      this.queuedWelcomes += 1;
      if (this.mode === 'tauri') {
        bucket.welcome.push(msg);
      } else {
        bucket.messages.unshift(msg);
      }
      return;
    }

    bucket.messages.push(msg);
  }

  /**
   * Ends the Welcome buffering window for a group and puts what it held back at the front of that
   * group's queue, in arrival order.
   *
   * ONE METHOD FOR BOTH OUTCOMES, and that is the change. A Welcome that SUCCEEDED released the
   * buffer; a Welcome that FAILED used to delete it and drop its contents, on the assumption that
   * the server would re-deliver them. That assumption holds only for a frame carrying a
   * `queuedMessageId` - a live WebSocket frame need not carry one, and for those the drop was
   * permanent and silent. Re-queuing costs nothing when the group is still unknown: the pipeline
   * records the frame against that group (`unknown-group`) and re-fetches it when a Welcome finally
   * lands, which is the seam that exists for exactly this case. There is no loop - the frames are
   * pushed straight into the bucket, past {@link enqueue}, and the buffer entry is gone by then.
   *
   * @param reason What ended the window, for the log - a completed Welcome or a failed one.
   */
  releaseWelcomeBuffer(groupId: string, reason: string): void {
    const buffered = this.pendingWelcomeGroups.get(groupId);
    this.pendingWelcomeGroups.delete(groupId);
    if (!buffered?.length) return;
    const bucket = this.getBucket(this.queueKey(groupId));
    for (let i = buffered.length - 1; i >= 0; i--) {
      bucket.messages.unshift(buffered[i]);
    }
    console.log(
      `[QUEUE] ${reason}: re-queued ${buffered.length} buffered message(s) for ${groupId}`
    );
  }

  /**
   * Drains all per-group queues in round-robin order (control → welcome → messages per tier).
   */
  async drain(
    processMessage: (msg: MlsQueuedMessage) => Promise<void>,
    hooks?: MlsPerGroupDrainHooks
  ): Promise<void> {
    if (this.isDraining) {
      console.log('[QUEUE] Drain already running - skipped');
      return;
    }

    // RUNNABLE, NOT PENDING: a frame held back by the commit holding the mutex is not this drain's
    // work, and counting it would show the drain overlay for frames it will not apply.
    const pendingAtStart = this.getRunnableCount();
    // NOTHING THIS DRAIN MAY PICK: either nothing is queued, or every frame queued is held back by
    // the commit holding the mutex - which resumes them itself when it ends (`BaseMlsService`).
    if (pendingAtStart === 0) return;

    this.isDraining = true;
    // For the drain's one summary line only (`drainCompleteLine`): nothing is decided on it.
    const drainStartedAt = performance.now();
    const drainWatch = startVisibleStopwatch();
    const spent = { lockMs: 0, handlerMs: 0, yieldMs: 0, closeMs: 0 };
    const phasesAtStart = checkpointPhasesSoFar();
    const timed = async <T>(kind: keyof typeof spent, run: () => Promise<T>): Promise<T> => {
      const from = performance.now();
      try {
        return await run();
      } finally {
        spent[kind] += performance.now() - from;
      }
    };
    let framesHandled = 0;
    const stats = this.getStats();
    console.log(
      `[QUEUE] Drain start (mode=${this.mode}) groups=${stats.groups} control=${stats.control} welcome=${stats.welcome} messages=${stats.messages}`
    );

    try {
      hooks?.onDrainStart?.(pendingAtStart);

      while (this.getPendingCount() > 0) {
        const picked = this.pickNext();
        if (!picked) break;

        const { msg } = picked;
        // OUT OF ITS BUCKET AND NOT YET APPLIED - the one window a group-scoped barrier would
        // otherwise resolve in. Cleared in the `finally` below so a handler that throws does not
        // leave the group permanently un-idle.
        this.currentGroupKey = picked.key;
        this.currentIsWelcome = msg.isWelcome;
        const where = `group=${msg.groupId ?? 'unknown'}${msg.queuedMessageId ? ` qId=${msg.queuedMessageId}` : ''}`;
        // Welcome messages self-manage the MLS lock: their handler runs the network
        // preamble (terminal-group resolution, recovery checks) unlocked and only holds the
        // lock around the contiguous WASM critical section. Auto-locking them here would
        // keep the mutex held across those round-trips and starve catch-up / key-package work.
        //
        // Both branches go through `guarded`, and so does everything else awaited in this method:
        // an unguarded await here is the freeze this class has already shipped twice.
        if (msg.isWelcome) {
          framesHandled++;
          this.welcomedInDrain.add(msg.groupId ?? MLS_QUEUE_ORPHAN_KEY);
          await timed('handlerMs', () =>
            this.guarded(`processMessage (Welcome, ${where})`, () => processMessage(msg))
          );
        } else {
          // The ACQUISITION is guarded separately from the work, and the two must not nest:
          // wrapping `runUnderMlsLock` whole made a hung handler report BOTH labels, which is
          // exactly the ambiguity the split exists to remove. They fail differently and point at
          // different code - waiting on the mutex means something outside this loop is holding it
          // (WP-DRAIN-1's recovery re-entering it), a slow `processMessage` means the handler
          // itself is hung - so the mutex is acquired directly rather than through the wrapper,
          // and each guard covers exactly its own await.
          //
          // SCOPED TO THE FRAME'S BUCKET, so a commit of ANOTHER group waiting on the network can
          // lend the mutex to it (`lendMlsLockWhile`) rather than hold this frame for a minute.
          //
          // NULL WHEN A COMMIT HOLDS THIS FRAME BACK - picked before that commit was granted, it
          // would otherwise hold the drain for the whole commit, the frames of every other group
          // with it. Put back, still pending, and picked again once the commit's end resumes it.
          // A FRAME PUT BACK BELOW (a commit holds it) leaves its wait booked here, as waiting for
          // the lock: that is what it was.
          const release = await timed('lockMs', () =>
            this.guarded(`mlsLock (${where})`, () => this.acquireMlsLockForFrame(picked.key))
          );
          if (release === null) {
            this.putBack(picked);
            this.currentGroupKey = null;
            this.currentIsWelcome = false;
            continue;
          }
          try {
            framesHandled++;
            await timed('handlerMs', () =>
              this.guarded(`processMessage (${where})`, () => processMessage(msg))
            );
          } finally {
            release();
          }
        }

        this.currentGroupKey = null;
        this.currentIsWelcome = false;
        this.notifyGroupFrameApplied(picked.key);
        // AFTER EVERY FRAME, not only at the end of the drain: a group's own work is usually
        // finished long before the account's is, and that difference was three minutes on a device
        // rejoining twenty-nine conversations.
        this.notifyGroupIdle();
        this.announceLeadGroupDrained(picked.key, hooks);

        if (this.getPendingCount() > 0) {
          await timed('yieldMs', () =>
            this.guarded('yieldToMainThread', () => yieldToMainThread())
          );
        }
      }
    } finally {
      try {
        // The flush sits in front of `isDraining = false` and cannot be moved behind it (see
        // `guarded`), so it is the single most dangerous await in the class.
        await timed('closeMs', () =>
          this.guarded('onDrainEnd', async () => {
            await hooks?.onDrainEnd?.(pendingAtStart > 0);
          })
        );
      } catch (e) {
        console.error('[QUEUE] onDrainEnd failed:', e);
      }
      this.releaseStrandedWelcomeBuffers();
      this.isDraining = false;
      // A FRAME THAT THREW LEFT THIS SET, and a group whose key stayed here would never read idle
      // again. The loop clears it on the ordinary path; this is the one for everything else.
      this.currentGroupKey = null;
      this.currentIsWelcome = false;
      this.welcomedInDrain.clear();
      this.notifyIdle();
      this.notifyGroupIdle();
      const phases = checkpointPhasesSoFar();
      console.info(
        drainCompleteLine(framesHandled, performance.now() - drainStartedAt, {
          hiddenMs: drainWatch.hiddenMs(),
          ...spent,
          sealMs: phases.sealMs - phasesAtStart.sealMs,
          storeMs: phases.storeMs - phasesAtStart.storeMs,
        })
      );
    }
  }

  /**
   * The drain's closing invariant: no frame may be left parked with nothing able to release it.
   *
   * A buffer is opened by a Welcome and closed by that Welcome finishing, either way. So at the end
   * of a drain that emptied every bucket, a buffer that is still there has no Welcome left anywhere
   * to release it, and the frames in it would sit for the life of the tab - which is the freeze this
   * whole item is about, in the one place {@link guarded} cannot see, since nothing is awaiting.
   *
   * IT IS A PROOF, NOT A DEADLINE: the condition is "the buckets are empty and a buffer survives",
   * which cannot be true of a healthy drain at any speed. Reaching it is a defect, so it is an
   * error - and the frames are re-queued rather than dropped, which the restart guard in
   * `processQueue` then picks up.
   */
  private releaseStrandedWelcomeBuffers(): void {
    if (this.getPendingCount() > 0 || this.pendingWelcomeGroups.size === 0) return;
    const held = this.getHeldCount();
    const groups = [...this.pendingWelcomeGroups.keys()];
    console.error(
      `[QUEUE] a Welcome buffering window survived a drain that emptied every queue, on` +
        ` [${groups.join(', ')}], holding ${held} message(s) - nothing was left to release it. The` +
        ' frames it holds would never have been applied, and every LATER frame for those groups' +
        ' would have been parked behind it for the life of the tab. Released and re-queued. A' +
        ' Welcome must close the window it opened; find the path that opened one it did not close.'
    );
    for (const groupId of groups) this.releaseWelcomeBuffer(groupId, 'stranded buffer');
  }

  private queueKey(groupId?: string): string {
    return groupId ?? MLS_QUEUE_ORPHAN_KEY;
  }

  private getBucket(key: string): GroupBuckets {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { control: [], welcome: [], messages: [] };
      this.buckets.set(key, bucket);
      if (!this.rrKeySet.has(key)) {
        this.rrKeys.push(key);
        this.rrKeySet.add(key);
      }
    }
    return bucket;
  }

  /**
   * Drops the emptied buckets from the rotation. THE ROUND-ROBIN INDEX FOLLOWS ITS BUCKET: each key
   * removed below it shifts it down by one, so the bucket whose turn is next keeps it. Without that,
   * a bucket emptied before the index - a leading group's above all ({@link leadGroup}), drained out
   * of turn - made the rotation skip the next group's turn.
   */
  private pruneEmptyKeys(): void {
    for (let i = this.rrKeys.length - 1; i >= 0; i--) {
      const key = this.rrKeys[i];
      const b = this.buckets.get(key);
      if (!b || b.control.length + b.welcome.length + b.messages.length === 0) {
        this.rrKeys.splice(i, 1);
        this.rrKeySet.delete(key);
        this.buckets.delete(key);
        if (i < this.rrIndex) this.rrIndex -= 1;
      }
    }
    if (this.rrIndex >= this.rrKeys.length) {
      this.rrIndex = 0;
    }
  }

  /** Round-robin pick: control tier, then welcome, then application messages. */
  private pickNext(): PickedFrame | null {
    if (this.rrKeys.length === 0) return null;

    const tiers: Array<keyof GroupBuckets> =
      this.mode === 'tauri' ? ['control', 'welcome', 'messages'] : ['messages'];

    // A LEADING GROUP FIRST ({@link leadGroup}), in its own tier order. The round-robin index is not
    // advanced by it, and `pruneEmptyKeys` keeps it on the same bucket when the lead's bucket empties
    // ahead of it, so the other groups resume their turns where they were.
    for (const key of this.leadGroups.keys()) {
      const bucket = this.buckets.get(key);
      if (!bucket) continue;
      for (const tier of tiers) {
        if (bucket[tier].length === 0 || this.isHeldBackByCommit(key, bucket, tier)) continue;
        const msg = bucket[tier].shift()!;
        if (msg.isWelcome) this.queuedWelcomes -= 1;
        this.pruneEmptyKeys();
        return { key, tier, msg };
      }
    }

    for (const tier of tiers) {
      const picked = this.pickFromTier(tier);
      if (picked) {
        this.pruneEmptyKeys();
        return picked;
      }
    }

    this.pruneEmptyKeys();
    return null;
  }

  private pickFromTier(tier: keyof GroupBuckets): PickedFrame | null {
    const idx = this.findInTier(tier);
    if (idx === null) return null;
    const key = this.rrKeys[idx];
    const msg = this.buckets.get(key)![tier].shift()!;
    if (msg.isWelcome) this.queuedWelcomes -= 1;
    this.rrIndex = (idx + 1) % this.rrKeys.length;
    return { key, tier, msg };
  }

  /**
   * Returns a picked frame to the FRONT of the tier it was picked from, so its order within that
   * tier is what it was: it was the tier's first frame. Order ACROSS tiers is the tiers' own
   * precedence, unchanged by the bounce. In `web` mode a Welcome is unshifted into the same
   * `messages` tier, and the put-back frame goes back ahead of it, as it arrived. In `tauri` mode a
   * Welcome lands in the `welcome` tier, which is picked before `messages`. So a Welcome for the
   * committing group that arrives while one of that group's frames is bounced runs BEFORE that
   * frame, not after it. That is the precedence a Welcome already has over every queued frame of
   * its group in that mode. The bounce does not create it.
   */
  private putBack(picked: PickedFrame): void {
    this.getBucket(picked.key)[picked.tier].unshift(picked.msg);
  }

  /** The round-robin index of the next bucket with a frame `tier` may pick now, or `null`. */
  private findInTier(tier: keyof GroupBuckets): number | null {
    const n = this.rrKeys.length;
    for (let offset = 0; offset < n; offset++) {
      const idx = (this.rrIndex + offset) % n;
      const key = this.rrKeys[idx];
      const bucket = this.buckets.get(key);
      if (!bucket || bucket[tier].length === 0) continue;
      if (this.isHeldBackByCommit(key, bucket, tier)) continue;
      return idx;
    }
    return null;
  }

  /**
   * Whether the commit holding the mutex holds this bucket's next `tier` frame back.
   *
   * THREE KINDS, each because picking it would make the drain wait for the whole commit instead of
   * applying what it can: the committing group's own frames (a frame of it - another member's commit
   * above all - must not be applied while its stage is in flight: it would clear that stage), an
   * unaddressed frame (it could be that group's), and a Welcome (its handler takes the mutex
   * exclusively) together with the frames queued behind it in its group, which it must precede.
   * Nothing is dropped: they stay in their buckets, counted as pending, and the commit's end resumes
   * them.
   */
  private isHeldBackByCommit(key: string, bucket: GroupBuckets, tier: keyof GroupBuckets): boolean {
    if (this.committingGroups === null) return false;
    if (this.isFrameHeldBack(key)) return true;
    if (tier === 'welcome') return true;
    if (tier === 'messages') {
      return bucket.welcome.length > 0 || bucket.messages[0]?.isWelcome === true;
    }
    return false;
  }

  /**
   * Whether a drain started now would apply anything: a frame is queued that no commit holds back.
   * The drain's restart guard reads this rather than the pending count, which a held-back frame keeps
   * above zero for the whole commit.
   */
  hasRunnableWork(): boolean {
    return this.getRunnableCount() > 0;
  }

  /**
   * The frames a drain started now would apply: {@link getPendingCount} less what the commit holding
   * the mutex holds back. A held-back tier is held back whole - its first frame is (a Welcome, or the
   * committing group's), and the rest of it queues behind that frame.
   */
  getRunnableCount(): number {
    if (this.committingGroups === null) return this.getPendingCount();
    let n = 0;
    for (const [key, bucket] of this.buckets) {
      for (const tier of ['control', 'welcome', 'messages'] as const) {
        if (!this.isHeldBackByCommit(key, bucket, tier)) n += bucket[tier].length;
      }
    }
    return n;
  }

  private notifyIdle(): void {
    if (!this.isIdle()) return;
    const waiters = this.queueIdleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }
}
