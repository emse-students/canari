// @vitest-environment happy-dom
/**
 * The triggers, and what stops a device asking twice for the same thing.
 *
 * Read against the module it replaces: the awaiting-history registry answered "is this conversation
 * missing history?" from durable state, and could not withdraw the answer. Everything here answers
 * a question about a MOMENT instead - did a probe just go out, did the last election find anybody -
 * so every case below is about the lifetime of a fact, not about a conversation.
 */
import type { Mock } from 'vitest';
import { appendLog } from '$lib/utils/sessionLog';
import { resetBrowserStorageReports } from '$lib/utils/browserStorage';
import { GroupDrainAbandonedError } from '$lib/mls-client/IMlsService';
import {
  answerAfterMailboxDrained,
  reconcileGroup,
  raiseReconcile,
  isReconcileRaised,
  escalateReconciliation,
  reconcileAllGroups,
  retryDeferredReconciliations,
  setPeerWaitArmer,
  noteOwnDeviceLive,
  groupsWaitingForAMember,
  deferredReconciliations,
  forgetGroupReconciliation,
  noteCoverageShortfall,
  noteCannotRepair,
  noteRepairLanded,
  holdsUnrepairedProof,
  statedCoverage,
  resetHistoryReconciliation,
  setHistoryProbeSender,
  connectionSweepDecision,
  closeOpenSweep,
  groupsAskedInOpenSweep,
  noteOpenSweepProgress,
  noteConnection,
  resetConnectionRecord,
  groupsOwingAudit,
  HISTORY_AUDIT_GENERATION,
  noteGroupsAudited,
  resetAuditRecord,
  type HistoryProbeSender,
} from './historyReconcile';
import { flushMacrotask } from '../../../test/flush';

vi.mock('$lib/utils/sessionLog', () => ({ appendLog: vi.fn() }));

const GROUP = 'g1';
const OTHER = 'g2';

/**
 * An MLS service whose election answers `outcome`, or throws when it is an Error.
 *
 * `waitForMessageQueueIdle` resolves immediately unless a test hands it a gate: no case below is
 * about the mailbox, and one that is opens the gate itself.
 */
function service(
  outcome:
    | { noPeerOnline?: boolean; target?: string; excludedOnline?: number; refused?: string }
    | Error = {},
  waitForMessageQueueIdle = vi.fn().mockResolvedValue(undefined),
  distributionGroups: readonly string[] = []
) {
  return {
    sendHistoryRequest: vi.fn().mockImplementation(async () => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }),
    waitForMessageQueueIdle,
    isDistributionGroup: vi.fn((groupId: string) => distributionGroups.includes(groupId)),
    // A LEAF BY DEFAULT, because every case below that is not about membership assumes one - and a
    // stub answering `false` here would make them all pass for the wrong reason.
    isGroupActive: vi.fn().mockResolvedValue(true),
  } as unknown as Parameters<typeof reconcileGroup>[0] & {
    sendHistoryRequest: ReturnType<typeof vi.fn>;
    waitForMessageQueueIdle: ReturnType<typeof vi.fn>;
    isDistributionGroup: ReturnType<typeof vi.fn>;
    isGroupActive: ReturnType<typeof vi.fn>;
  };
}

let probe: Mock<HistoryProbeSender>;
const log = vi.fn();

beforeEach(() => {
  resetHistoryReconciliation();
  log.mockClear();
  probe = vi.fn().mockResolvedValue(true);
  setHistoryProbeSender(probe);
});

afterEach(() => setHistoryProbeSender(null));

/** The deferred groups alone - most cases care about which, a few care about why. */
const deferredGroups = (): string[] => deferredReconciliations().map(([groupId]) => groupId);

describe('reconcileGroup', () => {
  // FOUND ON PRODUCTION 2026-08-20, and it is the whole reason this guard exists. The connection
  // audit takes its targets from `getLocalGroups()`, which names the community's seed carrier and
  // one group per private salon - none of which has ever held a message. Each got a `history_state`
  // probe broadcast as an MLS application frame to every member, who logged it as an unhandled
  // frame of an unknown kind and answered nothing. Asserted BEFORE the coalescing window, because
  // the two refusals are not the same fact: this one is permanent.
  it('never probes a distribution group - it has no history to reconcile', async () => {
    const mls = service({}, vi.fn().mockResolvedValue(undefined), [GROUP]);

    expect(await reconcileGroup(mls, GROUP, log)).toBe(false);
    expect(mls.sendHistoryRequest).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    // Not deferred either: deferring means "ask later", and there will never be anything to ask.
    expect(deferredGroups()).not.toContain(GROUP);
  });

  it('refuses it on every trigger, not only the first - the window is not what stops it', async () => {
    const mls = service({}, vi.fn().mockResolvedValue(undefined), [GROUP]);

    expect(await reconcileGroup(mls, GROUP, log)).toBe(false);
    expect(await reconcileGroup(mls, GROUP, log, Date.now() + 3_600_000)).toBe(false);
    expect(mls.sendHistoryRequest).not.toHaveBeenCalled();
  });

  it('still probes an ordinary group on the same device', async () => {
    const mls = service({}, vi.fn().mockResolvedValue(undefined), ['distribution-group']);

    expect(await reconcileGroup(mls, GROUP, log)).toBe(true);
    expect(probe).toHaveBeenCalledWith(GROUP, { incomplete: false });
  });

  // DEL-1, 2026-09-05: a peer re-added this device to a group it had been evicted from, and the
  // sweep picked the group up before the Welcome had been processed - `getLocalGroups()` names it,
  // because an eviction leaves the state in the WASM store as an inactive group. The probe went
  // out and came back `403 sender_not_active`, which the local store could have said for free.
  it('does not probe a group this device holds no leaf in - it asks the store, not the server', async () => {
    const mls = service();
    mls.isGroupActive.mockResolvedValue(false);

    expect(await reconcileGroup(mls, GROUP, log)).toBe(false);
    expect(mls.sendHistoryRequest).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    // Not deferred: "ask later" is wrong for this one too. The Welcome raises its own trigger.
    expect(deferredGroups()).not.toContain(GROUP);
    expect(log.mock.calls.map((c) => String(c[0])).join(' | ')).toContain('has no leaf in it');
  });

  // THE CONTROL. The same call with a leaf must probe, or the assertion above would also pass for a
  // service stub that never answers, a group that looks like a distribution one, or a probe that
  // was never installed - none of which is the fact being tested.
  it('probes the same group once this device does hold a leaf', async () => {
    const mls = service();
    mls.isGroupActive.mockResolvedValue(true);

    expect(await reconcileGroup(mls, GROUP, log)).toBe(true);
    expect(probe).toHaveBeenCalledWith(GROUP, { incomplete: false });
  });

  // A THROW IS NOT A `false`, AND THE TWO CAUSES IT CONFLATES - the client is not loaded, the group
  // is not held at all - are both "the local store cannot answer". Asking the network what the
  // local store cannot answer is exactly right, so the pass proceeds rather than skipping.
  it('asks anyway when the membership read throws, and says that it could not read it', async () => {
    const mls = service();
    mls.isGroupActive.mockRejectedValue(new Error('[MLS] WASM client not ready'));

    expect(await reconcileGroup(mls, GROUP, log)).toBe(true);
    expect(probe).toHaveBeenCalledWith(GROUP, { incomplete: false });
    const said = log.mock.calls.map((c) => String(c[0])).join(' | ');
    expect(said).toContain("could not read this device's membership");
    expect(said).toContain('asking anyway');
  });

  // The membership question is asked AFTER the distribution one and before anything leaves, so a
  // distribution group is refused without a membership read at all - it is the cheaper fact and it
  // is the one that must not reach the conversation pipeline.
  it('refuses a distribution group without reading membership at all', async () => {
    const mls = service({}, vi.fn().mockResolvedValue(undefined), [GROUP]);

    expect(await reconcileGroup(mls, GROUP, log)).toBe(false);
    expect(mls.isGroupActive).not.toHaveBeenCalled();
  });

  it('elects a responder FIRST, then sends the probe', async () => {
    // Order, not just presence: a state key sent before the election is an MLS frame every member
    // of the group decrypts, for an exchange that may never have started.
    const order: string[] = [];
    const mls = service();
    mls.sendHistoryRequest.mockImplementation(async () => {
      order.push('elect');
      return {};
    });
    probe.mockImplementation(async () => {
      order.push('probe');
      return true;
    });

    expect(await reconcileGroup(mls, GROUP, log)).toBe(true);
    expect(order).toEqual(['elect', 'probe']);
    expect(probe).toHaveBeenCalledWith(GROUP, { incomplete: false });
  });

  it('sends NO probe when the server elected nobody, and remembers only that', async () => {
    const mls = service({ noPeerOnline: true });

    expect(await reconcileGroup(mls, GROUP, log)).toBe(false);
    expect(probe).not.toHaveBeenCalled();
    expect(deferredGroups()).toEqual([GROUP]);
  });

  it('sends NO probe and defers NOTHING when the server refused the ask on membership', async () => {
    // A refusal elected nobody. Read as an election (a non-2xx was "no answer", `noPeerOnline:
    // false`, until 2026-11-01) it sent a probe nobody waits for; read as "nobody online" it would
    // wait for a peer edge that cannot change a refusal.
    const lines: string[] = [];
    const mls = service({ noPeerOnline: false, excludedOnline: 0, refused: 'not_a_member' });

    expect(await reconcileGroup(mls, GROUP, (m: string) => lines.push(m))).toBe(false);
    expect(probe).not.toHaveBeenCalled();
    expect(deferredGroups()).toEqual([]);
    expect(lines.join(' | ')).toContain('refused the history ask');
    // And nothing is coalesced: the next edge is free to ask.
    expect(await reconcileGroup(service(), GROUP, log)).toBe(true);
  });

  it('records NOTHING when the election never left the device', async () => {
    // Offline, DNS, TLS, a 502 from the proxy. None of them is an answer about anybody else, so
    // none of them may be stored as one - the old marker was written on exactly this path and then
    // outlived the outage by 30 days.
    const mls = service(new Error('Failed to fetch'));

    expect(await reconcileGroup(mls, GROUP, log)).toBe(false);
    expect(deferredGroups()).toEqual([]);
    // And nothing is coalesced either: the next edge must be free to ask.
    expect(await reconcileGroup(service(), GROUP, log)).toBe(true);
  });

  it('clears the awaiting-responder note as soon as an ask actually goes out', async () => {
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    expect(deferredGroups()).toEqual([GROUP]);

    await reconcileGroup(service(), GROUP, log, Date.now() + 60_000);
    expect(deferredGroups()).toEqual([]);
  });

  it('DEFERS rather than drops when no probe sender is registered yet, and SAYS so', async () => {
    // THE ASK IS THE ONLY TRACE OF THE GAP. The caller that raises this trigger - an MLS frame that
    // can never be decrypted - acks that frame in the same breath, so the server deletes it and no
    // later edge can raise the trigger again. Dropping the ask here left a production DM
    // permanently short of the messages it had lost.
    setHistoryProbeSender(null);
    const mls = service();

    expect(await reconcileGroup(mls, GROUP, log)).toBe(false);
    expect(mls.sendHistoryRequest).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('no probe sender'));
    expect(deferredReconciliations()).toEqual([[GROUP, 'no-probe-sender']]);
  });

  it('asks the moment a probe sender arrives, for the group deferred without one', async () => {
    // The discharge the session owes: installing the sender is the edge, and this pass is what
    // turns it into the ask that was deferred.
    setHistoryProbeSender(null);
    await reconcileGroup(service(), GROUP, log);
    setHistoryProbeSender(probe);

    await retryDeferredReconciliations(service(), [GROUP], log);

    expect(probe).toHaveBeenCalledWith(GROUP, { incomplete: false });
    expect(deferredGroups()).toEqual([]);
  });

  it('records which deferrals a returning PEER can lift, and which only a sender can', async () => {
    setHistoryProbeSender(null);
    await reconcileGroup(service(), GROUP, log);
    setHistoryProbeSender(probe);
    await reconcileGroup(service({ noPeerOnline: true }), 'other-group', log);

    expect(deferredReconciliations()).toEqual([
      [GROUP, 'no-probe-sender'], // waiting for a sender, which presence cannot install
      ['other-group', 'no-peer-online'],
    ]);
  });

  it('stays deferred while the sender is still missing, so a later edge still finds it', async () => {
    setHistoryProbeSender(null);
    await reconcileGroup(service(), GROUP, log);

    await retryDeferredReconciliations(service(), [GROUP], log);

    expect(deferredReconciliations()).toEqual([[GROUP, 'no-probe-sender']]);
  });

  it('keeps the group deferred when the election answered but the probe never left', async () => {
    // The note used to be cleared on the election, which asks nobody anything: a group whose probe
    // then failed to encrypt was recorded as attended to and never retried.
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    probe.mockResolvedValueOnce(false);

    expect(await reconcileGroup(service(), GROUP, log, Date.now() + 60_000)).toBe(false);
    expect(deferredGroups()).toEqual([GROUP]);
  });

  describe('escalating past a responder that answers nothing', () => {
    /**
     * THE FIFTH TRIGGER. The server elects a RANDOM online member so a retry can rotate past a peer
     * that is online but frozen; measured 2026-09-05, there was no retry to rotate. A device holding a
     * frame it cannot read knows its store is incomplete without asking anybody, so an ask in flight
     * that reached a silent member is something to argue with rather than defer to.
     */
    /** A service that elects each of `targets` in turn, as the server's randomisation would. */
    function rotating(targets: string[]) {
      let i = 0;
      return {
        sendHistoryRequest: vi.fn().mockImplementation(async () => ({
          target: targets[Math.min(i++, targets.length - 1)],
        })),
        waitForMessageQueueIdle: vi.fn().mockResolvedValue(undefined),
        isDistributionGroup: vi.fn(() => false),
      } as unknown as Parameters<typeof reconcileGroup>[0] & {
        sendHistoryRequest: ReturnType<typeof vi.fn>;
      };
    }

    it('elects somebody else, excluding the member the ask in flight reached', async () => {
      const mls = rotating(['u:phone', 'u:w1']);
      const now = Date.now();
      expect(await reconcileGroup(mls, GROUP, log, now)).toBe(true);

      expect(await escalateReconciliation(mls, GROUP, log, now + 6_000)).toBe(true);

      expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(2);
      expect(mls.sendHistoryRequest.mock.calls[1][1]).toEqual({ exclude: ['u:phone'] });
    });

    it('adds ONE member per step, and the set only grows', async () => {
      const mls = rotating(['u:phone', 'u:w1', 'u:w2']);
      const now = Date.now();
      await reconcileGroup(mls, GROUP, log, now);
      await escalateReconciliation(mls, GROUP, log, now + 6_000);

      expect(await escalateReconciliation(mls, GROUP, log, now + 7_000)).toBe(true);

      expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(3);
      expect(mls.sendHistoryRequest.mock.calls[2][1]).toEqual({ exclude: ['u:phone', 'u:w1'] });
    });

    it('stops loudly against a server that ignores the exclusion, and does not walk on it', async () => {
      // The one shape that would not terminate: a step that re-draws a member already in the set adds
      // nothing, so the walk stops there rather than looping politely. The guard predates this trigger
      // and is what bounds it - the walk never gets a second member to exclude.
      const mls = rotating(['u:phone']);
      const now = Date.now();
      await reconcileGroup(mls, GROUP, log, now);

      expect(await escalateReconciliation(mls, GROUP, log, now + 6_000)).toBe(false);

      expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(2);
      expect(log.mock.calls.flat().join(' ')).toContain('which we asked it to skip');
    });

    it('ends on the proof the SERVER delivers when every reachable member has been asked', async () => {
      const mls = service({ noPeerOnline: true, excludedOnline: 2 });
      const now = Date.now();
      await reconcileGroup(mls, GROUP, log, now);

      // No ask is in flight - `no_peer_online` released the window - so this is an ordinary first ask.
      expect(await escalateReconciliation(mls, GROUP, log, now + 1_000)).toBe(false);
      expect(log.mock.calls.flat().join(' ')).toContain('every reachable member');
    });

    it('is an ordinary ask when nothing is in flight', async () => {
      const mls = service({ target: 'u:w1' });

      expect(await escalateReconciliation(mls, GROUP, log, Date.now())).toBe(true);

      expect(mls.sendHistoryRequest).toHaveBeenCalledWith(GROUP, { exclude: [] });
    });

    it('waits rather than duplicating when the election has not named anybody yet', async () => {
      // The election answered without a target - nobody is holding this ask, so escalating past it
      // would only be the duplicate the coalescing window exists to remove.
      const mls = service({});
      const now = Date.now();
      await reconcileGroup(mls, GROUP, log, now);

      expect(await escalateReconciliation(mls, GROUP, log, now + 6_000)).toBe(false);
      expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(1);
    });

    it('starts a FRESH walk on the next ordinary ask - a member may have woken up', async () => {
      const mls = service({ target: 'u:phone' });
      const now = Date.now();
      await reconcileGroup(mls, GROUP, log, now);
      await escalateReconciliation(mls, GROUP, log, now + 6_000);

      // Past the window: an ordinary trigger, which begins again from the whole membership.
      await reconcileGroup(mls, GROUP, log, now + 61_000);

      expect(mls.sendHistoryRequest).toHaveBeenLastCalledWith(GROUP, { exclude: [] });
    });

    it('forgets the walk with the conversation', async () => {
      const mls = service({ target: 'u:phone' });
      const now = Date.now();
      await reconcileGroup(mls, GROUP, log, now);
      await escalateReconciliation(mls, GROUP, log, now + 6_000);
      forgetGroupReconciliation(GROUP);

      await reconcileGroup(mls, GROUP, log, now + 7_000);

      expect(mls.sendHistoryRequest).toHaveBeenLastCalledWith(GROUP, { exclude: [] });
    });
  });

  describe('coalescing', () => {
    it('collapses a burst of triggers on one group into a single ask', async () => {
      // The case that produced it: a replay failing to decrypt forty frames of one conversation
      // raises forty edges for one difference.
      const mls = service();
      const now = Date.now();
      expect(await reconcileGroup(mls, GROUP, log, now)).toBe(true);
      expect(await reconcileGroup(mls, GROUP, log, now + 1)).toBe(false);
      expect(await reconcileGroup(mls, GROUP, log, now + 29_000)).toBe(false);

      expect(probe).toHaveBeenCalledTimes(1);
      // The second and third never even reached the server.
      expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(1);
    });

    it('SAYS it coalesced - a silent decline made the caller a liar', async () => {
      // `history.ts` prints "holds N frame(s) it can never read - reconciling" and then calls this.
      // When the swallow was silent, that line claimed a repair that never happened - which is how
      // the P1 of 2026-09-05 read as a product that never retries rather than as a trigger swallowed
      // six seconds after the join it duplicated.
      const mls = service();
      const now = Date.now();
      await reconcileGroup(mls, GROUP, log, now);
      log.mockClear();

      expect(await reconcileGroup(mls, GROUP, log, now + 1)).toBe(false);

      expect(log.mock.calls.flat().join(' ')).toContain('not asking again');
    });

    it('coalesces PER GROUP - a burst on one says nothing about another', async () => {
      const mls = service();
      const now = Date.now();
      await reconcileGroup(mls, GROUP, log, now);

      expect(await reconcileGroup(mls, OTHER, log, now + 1)).toBe(true);
    });

    it('lets the window lapse rather than scheduling anything', async () => {
      // Nothing here fires on its own: the window only decides whether the NEXT edge is a duplicate.
      const mls = service();
      const now = Date.now();
      await reconcileGroup(mls, GROUP, log, now);

      expect(await reconcileGroup(mls, GROUP, log, now + 30_001)).toBe(true);
      expect(probe).toHaveBeenCalledTimes(2);
    });

    it('re-opens the window when the election went out but the probe did not', async () => {
      // The responder is now waiting for a state key that will never arrive. Leaving the group
      // coalesced would make the next edge decline to ask for another 30 s.
      probe.mockResolvedValueOnce(false);
      const mls = service();
      const now = Date.now();

      expect(await reconcileGroup(mls, GROUP, log, now)).toBe(false);
      expect(await reconcileGroup(mls, GROUP, log, now + 1)).toBe(true);
    });

    it('treats a THROWN probe the same way, and logs it', async () => {
      probe.mockRejectedValueOnce(new Error('mls encrypt failed'));
      const mls = service();
      const now = Date.now();

      expect(await reconcileGroup(mls, GROUP, log, now)).toBe(false);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('probe failed'));
      expect(await reconcileGroup(mls, GROUP, log, now + 1)).toBe(true);
    });
  });
});

describe('the mailbox barrier', () => {
  /** A `waitForMessageQueueIdle` that stays pending until the test opens it. */
  function gate() {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { wait: vi.fn().mockReturnValue(opened), open };
  }

  /** Drains the microtask queue, which is all these cases ever wait on. */
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  it('elects nobody and probes nobody until the inbound queue is idle', async () => {
    const gateway = gate();
    const mls = service({}, gateway.wait);

    const run = reconcileGroup(mls, GROUP, log);
    await flush();
    // The whole point: the election is a round trip that commits a peer to wait for our probe, and
    // the probe states what we hold. Neither may leave over a store the drain is still writing.
    expect(mls.sendHistoryRequest).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();

    gateway.open();
    await expect(run).resolves.toBe(true);
    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('coalesces a burst raised DURING the drain into one ask - the reservation precedes the barrier', async () => {
    const gateway = gate();
    const mls = service({}, gateway.wait);

    // Forty failing frames of one group raise forty edges. Reserving the window only after the
    // barrier would park all of them, and then ask forty times when the queue went idle.
    const runs = [
      reconcileGroup(mls, GROUP, log),
      reconcileGroup(mls, GROUP, log),
      reconcileGroup(mls, GROUP, log),
    ];
    gateway.open();

    expect(await Promise.all(runs)).toEqual([true, false, false]);
    expect(mls.waitForMessageQueueIdle).toHaveBeenCalledTimes(1);
    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(1);
  });

  /**
   * THE SECOND ARGUMENT IS NOT THE GROUP BEING RECONCILED, AND THAT COST A REAL GUARANTEE.
   *
   * `waitForMessageQueueIdle(caller, catchUpGroupId)` asks which group's catch-up session the
   * caller is INSIDE - the barrier refuses that one, because the drain would need the mutex that
   * session holds for its whole life. This call site passed the group it was reconciling, which is
   * never that: `createDecryptSession` is the only opener of a session, `history.ts` its only
   * caller, and it reaches `reconcileGroup` from a `finally` that has already awaited
   * `session.finish()`.
   *
   * So the group name only ever matched a CONCURRENT session, which the barrier then reported as
   * an unresolvable deadlock and SKIPPED - dropping the ordering guarantee this call exists to take
   * and sending the ask against a mailbox that had never been emptied. Measured by GRP-7 on
   * 2026-08-23, with `[HISTORY_STATE] holds something different` in the same report.
   *
   * Pinned on the ARGUMENT rather than on an observable effect because that is where the defect
   * lives: every consequence of it is inside `BaseMlsService`, which has its own tests for both
   * branches, and this is the only place that can state which branch this caller is entitled to.
   */
  it('tells the barrier it is inside no catch-up session, because it never is', async () => {
    const mls = service();

    await reconcileGroup(mls, GROUP, log);

    expect(mls.waitForMessageQueueIdle).toHaveBeenCalledWith('history ask', null);
  });

  it('holds an ANSWER until the queue is idle, and never blocks the drain it was raised from', async () => {
    const gateway = gate();
    const answer = vi.fn().mockResolvedValue(undefined);

    // Returns at once, with the leg still pending: every responder leg runs inside the pipeline, so
    // awaiting the queue from there would be the drain waiting on itself. The returned promise is
    // the leg's END, for a caller outside the drain that must know it.
    let ended = false;
    const leg = answerAfterMailboxDrained(
      { waitForGroupQueueIdle: gateway.wait } as never,
      GROUP,
      answer
    );
    void leg.then(() => (ended = true));
    // THE GROUP IT WAITS FOR, not the whole account: this leg describes ONE conversation, and a
    // device rejoining twenty-nine of them reached whole-mailbox idle 189 s after it was asked.
    expect(gateway.wait).toHaveBeenCalledWith('history answer', GROUP);
    await flush();
    expect(answer).not.toHaveBeenCalled();

    expect(ended).toBe(false);

    gateway.open();
    await leg;
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it('runs no answer when the service ended before the group went idle, says so, and the leg ends', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const answer = vi.fn().mockResolvedValue(undefined);
    await answerAfterMailboxDrained(
      {
        waitForGroupQueueIdle: vi.fn().mockRejectedValue(new GroupDrainAbandonedError(GROUP)),
      } as never,
      GROUP,
      answer
    );
    expect(answer).not.toHaveBeenCalled();
    expect(info.mock.calls.map((c) => String(c[0])).join(' | ')).toMatch(
      /GroupDrainAbandonedError/
    );
    info.mockRestore();
  });

  it('still answers when the barrier itself rejects - a broken queue must not silence a peer', async () => {
    const answer = vi.fn().mockResolvedValue(undefined);
    answerAfterMailboxDrained(
      { waitForGroupQueueIdle: vi.fn().mockRejectedValue(new Error('scheduler gone')) } as never,
      GROUP,
      answer
    );
    await flush();
    expect(answer).toHaveBeenCalledTimes(1);
  });
});

describe('reconcileAllGroups', () => {
  it('asks every local group - unconditionally, with no stored evidence to justify it', async () => {
    const mls = service();
    await reconcileAllGroups(mls, [GROUP, OTHER, 'g3'], log);

    expect(probe.mock.calls.map(([g]) => g)).toEqual([GROUP, OTHER, 'g3']);
  });

  it('carries on past a group whose election fails', async () => {
    const mls = service();
    mls.sendHistoryRequest.mockRejectedValueOnce(new Error('boom'));

    await reconcileAllGroups(mls, [GROUP, OTHER], log);
    expect(probe).toHaveBeenCalledWith(OTHER, { incomplete: false });
  });

  it('reports how many asks went out', async () => {
    // A correct mechanism with no report is found by hand, a day late.
    const mls = service();
    mls.sendHistoryRequest.mockResolvedValueOnce({ noPeerOnline: true });

    await reconcileAllGroups(mls, [GROUP, OTHER], log);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1/2 group(s) asked'));
  });

  it('counts the groups nobody was online for in the pass line, with no line per group', async () => {
    // Measured on a device, 2026-11-27: 714 identical lines in one session, one per group per pass.
    const mls = service({ noPeerOnline: true });
    await reconcileAllGroups(mls, ['g1', 'g2', 'g3'], log);

    const said = log.mock.calls.map(([m]) => String(m));
    expect(said.filter((m) => m.includes('no member online for'))).toEqual([]);
    expect(said.some((m) => m.includes('0/3 group(s) asked, 3 with no member online'))).toBe(true);
    // Still deferred: the peer-online edge asks them when one returns.
    const retried = service();
    await retryDeferredReconciliations(retried, ['g1', 'g2', 'g3'], log);
    expect(retried.sendHistoryRequest).toHaveBeenCalledTimes(3);
  });

  it('stops asking when told to, leaves the rest owed, and says why once', async () => {
    // A pass of 157 groups kept asking 12 s after the app was paused (2026-11-27): the elections then
    // failed in transport and were reported as the server being unreachable.
    const mls = service();
    // The app leaves the screen after the first group was let through.
    let reads = 0;
    const stopReason = vi.fn(() => (++reads > 1 ? 'the app went to the background' : null));

    const result = await reconcileAllGroups(mls, ['a', 'b', 'c', 'd'], log, stopReason);

    expect(result.complete).toBe(false);
    expect(result.asked).toHaveLength(1);
    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(1);
    const said = log.mock.calls.map(([m]) => String(m));
    expect(
      said.filter((m) => m.includes('pass stopped, the app went to the background'))
    ).toHaveLength(1);
  });

  it('says ONE pass line, and a stopped pass is never also complete', async () => {
    let reads = 0;
    await reconcileAllGroups(service(), ['a', 'b', 'c'], log, () =>
      ++reads > 1 ? 'offline or server unreachable' : null
    );
    const said = log.mock.calls
      .map(([m]) => String(m))
      .filter((m) => m.includes('reconciliation pass'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('pass stopped, offline or server unreachable');
  });

  it('does not count a stale deferral as "no member online" for a group skipped this time', async () => {
    // The group was deferred by an earlier call; this pass skips it (no leaf), so it is not one that
    // found nobody online NOW.
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    log.mockClear();
    const mls = service();
    mls.isGroupActive.mockResolvedValue(false);
    await reconcileAllGroups(mls, [GROUP], log);
    expect(log.mock.calls.map(([m]) => String(m)).join(' | ')).not.toContain(
      'with no member online'
    );
  });

  it('is not complete when an election never left the device', async () => {
    const result = await reconcileAllGroups(
      service(new Error('Failed to fetch')),
      [GROUP, OTHER],
      log
    );
    expect(result.complete).toBe(false);
    expect(result.asked).toEqual([]);
    expect(log.mock.calls.map(([m]) => String(m)).join(' | ')).toContain(
      '2 whose election never left the device'
    );
  });

  it('names the groups whose election never left the device', async () => {
    const result = await reconcileAllGroups(service(new Error('Failed to fetch')), [GROUP], log);
    expect(result.unreachable).toEqual([GROUP]);
  });

  it('is NOT complete when a group was left to another trigger inside the coalescing window', async () => {
    // Its ask belongs to that trigger: had it failed in transport, this pass would never know, so
    // counting the group covered would hide the failure.
    const mls = service();
    await reconcileGroup(mls, GROUP, log, Date.now());
    const result = await reconcileAllGroups(mls, [GROUP, OTHER], log);
    expect(result.coalesced).toBe(1);
    expect(result.asked).toEqual([OTHER]);
    expect(result.complete).toBe(false);
  });

  it('is complete when nothing told it to stop', async () => {
    const result = await reconcileAllGroups(service(), [GROUP, OTHER], log, () => null);
    expect(result).toEqual({
      asked: [GROUP, OTHER],
      complete: true,
      stopped: null,
      unreachable: [],
      threw: 0,
      coalesced: 0,
    });
  });

  it('runs the elections concurrently rather than one round trip after another', async () => {
    // THE POINT OF THE PASS BEING CONCURRENT AT ALL. Nine sequential elections were measured at
    // 4.35 s on a device - ~480 ms of HTTP round trip each, taking no lock and serialised for no
    // reason - and the inbound drain that overlapped them inherited the whole duration. What is
    // asserted is the property, not a duration: several elections are in flight at the same time.
    const mls = service();
    let inFlight = 0;
    let peak = 0;
    mls.sendHistoryRequest.mockImplementation(async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await flushMacrotask();
      inFlight--;
      return {};
    });

    await reconcileAllGroups(mls, ['a', 'b', 'c', 'd'], log);
    expect(peak).toBeGreaterThan(1);
  });

  it('never opens more elections at once than the bound allows', async () => {
    // The bound is the half that keeps this safe on a phone: a device in fifty conversations must
    // not open fifty requests on the radio the instant it reconnects.
    const mls = service();
    let inFlight = 0;
    let peak = 0;
    mls.sendHistoryRequest.mockImplementation(async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await flushMacrotask();
      inFlight--;
      return {};
    });

    await reconcileAllGroups(
      mls,
      Array.from({ length: 40 }, (_, i) => `g${i}`),
      log
    );
    expect(peak).toBeLessThanOrEqual(6);
  });

  it('reports groups already asked inside the window as ONE count, not one line each', async () => {
    const mls = service();
    const groups = Array.from({ length: 12 }, (_, i) => `g${i}`);
    await reconcileAllGroups(mls, groups, log);
    log.mockClear();
    probe.mockClear();

    await reconcileAllGroups(mls, groups, log);

    expect(probe).not.toHaveBeenCalled();
    expect(log.mock.calls.filter(([m]) => /asked \d+s ago at most/.test(String(m)))).toHaveLength(
      0
    );
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('0/12 group(s) asked, 12 already asked')
    );
  });

  it('says so even when there is nothing to ask', async () => {
    await reconcileAllGroups(service(), [], log);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('0/0 group(s) asked'));
  });
});

describe('retryDeferredReconciliations', () => {
  it('retries ONLY the groups that found nobody, never the ones already compared', async () => {
    // A presence edge is frequent. Re-asking every group on each one would put this mechanism back
    // where the sweep it replaces was: traffic on a trigger that means nothing about the groups.
    const mls = service();
    await reconcileGroup(mls, OTHER, log); // asked, and answered
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log); // nobody online
    probe.mockClear();

    await retryDeferredReconciliations(service(), [GROUP, OTHER], log);

    expect(probe.mock.calls.map(([g]) => g)).toEqual([GROUP]);
  });

  it('does nothing when no group is waiting', async () => {
    const mls = service();
    await retryDeferredReconciliations(mls, [GROUP, OTHER], log);

    expect(mls.sendHistoryRequest).not.toHaveBeenCalled();
  });

  it('drops a waiting group this device no longer holds', async () => {
    // Left in the group, or the conversation purged, while the peers were offline. There is nothing
    // to reconcile it against, and re-electing would ask the server about a group we are not in.
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    const mls = service();

    await retryDeferredReconciliations(mls, [OTHER], log);

    expect(mls.sendHistoryRequest).not.toHaveBeenCalled();
    expect(deferredGroups()).toEqual([]);
  });
});

/**
 * A GROUP WAITING FOR A PEER WAITS ON ITS OWN TREE (owner web log `1.8.3`, 2026-11-27/28): the
 * session's presence edge retried every waiting group for whoever it watched - 57 edges, 114 `no
 * member online` - and woke nothing for a member nobody watched. Each group now arms one wait, over
 * its own members, and a live frame of our own other device wakes it too.
 */
describe('the wait for a member of the group', () => {
  afterEach(() => setPeerWaitArmer(null));

  /** An armer whose waits are fired by hand, recording what each was armed over. */
  function manualArmer(ownDevices: string[] = []) {
    const armed = new Map<string, () => void>();
    const cancels = new Map<string, Mock>();
    const armer = vi.fn(async (groupId: string, retry: () => void) => {
      armed.set(groupId, retry);
      const cancel = vi.fn();
      cancels.set(groupId, cancel);
      return { cancel, ownDevices: new Set(ownDevices) };
    });
    setPeerWaitArmer(armer);
    return { armer, fire: (groupId: string) => armed.get(groupId)?.(), cancels };
  }

  it('arms ONE wait per group, however many times it is deferred', async () => {
    const { armer } = manualArmer();
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    await flushMacrotask();

    expect(armer).toHaveBeenCalledTimes(1);
    expect(groupsWaitingForAMember()).toEqual([GROUP]);
  });

  it('asks exactly that group again when one of its members comes back', async () => {
    const { fire } = manualArmer();
    const mls = service({ noPeerOnline: true });
    await reconcileGroup(mls, GROUP, log);
    await reconcileGroup(mls, OTHER, log);
    await flushMacrotask();
    probe.mockClear();
    mls.sendHistoryRequest.mockResolvedValue({}); // the member is back: the server elects it

    fire(GROUP);
    await flushMacrotask();

    expect(probe.mock.calls.map(([g]) => g)).toEqual([GROUP]);
    expect(deferredGroups()).toEqual([OTHER]);
  });

  it('is woken by a live frame of our own other device on the tree, never by another device', async () => {
    manualArmer(['me:phone']);
    const mls = service({ noPeerOnline: true });
    await reconcileGroup(mls, GROUP, log);
    await flushMacrotask();
    probe.mockClear();
    mls.sendHistoryRequest.mockResolvedValue({});

    noteOwnDeviceLive('me:laptop');
    await flushMacrotask();
    expect(probe).not.toHaveBeenCalled();

    noteOwnDeviceLive('me:phone');
    await flushMacrotask();
    expect(probe.mock.calls.map(([g]) => g)).toEqual([GROUP]);
  });

  it('keeps the group deferred when its wait cannot be armed (a failed tree read)', async () => {
    setPeerWaitArmer(vi.fn().mockRejectedValue(new Error('engine busy')));
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    await flushMacrotask();

    expect(deferredGroups()).toEqual([GROUP]);
    expect(groupsWaitingForAMember()).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('could not be armed'));
  });

  it('cancels the wait of a group that is forgotten', async () => {
    const { cancels } = manualArmer();
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    await flushMacrotask();

    forgetGroupReconciliation(GROUP);

    expect(cancels.get(GROUP)).toHaveBeenCalled();
    expect(groupsWaitingForAMember()).toEqual([]);
  });

  it('cancels every wait on teardown, which releases its presence hold', async () => {
    const { cancels } = manualArmer();
    const mls = service({ noPeerOnline: true });
    await reconcileGroup(mls, GROUP, log);
    await reconcileGroup(mls, OTHER, log);
    await flushMacrotask();

    setPeerWaitArmer(null);

    expect(cancels.get(GROUP)).toHaveBeenCalledOnce();
    expect(cancels.get(OTHER)).toHaveBeenCalledOnce();
    expect(groupsWaitingForAMember()).toEqual([]);
  });

  it('cancels a wait armed across a teardown, and keeps the one the next session armed', async () => {
    // The first session's armer is still reading the tree when the session ends and a new one
    // defers the group again: the late resolve must not take the new session's slot.
    let resolveFirst!: (wait: { cancel: () => void; ownDevices: Set<string> }) => void;
    setPeerWaitArmer(() => new Promise((resolve) => (resolveFirst = resolve)));
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    setPeerWaitArmer(null);
    const { fire, cancels } = manualArmer();
    const mls = service({ noPeerOnline: true });
    await reconcileGroup(mls, GROUP, log);
    await flushMacrotask();

    const lateCancel = vi.fn();
    resolveFirst({ cancel: lateCancel, ownDevices: new Set() });
    await flushMacrotask();

    expect(lateCancel).toHaveBeenCalledOnce();
    expect(cancels.get(GROUP)).not.toHaveBeenCalled();
    expect(groupsWaitingForAMember()).toEqual([GROUP]);
    probe.mockClear();
    mls.sendHistoryRequest.mockResolvedValue({});
    fire(GROUP);
    await flushMacrotask();
    expect(probe.mock.calls.map(([g]) => g)).toEqual([GROUP]);
  });
});

describe('forgetting', () => {
  it('forgetGroupReconciliation drops both notes for one conversation, and only that one', async () => {
    // State describing a conversation may not outlive one - three separate pieces of it once did,
    // one of them user-visible.
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    await reconcileGroup(service({ noPeerOnline: true }), OTHER, log);

    forgetGroupReconciliation(GROUP);

    expect(deferredGroups()).toEqual([OTHER]);
    // The coalescing note is gone too, so a group re-created under the same id may ask at once.
    const now = Date.now();
    await reconcileGroup(service(), GROUP, log, now);
    forgetGroupReconciliation(GROUP);
    expect(await reconcileGroup(service(), GROUP, log, now + 1)).toBe(true);
  });

  it('forgetGroupReconciliation says it ran, and what the conversation held', async () => {
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    vi.mocked(appendLog).mockClear();

    forgetGroupReconciliation(GROUP);

    expect(appendLog).toHaveBeenCalledTimes(1);
    expect(vi.mocked(appendLog).mock.calls[0][0]).toMatch(
      /\[HISTORY_RECONCILE\] forgetting g1.*deferred=/
    );
  });

  it('resetHistoryReconciliation drops everything, for logout', async () => {
    await reconcileGroup(service({ noPeerOnline: true }), GROUP, log);
    const now = Date.now();
    await reconcileGroup(service(), OTHER, log, now);

    resetHistoryReconciliation();

    expect(deferredGroups()).toEqual([]);
    expect(await reconcileGroup(service(), OTHER, log, now + 1)).toBe(true);
  });
});

/**
 * WHEN A CONNECTION IS WORTH A SWEEP AT ALL.
 *
 * The sweep used to be unconditional and that was its entire cost: nine groups probed on every
 * connection, on a server carrying no other traffic, announced to the user as an arriving backlog.
 * These cases pin the one question it is allowed to ask - "could the server have dropped something
 * for me" - and, just as importantly, the answers that must NOT provoke one.
 */
describe('the open sweep record', () => {
  const USER = 'user-os';
  const DEVICE = 'device-os';
  const NOW = 1_700_000_000_000;
  const RETENTION = 90 * 86_400_000;

  beforeEach(() => {
    resetConnectionRecord(USER, DEVICE);
    closeOpenSweep(USER, DEVICE);
  });

  it('holds the groups asked, for the generation it was owed for', () => {
    noteConnection(USER, DEVICE, NOW - 1000, 's');
    noteOpenSweepProgress(USER, DEVICE, 's', ['g1', 'g2'], [], NOW);
    expect([...groupsAskedInOpenSweep(USER, DEVICE, 's', NOW + 1)].sort()).toEqual(['g1', 'g2']);
  });

  it('is ignored once another connection was recorded: that is another generation', () => {
    noteConnection(USER, DEVICE, NOW - 1000, 's');
    noteOpenSweepProgress(USER, DEVICE, 's', ['g1'], [], NOW);
    noteConnection(USER, DEVICE, NOW + 5, 's');
    expect(groupsAskedInOpenSweep(USER, DEVICE, 's', NOW + 10).size).toBe(0);
  });

  it('is ignored when it is older than what the server keeps', () => {
    noteConnection(USER, DEVICE, NOW - 1000, 's');
    noteOpenSweepProgress(USER, DEVICE, 's', ['g1'], [], NOW);
    expect(groupsAskedInOpenSweep(USER, DEVICE, 's', NOW + RETENTION).size).toBe(0);
    expect(groupsAskedInOpenSweep(USER, DEVICE, 's', NOW + RETENTION - 1).size).toBe(1);
  });

  it('is ignored for another store', () => {
    noteConnection(USER, DEVICE, NOW - 1000, 's');
    noteOpenSweepProgress(USER, DEVICE, 's', ['g1'], [], NOW);
    expect(groupsAskedInOpenSweep(USER, DEVICE, 'other', NOW + 1).size).toBe(0);
  });

  it('names a group whose attempts are exhausted, and only when it kept failing', () => {
    noteConnection(USER, DEVICE, NOW - 1000, 's');
    const attempt = (i: number) =>
      noteOpenSweepProgress(USER, DEVICE, 's', ['g1'], ['stuck'], NOW + i);
    expect(attempt(1)).toEqual([]);
    expect(attempt(2)).toEqual([]);
    expect(attempt(3)).toEqual(['stuck']);
  });

  it('forgets the attempts of a group that was asked in the end', () => {
    noteConnection(USER, DEVICE, NOW - 1000, 's');
    noteOpenSweepProgress(USER, DEVICE, 's', [], ['flaky'], NOW);
    noteOpenSweepProgress(USER, DEVICE, 's', [], ['flaky'], NOW + 1);
    noteOpenSweepProgress(USER, DEVICE, 's', ['flaky'], [], NOW + 2);
    expect(noteOpenSweepProgress(USER, DEVICE, 's', [], ['flaky'], NOW + 3)).toEqual([]);
  });
});

describe('connectionSweepDecision', () => {
  const USER = 'user-a';
  const DEVICE = 'device-1';
  const DAY = 86_400_000;
  const NOW = 1_700_000_000_000;

  beforeEach(() => resetConnectionRecord(USER, DEVICE));

  it('sweeps when nothing was ever recorded - a new or restored store holds nothing to trust', () => {
    const { sweep, reason } = connectionSweepDecision(USER, DEVICE, NOW);
    expect(sweep).toBe(true);
    expect(reason).toContain('new or restored');
  });

  it('does NOT sweep for a device that connected yesterday - the server still holds everything', () => {
    noteConnection(USER, DEVICE, NOW - DAY);
    expect(connectionSweepDecision(USER, DEVICE, NOW).sweep).toBe(false);
  });

  it('does NOT sweep just below the retention window', () => {
    noteConnection(USER, DEVICE, NOW - 89 * DAY);
    expect(connectionSweepDecision(USER, DEVICE, NOW).sweep).toBe(false);
  });

  it('sweeps once the absence reaches what the server keeps', () => {
    noteConnection(USER, DEVICE, NOW - 90 * DAY);
    const { sweep, reason } = connectionSweepDecision(USER, DEVICE, NOW);
    expect(sweep).toBe(true);
    expect(reason).toContain('past what the server keeps');
  });

  it('sweeps when the record sits in the future - a backwards clock makes the age unusable', () => {
    noteConnection(USER, DEVICE, NOW + DAY);
    expect(connectionSweepDecision(USER, DEVICE, NOW).sweep).toBe(true);
  });

  it('keeps one record per device, so a second device does not inherit the first ones answer', () => {
    noteConnection(USER, DEVICE, NOW - DAY);
    expect(connectionSweepDecision(USER, DEVICE, NOW).sweep).toBe(false);
    expect(connectionSweepDecision(USER, 'device-2', NOW).sweep).toBe(true);
    resetConnectionRecord(USER, 'device-2');
  });

  it('SWEEPS when the store is not the one the last connection saw - a record is about one store', () => {
    noteConnection(USER, DEVICE, NOW - DAY, 'store-1');
    expect(connectionSweepDecision(USER, DEVICE, NOW, 'store-1').sweep).toBe(false);
    const lost = connectionSweepDecision(USER, DEVICE, NOW, 'store-2');
    expect(lost.sweep).toBe(true);
    expect(lost.reason).toContain('its rows may be gone');
    expect(connectionSweepDecision(USER, DEVICE, NOW, null).sweep).toBe(true);
  });

  it('a record from before the store was named (a bare number) is honoured by no named store', () => {
    localStorage.setItem(`history_last_connected:${USER}:${DEVICE}`, String(NOW - DAY));
    expect(connectionSweepDecision(USER, DEVICE, NOW).sweep).toBe(false);
    expect(connectionSweepDecision(USER, DEVICE, NOW, 'store-1').sweep).toBe(true);
  });

  it('keeps one record per user, so re-logging as somebody else sweeps', () => {
    noteConnection(USER, DEVICE, NOW - DAY);
    expect(connectionSweepDecision('user-b', DEVICE, NOW).sweep).toBe(true);
    resetConnectionRecord('user-b', DEVICE);
  });
});

/**
 * THE ONE-SHOT AUDIT, for damage that predates the mechanism that would have caught it.
 *
 * Every other trigger needs a live witness. A conversation damaged before the repair path worked has
 * none left - the frame that would have raised it was acked and deleted at the time - so the store
 * holds an absence, and an absence is not detectable from one side. These cases pin the property the
 * whole design rests on: the audit is discharged PER GROUP and only for groups an ask really left
 * for, so a group that could not be compared comes back alone rather than dragging the store with it.
 */
describe('the one-shot audit', () => {
  const USER = 'audit-user';
  const DEVICE = 'audit-device';
  const LOCAL = ['g-1', 'g-2', 'g-3'];

  beforeEach(() => resetAuditRecord(USER, DEVICE));

  it('owes the audit for every local group when nothing was ever recorded', () => {
    expect(groupsOwingAudit(USER, DEVICE, LOCAL)).toEqual(LOCAL);
  });

  it('stops owing it for the groups an ask really left for', () => {
    noteGroupsAudited(USER, DEVICE, ['g-1', 'g-3']);
    expect(groupsOwingAudit(USER, DEVICE, LOCAL)).toEqual(['g-2']);
  });

  it('STILL owes it for a group that was handed to the pass but never asked', () => {
    // The pass was given all three; only two probes left (the third was deferred - no peer online).
    // Recording the INPUT would lose that group for good, which is the whole point of recording the
    // OUTPUT instead.
    noteGroupsAudited(USER, DEVICE, ['g-1', 'g-2']);
    expect(groupsOwingAudit(USER, DEVICE, LOCAL)).toContain('g-3');
  });

  it('never owes it for a group that can never be audited - a distribution group', () => {
    // `reconcileGroup` returns false for a distribution group for ever, so a pass can never
    // discharge one: owing it was "auditing N group(s)" then "0/N asked" on every connection.
    const isDistribution = (id: string) => id === 'g-2';
    expect(groupsOwingAudit(USER, DEVICE, LOCAL, isDistribution)).toEqual(['g-1', 'g-3']);
    noteGroupsAudited(USER, DEVICE, ['g-1', 'g-3']);
    expect(groupsOwingAudit(USER, DEVICE, LOCAL, isDistribution)).toEqual([]);
  });

  it('accumulates across connections rather than replacing the record', () => {
    noteGroupsAudited(USER, DEVICE, ['g-1']);
    noteGroupsAudited(USER, DEVICE, ['g-2']);
    expect(groupsOwingAudit(USER, DEVICE, LOCAL)).toEqual(['g-3']);
  });

  it('writes nothing at all when no ask left, so an empty pass cannot discharge anything', () => {
    noteGroupsAudited(USER, DEVICE, []);
    expect(groupsOwingAudit(USER, DEVICE, LOCAL)).toEqual(LOCAL);
  });

  it('owes it again for a record left by an earlier generation - a bump re-runs the fleet', () => {
    noteGroupsAudited(USER, DEVICE, LOCAL);
    expect(groupsOwingAudit(USER, DEVICE, LOCAL)).toEqual([]);
    localStorage.setItem(
      `history_audit:${USER}:${DEVICE}`,
      JSON.stringify({ generation: 0, groupIds: LOCAL })
    );
    expect(groupsOwingAudit(USER, DEVICE, LOCAL)).toEqual(LOCAL);
  });

  it('GENERATION 2: every group a 1.8.1 device audited under generation 1 is owed once more', () => {
    // The heal for the v23 rebuild that lost a message table: the generation-1 record survived it.
    expect(HISTORY_AUDIT_GENERATION).toBe(2);
    localStorage.setItem(
      `history_audit:${USER}:${DEVICE}`,
      JSON.stringify({ generation: 1, groupIds: LOCAL })
    );
    expect(groupsOwingAudit(USER, DEVICE, LOCAL, () => false, 'store-1')).toEqual(LOCAL);
  });

  it('a record written against another store is no record - every group is owed again', () => {
    noteGroupsAudited(USER, DEVICE, LOCAL, 'store-1');
    expect(groupsOwingAudit(USER, DEVICE, LOCAL, () => false, 'store-1')).toEqual([]);
    expect(groupsOwingAudit(USER, DEVICE, LOCAL, () => false, 'store-2')).toEqual(LOCAL);
    // A record of another store is replaced, not added to.
    noteGroupsAudited(USER, DEVICE, ['g-1'], 'store-2');
    expect(groupsOwingAudit(USER, DEVICE, LOCAL, () => false, 'store-2')).toEqual(['g-2', 'g-3']);
    // A creation, which knows no store, adds to the record held and keeps its store.
    noteGroupsAudited(USER, DEVICE, ['g-2']);
    expect(groupsOwingAudit(USER, DEVICE, LOCAL, () => false, 'store-2')).toEqual(['g-3']);
  });

  it('owes it for everything when the record is unreadable, never silently skips', () => {
    localStorage.setItem(`history_audit:${USER}:${DEVICE}`, 'not json');
    expect(groupsOwingAudit(USER, DEVICE, LOCAL)).toEqual(LOCAL);
  });

  it('owes it for a group joined after the audit ran - one probe, once, and then never again', () => {
    noteGroupsAudited(USER, DEVICE, LOCAL);
    expect(groupsOwingAudit(USER, DEVICE, [...LOCAL, 'g-new'])).toEqual(['g-new']);
    noteGroupsAudited(USER, DEVICE, ['g-new']);
    expect(groupsOwingAudit(USER, DEVICE, [...LOCAL, 'g-new'])).toEqual([]);
  });

  it('keeps one record per device and per user', () => {
    noteGroupsAudited(USER, DEVICE, LOCAL);
    expect(groupsOwingAudit(USER, 'other-device', LOCAL)).toEqual(LOCAL);
    expect(groupsOwingAudit('other-user', DEVICE, LOCAL)).toEqual(LOCAL);
    resetAuditRecord(USER, 'other-device');
    resetAuditRecord('other-user', DEVICE);
  });
});

/**
 * The fourth trigger: an answer that does not reach as far back as the ask.
 *
 * Every case here is about TERMINATION, because that is the only hard part. A phone keeping five
 * years and a browser keeping ninety days produce a clipped answer on every single reconciliation,
 * by construction - so "ask again" has to stop on a fact, and these pin which fact.
 */
describe('noteCoverageShortfall', () => {
  const DAY = 86_400_000;
  const NOW = 1_700_000_000_000;
  /** What this device asked from, and what a peer's coverage is measured against. */
  const SINCE = NOW - 5 * 365 * DAY;
  /** A browser's answer: complete for ninety days, and not one hour before that. */
  const NINETY_DAYS = NOW - 90 * DAY;

  const W1 = 'u1:browser';
  const W2 = 'u2:phone';

  it('elects again, EXCLUDING the member that said it cannot cover the range', async () => {
    const mls = service({ target: W2 });

    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: NINETY_DAYS }, log);

    expect(mls.sendHistoryRequest).toHaveBeenCalledWith(GROUP, { exclude: [W1] });
    expect(probe).toHaveBeenCalledWith(GROUP, { incomplete: false });
  });

  it('records the claim but chases nothing when the peer DOES cover what we asked', async () => {
    // Coverage at or below our window is the answer we wanted. It is still recorded - the claim is
    // a fact about that member - but there is nothing left to look for.
    const mls = service();

    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: SINCE }, log);

    expect(mls.sendHistoryRequest).not.toHaveBeenCalled();
    expect(statedCoverage(GROUP)).toEqual([[W1, SINCE]]);
  });

  it('STOPS on the proof: no peer online, and every online one already answered', async () => {
    // This is the terminator. `excludedOnline > 0` is the server saying "everybody reachable has
    // already told you" - a fact it alone holds, delivered rather than waited out.
    const mls = service({ noPeerOnline: true, excludedOnline: 2 });

    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: NINETY_DAYS }, log);

    expect(probe).not.toHaveBeenCalled();
    // NOT deferred: no edge would ever discharge it, because nothing about those members will
    // change. The next connection compares again from scratch.
    expect(deferredGroups()).toEqual([]);
  });

  it('defers instead when nobody was online at all - a different fact, same status', async () => {
    const mls = service({ noPeerOnline: true, excludedOnline: 0 });

    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: NINETY_DAYS }, log);

    expect(deferredReconciliations()).toEqual([[GROUP, 'no-peer-online']]);
  });

  it('walks each member at most once, so the exclusion set only grows', async () => {
    const mls = service();
    mls.sendHistoryRequest
      .mockResolvedValueOnce({ target: W2 })
      .mockResolvedValueOnce({ noPeerOnline: true, excludedOnline: 2 });

    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: NINETY_DAYS }, log);
    await noteCoverageShortfall(mls, GROUP, W2, { since: SINCE, coveredFrom: NINETY_DAYS }, log);

    expect(mls.sendHistoryRequest.mock.calls.map(([, opts]) => opts.exclude)).toEqual([
      [W1],
      [W1, W2],
    ]);
  });

  it('stops loudly when the server elects a member it was asked to skip', async () => {
    // An older build mid-rollout ignores `exclude`. Left alone it is the one shape that would not
    // terminate: a step that re-draws a member already in the set advances nothing.
    const mls = service({ target: W1 });

    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: NINETY_DAYS }, log);

    expect(probe).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toContain('which we asked it to skip');
  });

  it('releases the coalescing window, so the ask it answers cannot suppress the next step', async () => {
    // The window collapses a BURST of triggers into one ask. Once that ask has been answered it has
    // done its job, and holding it would swallow the very step this edge exists to take.
    const mls = service({ target: W2 });
    await reconcileGroup(mls, GROUP, log);
    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(1);

    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: NINETY_DAYS }, log);

    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(2);
  });

  it('never lets an ORDINARY reconciliation carry an exclusion', async () => {
    // The claims are about COVERAGE. An ordinary reconciliation is about CONTENT, and a member with
    // a short memory still receives every new message - excluding it there would skip a real repair.
    const mls = service({ target: W2 });
    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: NINETY_DAYS }, log);
    mls.sendHistoryRequest.mockClear();

    await reconcileGroup(mls, GROUP, log, Date.now() + 60_000);

    expect(mls.sendHistoryRequest).toHaveBeenCalledWith(GROUP, { exclude: [] });
  });

  it('re-elects a member whose claim no longer falls short - our window can have moved', async () => {
    // A claim is measured against the window it was given, and ours slides: either side of midnight
    // is enough. Excluding on "has spoken" rather than on "cannot help" would skip exactly the
    // member the walk is looking for.
    const mls = service({ target: W2 });
    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: NINETY_DAYS }, log);
    mls.sendHistoryRequest.mockClear();

    // A second answer, compared against a window that now opens ABOVE what W1 said it holds - so W1
    // is no longer short of us and must be electable again.
    await noteCoverageShortfall(
      mls,
      GROUP,
      W2,
      { since: NINETY_DAYS + DAY, coveredFrom: NOW },
      log
    );

    expect(mls.sendHistoryRequest).toHaveBeenCalledWith(GROUP, { exclude: [W2] });
  });

  describe('a shortfall that predates the group is not a shortfall', () => {
    /** BIG-1, 2026-10-26: the group was minutes old when the phone asked for its five years. */
    const MINUTES_OLD = NOW - 10 * 60_000;
    /** A group older than any browser's memory, so a browser's ninety days DO leave a past. */
    const TWO_YEARS_OLD = NOW - 2 * 365 * DAY;
    const BROWSERS = Array.from({ length: 8 }, (_, i) => `u${i}:browser`);

    it('elects nobody when every member covers back past the group beginning (BIG-1)', async () => {
      const mls = service({ target: W2 });

      for (const browser of BROWSERS) {
        await noteCoverageShortfall(
          mls,
          GROUP,
          browser,
          { since: SINCE, coveredFrom: NINETY_DAYS, startedAt: MINUTES_OLD },
          log,
          NOW
        );
      }

      // Eight answers, zero elections and zero probes - where the walk used to cost eight of each.
      expect(mls.sendHistoryRequest).not.toHaveBeenCalled();
      expect(probe).not.toHaveBeenCalled();
      const said = log.mock.calls.map((c) => String(c[0]));
      expect(said.filter((l) => l.includes('before the group began'))).toHaveLength(8);
      expect(said.some((l) => l.includes('looking for another member'))).toBe(false);
      // The claims are still facts about those members, recorded as before.
      expect(statedCoverage(GROUP)).toHaveLength(8);
    });

    it('still walks on a REAL shortfall - the group is older than the answer reaches', async () => {
      const mls = service();
      mls.sendHistoryRequest
        .mockResolvedValueOnce({ target: W2 })
        .mockResolvedValueOnce({ noPeerOnline: true, excludedOnline: 2 });
      const coverage = { since: SINCE, coveredFrom: NINETY_DAYS, startedAt: TWO_YEARS_OLD };

      await noteCoverageShortfall(mls, GROUP, W1, coverage, log, NOW);
      await noteCoverageShortfall(mls, GROUP, W2, coverage, log, NOW);

      // The same walk as without a start: one member more excluded at each step, and it ends on the
      // server's proof that every reachable member has answered.
      expect(mls.sendHistoryRequest.mock.calls.map(([, opts]) => opts.exclude)).toEqual([
        [W1],
        [W1, W2],
      ]);
      expect(log.mock.calls.flat().join('\n')).toContain(
        'every reachable member (2) has stated its coverage'
      );
    });

    it('walks when the gap reaches into the clock slack below the beginning', async () => {
      // The start is the SERVER's clock and a message is dated by its SENDER's, so the bound sits a
      // day below the start. A member whose memory begins inside that day is still short of it.
      const mls = service({ target: W2 });

      await noteCoverageShortfall(
        mls,
        GROUP,
        W1,
        { since: SINCE, coveredFrom: NINETY_DAYS, startedAt: NINETY_DAYS + DAY / 2 },
        log,
        NOW
      );

      expect(mls.sendHistoryRequest).toHaveBeenCalledWith(GROUP, { exclude: [W1] });
    });

    it('walks as before when the group start is unknown - the direction that loses nothing', async () => {
      const mls = service({ target: W2 });

      await noteCoverageShortfall(
        mls,
        GROUP,
        W1,
        { since: SINCE, coveredFrom: NINETY_DAYS, startedAt: undefined },
        log,
        NOW
      );

      expect(mls.sendHistoryRequest).toHaveBeenCalledWith(GROUP, { exclude: [W1] });
    });

    it('excludes only members short of the group, not those whose memory reaches its beginning', async () => {
      // A group 200 days old: a browser (90 days) is short of it, a member whose memory begins 300
      // days back is not. The next election skips the first and may still draw the second.
      const startedAt = NOW - 200 * DAY;
      const mls = service({ target: 'u3:phone' });

      await noteCoverageShortfall(
        mls,
        GROUP,
        W2,
        { since: SINCE, coveredFrom: NOW - 300 * DAY, startedAt },
        log,
        NOW
      );
      expect(mls.sendHistoryRequest).not.toHaveBeenCalled();

      await noteCoverageShortfall(
        mls,
        GROUP,
        W1,
        { since: SINCE, coveredFrom: NINETY_DAYS, startedAt },
        log,
        NOW
      );
      expect(mls.sendHistoryRequest).toHaveBeenCalledWith(GROUP, { exclude: [W1] });
    });
  });

  it('forgets the claims with the conversation they describe', async () => {
    const mls = service({ target: W2 });
    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: NINETY_DAYS }, log);
    expect(statedCoverage(GROUP)).toHaveLength(1);

    forgetGroupReconciliation(GROUP);

    expect(statedCoverage(GROUP)).toEqual([]);
  });

  it('keeps the claims of one conversation out of another', async () => {
    const mls = service({ target: W2 });
    await noteCoverageShortfall(mls, GROUP, W1, { since: SINCE, coveredFrom: NINETY_DAYS }, log);

    expect(statedCoverage(OTHER)).toEqual([]);
  });
  it('puts a silent member back when it is the only one online, instead of claiming a coverage nobody stated', async () => {
    // `exclude` had ONE source for most of its life - the coverage chase, where every excluded
    // member had ANSWERED and said how far back it reaches - so "excluded and online" really did
    // mean the group was covered. The escalation added a second source meaning the opposite, and
    // this branch could not tell them apart: measured on HEAL-REVOKE-4, a device logged `every
    // reachable member (1) has stated its coverage` about a peer that had said nothing and was at
    // that moment waiting for this device to describe itself.
    const log = vi.fn();
    const mls = {
      isDistributionGroup: () => false,
      isGroupActive: vi.fn().mockResolvedValue(true),
      waitForMessageQueueIdle: vi.fn().mockResolvedValue(undefined),
      sendHistoryRequest: vi
        .fn()
        // The first ask elects the one member there is.
        .mockResolvedValueOnce({ target: 'u:peer' })
        // The escalation skips it, so the server has nobody left to elect.
        .mockResolvedValueOnce({ noPeerOnline: true, excludedOnline: 1 }),
    };

    await reconcileGroup(mls as never, GROUP, log, 1_000);
    await escalateReconciliation(mls as never, GROUP, log, 2_000);

    const said = log.mock.calls.map((c) => String(c[0])).join(' | ');
    expect(said).toContain('putting it back rather than claiming a coverage nobody stated');
    expect(said).not.toContain('has stated its coverage');

    // AND THE WALK IS CLEARED, which is the half that matters: suppressing the only candidate would
    // leave the group with no possible responder for the rest of the session - strictly worse than
    // the silence the escalation was answering. A later trigger elects it again.
    mls.sendHistoryRequest.mockResolvedValueOnce({ target: 'u:peer' });
    await escalateReconciliation(mls as never, GROUP, log, 200_000);
    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(3);
  });

  it('still treats a coverage chase exclusion as the termination proof it is', async () => {
    const log = vi.fn();
    const mls = {
      isDistributionGroup: () => false,
      isGroupActive: vi.fn().mockResolvedValue(true),
      waitForMessageQueueIdle: vi.fn().mockResolvedValue(undefined),
      sendHistoryRequest: vi.fn().mockResolvedValue({ noPeerOnline: true, excludedOnline: 2 }),
    };

    // The default reason, which is what every ordinary caller and the coverage chase pass.
    await reconcileGroup(mls as never, GROUP, log, 1_000, ['u:a', 'u:b']);

    const said = log.mock.calls.map((c) => String(c[0])).join(' | ');
    expect(said).toContain('every reachable member (2) has stated its coverage');
    expect(said).not.toContain('putting it back');
  });
});

describe('raiseReconcile - a burst of unreadable frames is ONE evaluation', () => {
  it('evaluates a group once for N triggers and says the absorbed count once, never "not asking again"', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const mls = service({}, vi.fn().mockReturnValue(gate));

    const runs = Array.from({ length: 45 }, () => raiseReconcile(mls, GROUP, log));
    expect(isReconcileRaised(GROUP)).toBe(true);
    open();
    await Promise.all(runs);

    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(1);
    const said = log.mock.calls.flat().join('\n');
    expect(said).not.toContain('not asking again');
    expect(said.match(/further unreadable frame/g)).toHaveLength(1);
    expect(said).toContain('44 further');
    expect(isReconcileRaised(GROUP)).toBe(false);
  });

  it('is per group, and a lone trigger says nothing extra', async () => {
    const mls = service();
    await raiseReconcile(mls, GROUP, log);
    await raiseReconcile(mls, OTHER, log);
    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.flat().join('\n')).not.toContain('further unreadable');
  });
});

/**
 * A DRAIN THAT OUTRAN THE SESSION'S PROBE SENDER (2026-12-30, a 10161 frame catch-up): the group was
 * deferred as `no-probe-sender`, `raised` was cleared on the way out, and every further lost frame
 * re-ran the proof walk and printed two lines for an ask that cannot leave. A group parked for want
 * of a sender IS raised: further triggers are absorbed and counted, and the total is said once when
 * the discharge runs.
 */
describe('raiseReconcile - a group parked for want of a probe sender', () => {
  it('opens the proof for a group parked by a caller that opened none, so the discharge probes as incomplete', async () => {
    setHistoryProbeSender(null);
    const mls = service();
    // A recovery or the sweep parks the group with NO frame behind it.
    await reconcileGroup(mls, GROUP, log);
    expect(holdsUnrepairedProof(GROUP)).toBe(false);

    await raiseReconcile(mls, GROUP, log);
    await raiseReconcile(mls, GROUP, log);
    expect(holdsUnrepairedProof(GROUP)).toBe(true);

    setHistoryProbeSender(probe);
    await retryDeferredReconciliations(mls, [GROUP], log);
    expect(probe).toHaveBeenCalledWith(GROUP, { incomplete: true });
  });

  it('evaluates ONCE for 100 SEQUENTIAL lost frames, then asks ONCE when the sender arrives', async () => {
    setHistoryProbeSender(null);
    const mls = service();

    for (let n = 0; n < 100; n++) await raiseReconcile(mls, GROUP, log);

    expect(isReconcileRaised(GROUP)).toBe(true);
    const said = () => log.mock.calls.flat().join('\n');
    expect(said().match(/no probe sender yet/g)).toHaveLength(1);
    expect(mls.sendHistoryRequest).not.toHaveBeenCalled();

    setHistoryProbeSender(probe);
    await retryDeferredReconciliations(mls, [GROUP], log);

    expect(said().match(/99 further unreadable frame/g)).toHaveLength(1);
    expect(said()).toContain('one ask now, not 100');
    expect(probe).toHaveBeenCalledTimes(1);
    expect(isReconcileRaised(GROUP)).toBe(false);
  });

  it('is per group: another group parked behind the same missing sender counts on its own', async () => {
    setHistoryProbeSender(null);
    const mls = service();
    for (let n = 0; n < 3; n++) await raiseReconcile(mls, GROUP, log);
    await raiseReconcile(mls, OTHER, log);

    expect(
      log.mock.calls
        .flat()
        .join('\n')
        .match(/no probe sender yet/g)
    ).toHaveLength(2);
    setHistoryProbeSender(probe);
    await retryDeferredReconciliations(mls, [GROUP, OTHER], log);

    expect(probe).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.flat().join('\n')).toContain('2 further unreadable frame');
  });

  it('does not swallow a trigger once a sender is installed, whatever the discharge owes', async () => {
    setHistoryProbeSender(null);
    const mls = service();
    await raiseReconcile(mls, GROUP, log);
    setHistoryProbeSender(probe);

    // The deferral is stale (its discharge has not run): a new trigger must flow on, not be absorbed.
    expect(isReconcileRaised(GROUP)).toBe(false);
    await raiseReconcile(mls, GROUP, log);

    expect(probe).toHaveBeenCalledTimes(1);
  });
});

describe('a member that holds nothing we lack - the walk is driven by its ANSWER (HEAL-repair)', () => {
  /**
   * The coin flip measured on 2026-09-08: the server elects a RANDOM online member, one of three
   * held the messages, and the asker stopped on a peer's AGREEMENT. Agreement is not completeness
   * while this device holds frames it cannot read, so the asker says it holds them, a peer that
   * holds nothing it lacks says so, and that ANSWER excludes the peer until the repair lands.
   */
  const W1 = 'u1:w1';
  const W3 = 'u1:w3';

  /** A service whose elections answer `outcomes` in turn, then repeat the last one. */
  function elections(
    ...outcomes: Array<{ target?: string; noPeerOnline?: boolean; excludedOnline?: number }>
  ) {
    let i = 0;
    return {
      sendHistoryRequest: vi
        .fn()
        .mockImplementation(async () => outcomes[Math.min(i++, outcomes.length - 1)]),
      waitForMessageQueueIdle: vi.fn().mockResolvedValue(undefined),
      isDistributionGroup: vi.fn(() => false),
      isGroupActive: vi.fn().mockResolvedValue(true),
    } as unknown as Parameters<typeof reconcileGroup>[0] & {
      sendHistoryRequest: ReturnType<typeof vi.fn>;
    };
  }

  it('says it holds frames it cannot read on an ask raised by one, and on no other', async () => {
    const mls = elections({ target: W3 });

    await raiseReconcile(mls, GROUP, log);
    await reconcileGroup(mls, OTHER, log);

    expect(probe).toHaveBeenCalledWith(GROUP, { incomplete: true });
    expect(probe).toHaveBeenCalledWith(OTHER, { incomplete: false });
    expect(holdsUnrepairedProof(GROUP)).toBe(true);
    expect(holdsUnrepairedProof(OTHER)).toBe(false);
  });

  it('an ask for an unreadable frame is not absorbed by the window of a PLAIN ask on the same group', async () => {
    // Read FAIL 2026-11-17: an exchange about another gap answered "have I already asked", and every
    // later lost frame logged "not asking again" while the holder was never asked.
    const mls = elections({ target: W3 }, { target: W1 });
    const now = Date.now();
    await reconcileGroup(mls, GROUP, log, now);
    expect(probe).toHaveBeenLastCalledWith(GROUP, { incomplete: false });

    await raiseReconcile(mls, GROUP, log);

    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenLastCalledWith(GROUP, { incomplete: true });
  });

  it('absorbs a plain ask into the window of an ask for an unreadable frame, and a second such ask too', async () => {
    const mls = elections({ target: W3 }, { target: W1 });
    await raiseReconcile(mls, GROUP, log);
    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(1);

    expect(await reconcileGroup(mls, GROUP, log, Date.now() + 1)).toBe(false);
    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(1);
  });

  it('plain, then proof, then proof again: the third ask is absorbed (the proof window REPLACES the plain one)', async () => {
    const mls = elections({ target: W3 }, { target: W1 });
    const now = Date.now();
    await reconcileGroup(mls, GROUP, log, now);
    await raiseReconcile(mls, GROUP, log);
    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(2);

    expect(await reconcileGroup(mls, GROUP, log, Date.now() + 1)).toBe(false);
    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(2);
  });

  it('a plain ask that FAILS does not delete the window of the proof ask that replaced it', async () => {
    let failPlain!: (e: Error) => void;
    const plainFails = new Promise<never>((_, reject) => (failPlain = reject));
    const mls = elections({ target: W3 });
    mls.sendHistoryRequest
      .mockImplementationOnce(() => plainFails)
      .mockResolvedValue({ target: W1 });

    const plain = reconcileGroup(mls, GROUP, log, Date.now());
    await flushMacrotask();
    await raiseReconcile(mls, GROUP, log); // proof ask replaces the plain window
    failPlain(new Error('offline'));
    await plain;

    // The proof window is still the one standing: a further proof ask is absorbed.
    const before = mls.sendHistoryRequest.mock.calls.length;
    await raiseReconcile(mls, GROUP, log);
    expect(mls.sendHistoryRequest.mock.calls.length).toBe(before);
  });

  it('excludes the member that answered and elects another AT ONCE - no further edge needed', async () => {
    const mls = elections({ target: W3 }, { target: W1 });
    await raiseReconcile(mls, GROUP, log);

    await noteCannotRepair(mls, GROUP, W3, log);

    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(2);
    expect(mls.sendHistoryRequest.mock.calls[1][1]).toEqual({ exclude: [W3] });
    expect(probe).toHaveBeenLastCalledWith(GROUP, { incomplete: true });
  });

  it('keeps the exclusion past the coalescing window - the next ask cannot re-draw that member', async () => {
    // THE COIN FLIP ITSELF. The asks were ~33 s apart, past the 30 s window, so each one began a
    // FRESH walk from the whole membership and the random election re-drew the agreeing member.
    const mls = elections({ target: W3 }, { target: W1 });
    const now = Date.now();
    await escalateReconciliation(mls, GROUP, log, now);
    await noteCannotRepair(mls, GROUP, W3, log, now + 1_000);

    await escalateReconciliation(mls, GROUP, log, now + 120_000);
    await reconcileGroup(mls, GROUP, log, now + 240_000);

    expect(mls.sendHistoryRequest.mock.calls[2][1]).toEqual({ exclude: [W3] });
    expect(mls.sendHistoryRequest.mock.calls[3][1]).toEqual({ exclude: [W3] });
  });

  it('ends on the server proof when every reachable member holds nothing we lack', async () => {
    const mls = elections(
      { target: W3 },
      { target: W1 },
      { noPeerOnline: true, excludedOnline: 2 }
    );
    await raiseReconcile(mls, GROUP, log);
    await noteCannotRepair(mls, GROUP, W3, log);

    await noteCannotRepair(mls, GROUP, W1, log);

    expect(mls.sendHistoryRequest.mock.calls[2][1]).toEqual({ exclude: [W3, W1] });
    const said = log.mock.calls.map((c) => String(c[0])).join(' | ');
    expect(said).toContain('every reachable member (2) holds nothing');
    expect(said).not.toContain('has stated its coverage');
    // Not deferred: the holder of a frame this device cannot read is its sender, who was online to
    // send it - a presence edge would only replay this same election.
    expect(deferredGroups()).not.toContain(GROUP);
  });

  it('is discharged by the repair LANDING - the next ask excludes nobody and claims nothing', async () => {
    const mls = elections({ target: W3 }, { target: W1 });
    const now = Date.now();
    await raiseReconcile(mls, GROUP, log);
    await noteCannotRepair(mls, GROUP, W3, log, now);

    noteRepairLanded(GROUP, W1, log);
    await reconcileGroup(mls, GROUP, log, now + 120_000);

    expect(holdsUnrepairedProof(GROUP)).toBe(false);
    expect(mls.sendHistoryRequest).toHaveBeenLastCalledWith(GROUP, { exclude: [] });
    expect(probe).toHaveBeenLastCalledWith(GROUP, { incomplete: false });
  });

  it('is never discharged by a peer saying something - an answer after the repair elects nobody', async () => {
    const mls = elections({ target: W3 });
    await raiseReconcile(mls, GROUP, log);
    noteRepairLanded(GROUP, W1, log);

    await noteCannotRepair(mls, GROUP, W3, log);

    expect(mls.sendHistoryRequest).toHaveBeenCalledTimes(1);
  });

  it('a frame LOST after the walk ended re-opens it - its sender may be a member that had agreed', async () => {
    // Review of #3762: W3 and W1 said they held nothing we lacked and the walk ended on the server's
    // proof. Then a NEW frame from W3 is lost. W3 holds that message; an ask that still excluded it
    // would end on the same empty election for the rest of the session.
    const mls = elections(
      { target: W3 },
      { target: W1 },
      { noPeerOnline: true, excludedOnline: 2 },
      { target: W3 }
    );
    const now = Date.now();
    await raiseReconcile(mls, GROUP, log);
    await noteCannotRepair(mls, GROUP, W3, log, now);
    await noteCannotRepair(mls, GROUP, W1, log, now);

    await raiseReconcile(mls, GROUP, log);

    expect(mls.sendHistoryRequest.mock.calls[3][1]).toEqual({ exclude: [] });
    expect(probe).toHaveBeenLastCalledWith(GROUP, { incomplete: true });
    expect(log.mock.calls.flat().join(' | ')).toContain('eligible again');
  });

  it('a REPLAY of frames already asked about keeps the members that agreed excluded', async () => {
    const mls = elections({ target: W3 }, { target: W1 });
    const now = Date.now();
    await raiseReconcile(mls, GROUP, log);
    await noteCannotRepair(mls, GROUP, W3, log, now);

    await escalateReconciliation(mls, GROUP, log, now + 120_000);

    expect(mls.sendHistoryRequest.mock.calls[2][1]).toEqual({ exclude: [W3] });
  });

  it('forgets the proof with the conversation', async () => {
    const mls = elections({ target: W3 });
    await raiseReconcile(mls, GROUP, log);
    await noteCannotRepair(mls, GROUP, W3, log);

    forgetGroupReconciliation(GROUP);

    expect(holdsUnrepairedProof(GROUP)).toBe(false);
  });
});

describe('the connection record on a device that cannot write', () => {
  it('says so once, with what it costs, and does not throw', () => {
    resetBrowserStorageReports();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      expect(() => noteConnection('u-q', 'd-q', 1)).not.toThrow();
      noteConnection('u-q', 'd-q', 2);
    } finally {
      set.mockRestore();
    }
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(
      lines.filter((l) => l.includes('recording this connection not done (quota)'))
    ).toHaveLength(1);
    warn.mockRestore();
  });
});
