// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

// The durability half of a join, stubbed so the ORDER and the FACT of the checkpoint are readable.
// Mocked rather than driven through a real persister because what is under test here is that
// `externalJoin` asks for it and waits, not what the persister then does with the request.
vi.mock('$lib/mls-client/mlsStatePersisterRegistry', () => ({
  persistMlsStructuralCheckpoint: vi.fn().mockResolvedValue(true),
  scheduleOutboundMlsPersist: vi.fn(),
}));

import { BaseMlsService } from './BaseMlsService';
import {
  keyPackageWaitFields,
  publishedKeyPackageAnswer,
} from './BaseMlsService.keyPackageFixture';
import { persistMlsStructuralCheckpoint } from '$lib/mls-client/mlsStatePersisterRegistry';
import { NotAGroupMemberError } from '$lib/mls-client/mlsDeliveryApi';
import { CommitsFencedError, FollowerTabCommitError } from '$lib/mls-client/commitSubmission';
import { createMlsHostServiceRunner } from '$lib/mls-client/mlsHost/mlsHostService';
import { leadHoldsInFlight, resetLeadHoldsForTests } from '$lib/mls-client/leadHolds';
import type { ExternalJoinOutcome, IMlsService } from '$lib/mls-client/IMlsService';
import { MlsStateWriteRefusedError } from '$lib/utils/hex';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { resetCommitRateLimit } from '$lib/mls-client/commitRateLimit';
import { awaitExternalCommitVerdict } from '$lib/utils/chat/externalCommitVerdict';

/**
 * Unit-tests the external-join ORCHESTRATION (Phase 4a) in isolation: fetch GroupInfo -> build the
 * external commit -> submit under the epoch gate -> merge (accept) or forget + retry (reject).
 * The crypto round-trip itself is covered by the mls-core integration test; here we drive the
 * BaseMlsService method against stubbed primitives via `.call` to avoid a full concrete subclass.
 *
 * EVERY OUTCOME IS CHECKED BY ITS REASON, not by a boolean, because the reason is the whole point:
 * five causes used to arrive at every caller as one `false`, and the retry loop written for the one
 * that can change was taken for the four that cannot.
 */
function makeCtx(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'u',
    deviceId: 'd',
    delivery: {
      fetchDeviceKeyPackage: vi.fn(async () => publishedKeyPackageAnswer()),
      fetchGroupInfo: vi.fn(),
      submitCommit: vi.fn(),
      storeGroupInfo: vi.fn().mockResolvedValue(undefined),
    },
    runUnderMlsLock: <T>(fn: () => Promise<T>) => fn(),
    // The join's end wakes a waiter on the group's epoch (`noteGroupCommitSettled`); no commit of
    // the commit lock is running in these cases.
    messageScheduler: { noteGroupCommitSettled: vi.fn(), isCommittingIn: vi.fn(() => false) },
    knownUnresolvedGroups: vi.fn(async () => new Set<string>()),
    // The groups this device holds, read by `externalJoin` under the lock. Empty: a joiner.
    getLocalGroups: vi.fn((): string[] => []),
    // The REAL routing method, not a stand-in: `externalJoin` no longer reaches the delivery client
    // directly, and a stub reproducing that hop here would keep passing after the real one broke.
    groupInfoChannel: (
      BaseMlsService.prototype as unknown as {
        groupInfoChannel: (groupId: string) => unknown;
      }
    ).groupInfoChannel,
    distributionScopeByGroup: new Map<string, string>(),
    knownDistributionGroups: new Set<string>(),
    distributionGroupInfo: null,
    // The REAL predicate: a conversation join reads the standing, a key group's does not.
    isDistributionGroup: (BaseMlsService.prototype as unknown as Record<string, unknown>)
      .isDistributionGroup,
    joinByExternalCommit: vi.fn().mockResolvedValue({ groupId: 'g', commit: new Uint8Array([9]) }),
    // The epoch the fake instance reaches once the external commit is applied to it. `externalJoin`
    // refuses to publish a base that is not for `gi.baseEpoch + 1`, so any test that builds a commit
    // has to say which epoch it landed on; 6 matches the base-5 GroupInfo most of them serve.
    getEpoch: vi.fn(() => 6),
    exportGroupInfo: vi.fn().mockResolvedValue(new Uint8Array([7, 7])),
    // The REAL atomic read, for the same reason `groupInfoChannel` is real: `externalJoin` no
    // longer exports the base itself, and a stub reproducing that hop here would keep passing
    // after the shared one broke.
    exportBaseForPublication: (
      BaseMlsService.prototype as unknown as {
        exportBaseForPublication: (groupId: string) => Promise<{ base: string; baseEpoch: number }>;
      }
    ).exportBaseForPublication,
    mergePendingCommit: vi.fn().mockResolvedValue(undefined),
    // The page's ears: an accepted join tells it the tree moved.
    environment: { groupTreeChanged: vi.fn() },
    // The key the merged commit gives this device's leaf, which the ledger names it by.
    ownLeafKey: vi.fn(async () => 'k-leaf'),
    noteOwnLeafReplaced: (BaseMlsService.prototype as unknown as Record<string, unknown>)
      .noteOwnLeafReplaced,
    refreshGroupInfo: vi.fn().mockResolvedValue(null),
    forgetGroup: vi.fn(),
    // The door read off the served tree; asked only by a join passing `asAFurtherDevice: 'ask'`.
    externalJoinStandingIn: vi.fn().mockResolvedValue('own-leaf'),
    // The leaves read off the served tree; asked only by a join passing `onlyThisUser: 'ask'`.
    externalJoinTreeIdentitiesIn: vi.fn().mockResolvedValue(['u:dev-1']),
    ...keyPackageWaitFields(),
    ...overrides,
  };
}

const externalJoin = (ctx: unknown, groupId: string): Promise<ExternalJoinOutcome> =>
  (
    BaseMlsService.prototype.externalJoin as unknown as (g: string) => Promise<ExternalJoinOutcome>
  ).call(ctx, groupId);

const ownCommitState = (ctx: unknown, groupId: string): Promise<string> =>
  (BaseMlsService.prototype.ownCommitState as unknown as (g: string) => Promise<string>).call(
    ctx,
    groupId
  );

/**
 * AN EXTERNAL JOIN IS A COMMIT OF OURS, held at `base + 1` before the gate answers (openmls merges it
 * as it builds it): ABOVE the server's epoch. The call wait (`callGroupCurrent.ts`) reads it through
 * `ownCommitState`: `in-flight` while its verdict window is open, and while its flight runs for a
 * group NOT held (between two attempts). A flag left set is a call that waits for ever, so every way
 * out clears it and wakes the group's waiters.
 */
describe('BaseMlsService.externalJoin - a join of ours is a commit of ours in flight', () => {
  const BASE = { groupInfo: 'AA==', baseEpoch: 5, activeEpoch: 5 };

  it('reads in-flight until the gate answered, then none, and its end wakes the group waiters', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue(BASE);
    let answer!: (v: unknown) => void;
    ctx.delivery.submitCommit.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    const join = externalJoin(ctx, 'g');
    await vi.waitFor(() => expect(ctx.delivery.submitCommit).toHaveBeenCalled());
    expect(await ownCommitState(ctx, 'g')).toBe('in-flight');
    expect(await ownCommitState(ctx, 'other')).toBe('none');
    expect(ctx.messageScheduler.noteGroupCommitSettled).not.toHaveBeenCalled();

    answer({ accepted: true, newEpoch: 6 });
    expect(await join).toEqual({ joined: true });
    expect(await ownCommitState(ctx, 'g')).toBe('none');
    expect(ctx.messageScheduler.noteGroupCommitSettled).toHaveBeenCalledWith('g');
  });

  it.each([
    [
      'a refusal',
      (ctx: ReturnType<typeof makeCtx>) =>
        ctx.delivery.submitCommit.mockResolvedValue({ accepted: false, reason: 'not_a_member' }),
    ],
    [
      'a transport throw',
      (ctx: ReturnType<typeof makeCtx>) =>
        ctx.delivery.submitCommit.mockRejectedValue(new Error('Commit submission HTTP error: 502')),
    ],
    [
      'a membership refusal of the base',
      (ctx: ReturnType<typeof makeCtx>) =>
        ctx.delivery.fetchGroupInfo.mockRejectedValue(new NotAGroupMemberError('g')),
    ],
  ])('%s clears it and wakes the group waiters', async (_label, arrange) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue(BASE);
    arrange(ctx);

    await externalJoin(ctx, 'g').catch(() => {});

    expect(await ownCommitState(ctx, 'g')).toBe('none');
    expect(ctx.messageScheduler.noteGroupCommitSettled).toHaveBeenCalledWith('g');
    vi.restoreAllMocks();
  });

  it('between two attempts - the first refused, nothing held - the join is still coming', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = makeCtx();
    let secondBase!: (v: unknown) => void;
    ctx.delivery.fetchGroupInfo
      .mockResolvedValueOnce(BASE)
      .mockReturnValueOnce(new Promise((resolve) => (secondBase = resolve)));
    ctx.delivery.submitCommit
      .mockResolvedValueOnce({ accepted: false, reason: 'epoch_mismatch', currentEpoch: 6 })
      .mockResolvedValueOnce({ accepted: true, newEpoch: 7 });
    // One epoch per attempt, moved by the build (see the retry case below).
    let epoch = 5;
    ctx.getEpoch.mockImplementation(() => epoch);
    ctx.joinByExternalCommit.mockImplementation(async () => {
      epoch += 1;
      return { groupId: 'g', commit: new Uint8Array([9]) };
    });

    const join = externalJoin(ctx, 'g');
    await vi.waitFor(() => expect(ctx.delivery.fetchGroupInfo).toHaveBeenCalledTimes(2));
    // The first attempt's window is closed and nothing is held: the flight is the fact.
    expect(await ownCommitState(ctx, 'g')).toBe('in-flight');

    secondBase({ groupInfo: 'AA==', baseEpoch: 6, activeEpoch: 6 });
    expect(await join).toEqual({ joined: true });
    expect(await ownCommitState(ctx, 'g')).toBe('none');
    vi.restoreAllMocks();
  });

  it('the VERDICT WINDOW alone reads in-flight on a group the build made held, and its close wakes before the flight ends', async () => {
    // Held from the build on (openmls merges the external commit as it builds it), so the
    // flight-and-not-held rule cannot answer: only the window does.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = makeCtx();
    let built = false;
    ctx.getLocalGroups.mockImplementation(() => (built ? ['g'] : []));
    let epoch = 5;
    ctx.getEpoch.mockImplementation(() => epoch);
    ctx.joinByExternalCommit.mockImplementation(async () => {
      built = true;
      epoch += 1;
      return { groupId: 'g', commit: new Uint8Array([9]) };
    });
    ctx.forgetGroup.mockImplementation(() => {
      built = false;
      epoch = 5;
    });
    let firstAnswer!: (v: unknown) => void;
    let secondBase!: (v: unknown) => void;
    ctx.delivery.fetchGroupInfo
      .mockResolvedValueOnce(BASE)
      .mockReturnValueOnce(new Promise((resolve) => (secondBase = resolve)));
    ctx.delivery.submitCommit
      .mockReturnValueOnce(new Promise((resolve) => (firstAnswer = resolve)))
      .mockResolvedValue({ accepted: true, newEpoch: 7 });

    const join = externalJoin(ctx, 'g');
    await vi.waitFor(() => expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(1));
    expect(ctx.getLocalGroups()).toEqual(['g']);
    expect(await ownCommitState(ctx, 'g')).toBe('in-flight');
    expect(ctx.messageScheduler.noteGroupCommitSettled).not.toHaveBeenCalled();

    // A non-final refusal: the window closes and wakes, the flight goes on to its next attempt.
    firstAnswer({ accepted: false, reason: 'epoch_mismatch', currentEpoch: 6 });
    await vi.waitFor(() => expect(ctx.delivery.fetchGroupInfo).toHaveBeenCalledTimes(2));
    expect(ctx.messageScheduler.noteGroupCommitSettled).toHaveBeenCalledWith('g');

    // How the second attempt ends is the other cases' business; that it clears the flag is this one's.
    secondBase({ groupInfo: 'AA==', baseEpoch: 6, activeEpoch: 6 });
    await join;
    built = false;
    expect(await ownCommitState(ctx, 'g')).toBe('none');
    vi.restoreAllMocks();
  });

  it('a HELD group whose flight builds nothing holds no verdict back', async () => {
    const ctx = makeCtx();
    ctx.getLocalGroups.mockReturnValue(['g']);
    let base!: (v: unknown) => void;
    ctx.delivery.fetchGroupInfo.mockReturnValue(new Promise((resolve) => (base = resolve)));

    const join = externalJoin(ctx, 'g');
    await vi.waitFor(() => expect(ctx.delivery.fetchGroupInfo).toHaveBeenCalled());
    expect(await ownCommitState(ctx, 'g')).toBe('none');

    base(BASE);
    expect(await join).toMatchObject({ joined: true, alreadyHeld: true });
    expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
  });
});

describe('BaseMlsService.externalJoin', () => {
  // The registry mock is module-scoped, so an implementation set by one case would otherwise be the
  // starting state of every case after it - including the ones that assert it was never called.
  beforeEach(() => {
    vi.mocked(persistMlsStructuralCheckpoint).mockReset().mockResolvedValue(true);
  });

  it('reports no published base, without joining, when nothing is stored', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue(null);

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: false, reason: 'no_base_published' });
    expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
  });

  /**
   * AN EXTERNAL JOIN IS A COMMIT, so a follower tab refuses it as `runCommitTransaction` does: the
   * tree it would join into is a copy no disk and no other tab follows.
   */
  it('refuses on a follower tab, before fetching or building anything', async () => {
    const leadership = await import('$lib/mls-client/tabLeader');
    vi.spyOn(leadership, 'getTabLeadership').mockReturnValue('follower');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = makeCtx();

    await expect(externalJoin(ctx, 'g')).rejects.toBeInstanceOf(FollowerTabCommitError);
    expect(ctx.delivery.fetchGroupInfo).not.toHaveBeenCalled();
    expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
    expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  // ── The refusal that must not become a `false` ──────────────────────────────
  //
  // THE MIDDLE LINK OF THE CHAIN. `fetchGroupInfo` types its 403 and `requestReAdd` terminates on
  // the type; between them sat a `.catch(() => null)` that turned the answer into "nothing stored
  // yet" - the one state whose correct response is to retry. Both ends can be green while this hop
  // silently drops the distinction, which is exactly the shape the bug had.

  it('lets a membership refusal through instead of reporting no base', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockRejectedValue(new NotAGroupMemberError('g'));

    const err = await externalJoin(ctx, 'g').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NotAGroupMemberError);
    // And it does not spend three attempts on an answer that cannot change.
    expect(ctx.delivery.fetchGroupInfo).toHaveBeenCalledTimes(1);
    expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
  });

  it('still reports no base for a failure that says nothing about membership', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockRejectedValue(new Error('GroupInfo fetch HTTP error: 503'));

    // The welcome_request fallback lives on this outcome, so an outage must keep reaching it.
    expect(await externalJoin(ctx, 'g')).toEqual({ joined: false, reason: 'no_base_published' });
    expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
  });

  // The claim `externalJoin`'s doc makes about its own blast radius, tested rather than asserted:
  // a distribution group is routed to its own transport by the REAL `groupInfoChannel` this harness
  // installs, so it never touches the membership-gated endpoint and cannot raise that refusal.
  it('routes a distribution group away from the membership-gated endpoint entirely', async () => {
    const ctx = makeCtx({
      distributionScopeByGroup: new Map([['g', 'community']]),
      distributionGroupInfo: {
        fetch: vi.fn().mockResolvedValue({ groupInfo: 'AA==', baseEpoch: 3, activeEpoch: 3 }),
        publish: vi.fn().mockResolvedValue({ stored: true }),
      },
      getEpoch: vi.fn(() => 4),
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
    expect(ctx.delivery.fetchGroupInfo).not.toHaveBeenCalled();
  });

  it('joins, submits against the base epoch, merges and succeeds on accept', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
    // Submitted with the GroupInfo's base epoch and excluding our own device from the fan-out.
    expect(ctx.delivery.submitCommit).toHaveBeenCalledWith(
      'g',
      5,
      expect.any(String),
      ['u:d'],
      'Bwc='
    );
    expect(ctx.mergePendingCommit).toHaveBeenCalledWith('g');
    expect(ctx.forgetGroup).not.toHaveBeenCalled();
    // The tree moved: an unnamed group's title drawn before the join is read again.
    expect(ctx.environment.groupTreeChanged).toHaveBeenCalledExactlyOnceWith(
      'g',
      'an external join'
    );
  });

  // ── The half the server already made durable for everybody else ─────────────
  //
  // AN ACCEPTED EXTERNAL COMMIT IS ASYMMETRICALLY DURABLE. The epoch advance is written server-side
  // and visible to every other member the instant `submitCommit` returns; the secrets that make the
  // new epoch usable exist only in this device's WASM memory until a checkpoint lands. A reload in
  // that window restores a device that is IN the published tree, can read nothing in it, finds no
  // local group - and joins AGAIN, forking the group at the next base.
  //
  // Measured on prod 2026-08-27: one device joined a salon at base 0 and again at base 1 two
  // seconds apart across a navigation. The salon reached epoch 2, the granting device stayed at 0
  // refusing frames it had no tree for, and the seed it held never reached the member it had just
  // granted - COMM-8's `seedAfterTheGrant: false`.
  //
  // The routine persister defers writes for a reason it documents in full: inbound state replays
  // from the server, outbound ratchet state is checkpointed on the send path. A join is neither,
  // which is why this one is awaited rather than scheduled.

  it('checkpoints the joined state before reporting the join, and after the merge', async () => {
    const ctx = makeCtx();
    const order: string[] = [];
    ctx.mergePendingCommit.mockImplementation(async () => {
      order.push('merge');
    });
    vi.mocked(persistMlsStructuralCheckpoint).mockImplementation(async () => {
      order.push('checkpoint');
      return true;
    });
    ctx.environment.groupTreeChanged.mockImplementation(() => {
      order.push('tree');
    });
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
    // MERGE FIRST, THEN WRITE. Checkpointing an unmerged external commit would persist a pending
    // state that breaks every later operation on the group - the opposite fault, and a worse one.
    expect(order).toEqual(['merge', 'checkpoint', 'tree']);
  });

  // SECOND REVIEW OF #4053: the owner's own case. A leader wakes, its watchdog starts a rejoin, the
  // refresh answers "session expired" while the commit is on the wire. The lead was given up the
  // moment no other hold remained, the server took the commit, and the checkpoint below was refused
  // as a follower's - the next leader joined again from the new base: the fork above.
  it('holds the tab lead from the build until the checkpoint settled, whatever ends meanwhile', async () => {
    const { leadHoldsInFlight, resetLeadHoldsForTests } = await import('$lib/mls-client/leadHolds');
    resetLeadHoldsForTests();
    const ctx = makeCtx();
    const seen: Record<string, number> = {};
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    let answer!: (v: unknown) => void;
    ctx.delivery.submitCommit.mockImplementation(() => {
      // The commit is on the wire: no MLS lock is held here, the join's own hold is.
      seen.onTheWire = leadHoldsInFlight();
      return new Promise((r) => (answer = r));
    });
    let land!: (v: boolean) => void;
    vi.mocked(persistMlsStructuralCheckpoint).mockImplementation(() => {
      seen.atTheCheckpoint = leadHoldsInFlight();
      return new Promise<boolean>((r) => (land = r));
    });

    const join = externalJoin(ctx, 'g');
    await vi.waitFor(() => expect(seen.onTheWire).toBe(1));
    answer({ accepted: true, newEpoch: 6 });
    await vi.waitFor(() => expect(seen.atTheCheckpoint).toBe(1));
    expect(leadHoldsInFlight()).toBe(1);

    land(true);
    expect(await join).toEqual({ joined: true });
    expect(leadHoldsInFlight()).toBe(0);
  });

  it('still reports the join when the checkpoint fails, because the group can already see it', async () => {
    const ctx = makeCtx();
    vi.mocked(persistMlsStructuralCheckpoint).mockRejectedValue(new Error('quota exceeded'));
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

    // The membership is real and server-side: refusing it here would discard a leaf every other
    // member already holds, which is strictly worse than a membership that does not survive a
    // reload. What the failure costs is durability, and that is what the log has to say.
    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
    expect(ctx.forgetGroup).not.toHaveBeenCalled();
  });

  // A STALE WRITE IS ONLY A FAILURE WHEN THE STORED BLOB IS ANOTHER DOCUMENT'S (2026-10-21). A direct
  // `persistCheckpoint` landing before the persister's flight makes that flight older than the store;
  // the newer blob is this document's own and holds the join, so the checkpoint resolves
  // (`writeCheckpoint` on `superseded`) and the fork accusation below must not be printed. Against
  // another tab's blob the checkpoint rejects typed, and the accusation is exactly right.
  it.each([
    ['superseded by its own later capture', null, false],
    ["refused behind another document's blob", new MlsStateWriteRefusedError('stale'), true],
  ] as const)('a join whose checkpoint was %s', async (_c, refusal, accuses) => {
    const ctx = makeCtx();
    if (refusal) vi.mocked(persistMlsStructuralCheckpoint).mockRejectedValue(refusal);
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
    const accused = error.mock.calls.some((c) => String(c[0]).includes('FAILED to checkpoint'));
    error.mockRestore();
    expect(accused).toBe(accuses);
  });

  it('does not checkpoint a join the gate refused', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: false, reason: 'epoch_mismatch' });

    await externalJoin(ctx, 'g');
    // A refused commit is discarded with `forgetGroup`; writing it to disk would durably persist a
    // group this device is not in, and the next load would trust it.
    expect(persistMlsStructuralCheckpoint).not.toHaveBeenCalled();
    expect(ctx.forgetGroup).toHaveBeenCalledWith('g', 0);
    expect(ctx.environment.groupTreeChanged).not.toHaveBeenCalled();
  });

  /**
   * THE GROUP IS HELD BY A COMMIT NOBODY HAS ACCEPTED, from the build until the gate answers - and a
   * Welcome that read that as "joined" was thrown away, then the refusal dropped the state (iPhone
   * 12, 2026-11-16). The window is what a Welcome waits on; it must cover exactly that span.
   */
  describe('the window a Welcome waits on (externalCommitVerdict)', () => {
    async function submitHeldOpen() {
      const ctx = makeCtx();
      ctx.delivery.fetchGroupInfo.mockResolvedValue({
        groupInfo: 'AA==',
        baseEpoch: 5,
        activeEpoch: 5,
      });
      let answerGate!: (v: unknown) => void;
      ctx.delivery.submitCommit.mockReturnValueOnce(new Promise((r) => (answerGate = r)));
      const join = externalJoin(ctx, 'g');
      await vi.waitFor(() => expect(ctx.delivery.submitCommit).toHaveBeenCalled());
      let reader = false;
      const read = awaitExternalCommitVerdict(ctx, 'g').then(() => (reader = true));
      await Promise.resolve();
      return { ctx, join, read, answerGate, readerSettled: () => reader };
    }

    it('is open while the gate has not answered, and closes only after a refusal dropped the state', async () => {
      const h = await submitHeldOpen();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(h.readerSettled()).toBe(false);

      // One attempt is enough to read: the next one reads no base and stops.
      h.ctx.delivery.fetchGroupInfo.mockResolvedValue(null);
      h.answerGate({ accepted: false, reason: 'epoch_mismatch', currentEpoch: 6 });
      await h.join;
      await h.read;
      expect(h.ctx.forgetGroup).toHaveBeenCalledWith('g', 0);
      // The drop happened BEFORE the reader was released: what it reads next is settled.
      expect(h.readerSettled()).toBe(true);
    });

    it('closes after an accepted commit is merged', async () => {
      const h = await submitHeldOpen();
      h.answerGate({ accepted: true, newEpoch: 6 });
      await h.join;
      await h.read;
      expect(h.ctx.mergePendingCommit).toHaveBeenCalledWith('g');
    });

    it('closes when the build itself fails, so no reader is held by a commit that never existed', async () => {
      const ctx = makeCtx({
        joinByExternalCommit: vi.fn().mockRejectedValue(new Error('boom')),
      });
      ctx.delivery.fetchGroupInfo.mockResolvedValue({
        groupInfo: 'AA==',
        baseEpoch: 5,
        activeEpoch: 5,
      });
      await externalJoin(ctx, 'g');
      expect(await awaitExternalCommitVerdict(ctx, 'g')).toBe(false);
    });
  });

  it('discards and retries with a fresher GroupInfo on an epoch-race reject, then succeeds', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo
      .mockResolvedValueOnce({ groupInfo: 'AA==', baseEpoch: 5, activeEpoch: 5 })
      .mockResolvedValueOnce({ groupInfo: 'AA==', baseEpoch: 6, activeEpoch: 6 });
    ctx.delivery.submitCommit
      .mockResolvedValueOnce({ accepted: false, reason: 'epoch_mismatch', currentEpoch: 6 })
      .mockResolvedValueOnce({ accepted: true, newEpoch: 7 });
    // ONE EPOCH PER ATTEMPT, AND IT IS THE BUILD THAT MOVES IT - not the number of times anybody
    // reads it. The base-5 commit lands the instance on 6 and the base-6 one on 7. Counting reads
    // instead tied this fixture to how often `getEpoch` is called, which is the publisher's
    // business and not the join's: reading the epoch either side of the export, to prove the blob
    // and its number come from the same tree, would have "failed" this case for no reason.
    let epoch = 5;
    ctx.getEpoch.mockImplementation(() => epoch);
    ctx.joinByExternalCommit.mockImplementation(async () => {
      epoch += 1;
      return { groupId: 'g', commit: new Uint8Array([9]) };
    });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
    // The rejected external commit cannot be cleared -> the group is discarded before the retry.
    expect(ctx.forgetGroup).toHaveBeenCalledWith('g', 0);
    expect(ctx.delivery.fetchGroupInfo).toHaveBeenCalledTimes(2);
    expect(ctx.mergePendingCommit).toHaveBeenCalledTimes(1);
  });

  // --- Whose door it is, read off the tree the commit would be built on ---
  //
  // A further device of a member is admitted by a member's Add, never by its own join. The fact is
  // read from the ratchet tree of the SAME GroupInfo the commit would be built on - not from server
  // rows, which can be empty while the tree still holds the user's leaves - and read again on every
  // attempt, because a retry builds on a fresh GroupInfo.

  const askOpts = { asAFurtherDevice: 'ask' as const };
  const joinAsking = (ctx: unknown, groupId: string): Promise<ExternalJoinOutcome> =>
    (
      BaseMlsService.prototype.externalJoin as unknown as (
        g: string,
        o: typeof askOpts
      ) => Promise<ExternalJoinOutcome>
    ).call(ctx, groupId, askOpts);

  it('asks a member instead of joining when the served tree holds another device of the user', async () => {
    const ctx = makeCtx({ externalJoinStandingIn: vi.fn().mockResolvedValue('further-device') });
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });

    expect(await joinAsking(ctx, 'g')).toEqual({ joined: false, reason: 'further_device' });
    expect(ctx.externalJoinStandingIn).toHaveBeenCalledWith(new Uint8Array([0]));
    expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
    expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
  });

  // "MES NOTES" IS JOINED ON THE TREE, NEVER ON THE SERVER'S LABEL (`onlyThisUser: 'ask'`).
  describe('a group the server labelled as the account own (onlyThisUser)', () => {
    const selfOpts = { asAFurtherDevice: 'ask' as const, onlyThisUser: 'ask' as const };
    const joinSelf = (ctx: unknown, groupId: string): Promise<ExternalJoinOutcome> =>
      (
        BaseMlsService.prototype.externalJoin as unknown as (
          g: string,
          o: typeof selfOpts
        ) => Promise<ExternalJoinOutcome>
      ).call(ctx, groupId, selfOpts);
    const BASE = { groupInfo: 'AA==', baseEpoch: 5, activeEpoch: 5 };

    it('is not joined when its served tree holds a leaf of someone else, and nothing is built', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const ctx = makeCtx({
        externalJoinTreeIdentitiesIn: vi.fn().mockResolvedValue(['u:dev-1', 'other:dev-9']),
      });
      ctx.delivery.fetchGroupInfo.mockResolvedValue(BASE);

      expect(await joinSelf(ctx, 'g')).toEqual({ joined: false, reason: 'not_own_tree' });
      expect(ctx.externalJoinTreeIdentitiesIn).toHaveBeenCalledWith(new Uint8Array([0]));
      expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
      expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    it('is refused before the door is read: a foreign tree is never a "further device" either', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const ctx = makeCtx({
        externalJoinTreeIdentitiesIn: vi.fn().mockResolvedValue(['u:dev-1', 'other:dev-9']),
        externalJoinStandingIn: vi.fn().mockResolvedValue('further-device'),
      });
      ctx.delivery.fetchGroupInfo.mockResolvedValue(BASE);

      expect(await joinSelf(ctx, 'g')).toEqual({ joined: false, reason: 'not_own_tree' });
      expect(ctx.externalJoinStandingIn).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    it('reads again on a retry, against the fresh GroupInfo', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const externalJoinTreeIdentitiesIn = vi
        .fn()
        .mockResolvedValueOnce(['u:dev-1'])
        .mockResolvedValueOnce(['u:dev-1', 'other:dev-9']);
      const ctx = makeCtx({ externalJoinTreeIdentitiesIn });
      ctx.delivery.fetchGroupInfo
        .mockResolvedValueOnce(BASE)
        .mockResolvedValueOnce({ groupInfo: 'AQ==', baseEpoch: 6, activeEpoch: 6 });
      ctx.delivery.submitCommit.mockResolvedValueOnce({
        accepted: false,
        reason: 'epoch_mismatch',
        currentEpoch: 6,
      });

      expect(await joinSelf(ctx, 'g')).toEqual({ joined: false, reason: 'not_own_tree' });
      expect(externalJoinTreeIdentitiesIn).toHaveBeenNthCalledWith(2, new Uint8Array([1]));
      vi.restoreAllMocks();
    });

    it('is joined when every leaf is this account', async () => {
      const ctx = makeCtx({
        externalJoinTreeIdentitiesIn: vi.fn().mockResolvedValue(['u:dev-1', 'u:dev-2']),
      });
      ctx.delivery.fetchGroupInfo.mockResolvedValue(BASE);
      ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

      expect(await joinSelf(ctx, 'g')).toEqual({ joined: true });
      expect(ctx.joinByExternalCommit).toHaveBeenCalledTimes(1);
    });

    it('builds nothing when the tree cannot be read', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const ctx = makeCtx({
        externalJoinTreeIdentitiesIn: vi.fn().mockRejectedValue(new Error('no tree')),
      });
      ctx.delivery.fetchGroupInfo.mockResolvedValue(BASE);

      expect(await joinSelf(ctx, 'g')).toEqual({ joined: false, reason: 'build_failed' });
      expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    it('never takes the answer of a flight that skipped the own-tree check', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const ctx = makeCtx({
        externalJoinTreeIdentitiesIn: vi.fn().mockResolvedValue(['u:dev-1', 'other:dev-9']),
      });
      (ctx as Record<string, unknown>).externalJoin = (g: string, o: typeof selfOpts) =>
        (
          BaseMlsService.prototype.externalJoin as unknown as (
            g: string,
            o: typeof selfOpts
          ) => Promise<ExternalJoinOutcome>
        ).call(ctx, g, o);
      ctx.delivery.fetchGroupInfo.mockResolvedValue(BASE);
      let answer!: (v: unknown) => void;
      ctx.delivery.submitCommit.mockReturnValue(new Promise((resolve) => (answer = resolve)));

      // A plain join is in flight (no check asked), then a self join of the same group arrives.
      const plain = joinAsking(ctx, 'g');
      await vi.waitFor(() => expect(ctx.delivery.submitCommit).toHaveBeenCalled());
      const checked = joinSelf(ctx, 'g');
      answer({ accepted: true, newEpoch: 6 });

      expect(await plain).toEqual({ joined: true });
      expect(await checked).toEqual({ joined: false, reason: 'not_own_tree' });
      expect(ctx.externalJoinTreeIdentitiesIn).toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    it('is not read for a join that did not ask (an ordinary conversation)', async () => {
      const ctx = makeCtx();
      ctx.delivery.fetchGroupInfo.mockResolvedValue(BASE);
      ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

      await joinAsking(ctx, 'g');
      expect(ctx.externalJoinTreeIdentitiesIn).not.toHaveBeenCalled();
    });
  });

  it('decides the door again on a retry, against the fresh GroupInfo', async () => {
    const externalJoinStandingIn = vi
      .fn()
      .mockResolvedValueOnce('own-leaf')
      .mockResolvedValueOnce('further-device');
    const ctx = makeCtx({ externalJoinStandingIn });
    ctx.delivery.fetchGroupInfo
      .mockResolvedValueOnce({ groupInfo: 'AA==', baseEpoch: 5, activeEpoch: 5 })
      .mockResolvedValueOnce({ groupInfo: 'AQ==', baseEpoch: 6, activeEpoch: 6 });
    ctx.delivery.submitCommit.mockResolvedValueOnce({
      accepted: false,
      reason: 'epoch_mismatch',
      currentEpoch: 6,
    });

    expect(await joinAsking(ctx, 'g')).toEqual({ joined: false, reason: 'further_device' });
    expect(externalJoinStandingIn).toHaveBeenNthCalledWith(2, new Uint8Array([1]));
    expect(ctx.joinByExternalCommit).toHaveBeenCalledTimes(1);
  });

  it('reports a build failure, without joining, when the served tree cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = makeCtx({
      externalJoinStandingIn: vi.fn().mockRejectedValue(new Error('no tree')),
    });
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });

    expect(await joinAsking(ctx, 'g')).toEqual({ joined: false, reason: 'build_failed' });
    expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('does not read the door for a join that did not ask (a key group)', async () => {
    const ctx = makeCtx({
      externalJoinStandingIn: vi.fn().mockResolvedValue('further-device'),
      isDistributionGroup: () => true,
    });
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
    expect(ctx.externalJoinStandingIn).not.toHaveBeenCalled();
  });

  // Slice 1 of the admission fix-forward: the entrant names its own entry no member made, at the
  // throw, and NOTHING about the join changes.
  it('joins on a tree holding no leaf of the account when the caller did not ask as a new person (a 1:1), and names the epoch its entry created', async () => {
    const ctx = makeCtx({ externalJoinStandingIn: vi.fn().mockResolvedValue('no-leaf-of-user') });
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

    expect(await joinAsking(ctx, 'g')).toEqual({ joined: true, enteredWithNoLeafAtEpoch: 6 });
    expect(ctx.joinByExternalCommit).toHaveBeenCalledTimes(1);
    expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(1);
  });

  it('names no entry when the commit carrying it was refused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = makeCtx({ externalJoinStandingIn: vi.fn().mockResolvedValue('no-leaf-of-user') });
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: false, reason: 'not_a_member' });

    const outcome = await joinAsking(ctx, 'g');
    expect(outcome.joined).toBe(false);
    expect(outcome).not.toHaveProperty('enteredWithNoLeafAtEpoch');
    vi.restoreAllMocks();
  });

  it('reads the standing on a conversation join that did not ask (the D1 self-join) and names its entry', async () => {
    // The account's other leaf may be gone from the fresh base the D1 self-join builds on: that
    // join must name the entry too, or the gate would read zero on a legitimate producer.
    const ctx = makeCtx({ externalJoinStandingIn: vi.fn().mockResolvedValue('no-leaf-of-user') });
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true, enteredWithNoLeafAtEpoch: 6 });
  });

  it('a further device that did not ask is not refused: only the asking door refuses it', async () => {
    const ctx = makeCtx({ externalJoinStandingIn: vi.fn().mockResolvedValue('further-device') });
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
  });

  it("a caller sharing another caller's flight gets the entry it names", async () => {
    const ctx = makeCtx({ externalJoinStandingIn: vi.fn().mockResolvedValue('no-leaf-of-user') });
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

    const [first, second] = await Promise.all([externalJoin(ctx, 'g'), joinAsking(ctx, 'g')]);
    expect(first).toEqual({ joined: true, enteredWithNoLeafAtEpoch: 6 });
    expect(second).toEqual(first);
    expect(ctx.joinByExternalCommit).toHaveBeenCalledTimes(1);
  });

  // Slice 3 of the admission fix-forward: in a GROUP conversation the caller asks as a new person
  // too, and a tree holding no leaf of the account is not entered - decided before anything is built.
  describe('a new person in a group conversation (asANewPerson, slice 3)', () => {
    const groupOpts = { asAFurtherDevice: 'ask' as const, asANewPerson: 'ask' as const };
    const joinAsAGroup = (
      ctx: unknown,
      groupId: string,
      opts: Record<string, string> = groupOpts
    ): Promise<ExternalJoinOutcome> =>
      (
        BaseMlsService.prototype.externalJoin as unknown as (
          g: string,
          o: Record<string, string>
        ) => Promise<ExternalJoinOutcome>
      ).call(ctx, groupId, opts);
    const served = (ctx: ReturnType<typeof makeCtx>) =>
      ctx.delivery.fetchGroupInfo.mockResolvedValue({
        groupInfo: 'AA==',
        baseEpoch: 5,
        activeEpoch: 5,
      });

    it('builds nothing, submits nothing and opens no verdict window on a tree holding no leaf of the account', async () => {
      const ctx = makeCtx({ externalJoinStandingIn: vi.fn().mockResolvedValue('no-leaf-of-user') });
      served(ctx);

      expect(await joinAsAGroup(ctx, 'g')).toEqual({ joined: false, reason: 'no_leaf_of_user' });
      expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
      expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
      expect(ctx.forgetGroup).not.toHaveBeenCalled();
      // No commit was ever built, so no Welcome waits on a verdict for it.
      expect(await awaitExternalCommitVerdict(ctx, 'g')).toBe(false);
    });

    it('decides it again on a retry, against the fresh GroupInfo', async () => {
      const externalJoinStandingIn = vi
        .fn()
        .mockResolvedValueOnce('own-leaf')
        .mockResolvedValueOnce('no-leaf-of-user');
      const ctx = makeCtx({ externalJoinStandingIn });
      ctx.delivery.fetchGroupInfo
        .mockResolvedValueOnce({ groupInfo: 'AA==', baseEpoch: 5, activeEpoch: 5 })
        .mockResolvedValueOnce({ groupInfo: 'AQ==', baseEpoch: 6, activeEpoch: 6 });
      ctx.delivery.submitCommit.mockResolvedValueOnce({
        accepted: false,
        reason: 'epoch_mismatch',
        currentEpoch: 6,
      });
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(await joinAsAGroup(ctx, 'g')).toEqual({ joined: false, reason: 'no_leaf_of_user' });
      expect(externalJoinStandingIn).toHaveBeenNthCalledWith(2, new Uint8Array([1]));
      expect(ctx.joinByExternalCommit).toHaveBeenCalledTimes(1);
      vi.restoreAllMocks();
    });

    it('still joins on a tree holding its own leaf', async () => {
      const ctx = makeCtx();
      served(ctx);
      ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

      expect(await joinAsAGroup(ctx, 'g')).toEqual({ joined: true });
    });

    it('a further device asking as one is refused as a further device, not as a new person', async () => {
      const ctx = makeCtx({ externalJoinStandingIn: vi.fn().mockResolvedValue('further-device') });
      served(ctx);

      expect(await joinAsAGroup(ctx, 'g')).toEqual({ joined: false, reason: 'further_device' });
    });

    it("the D1 self-join (no further-device ask) is refused on a base that lost the account's other leaf", async () => {
      const ctx = makeCtx({ externalJoinStandingIn: vi.fn().mockResolvedValue('no-leaf-of-user') });
      served(ctx);

      expect(await joinAsAGroup(ctx, 'g', { welcomeOwed: 'ask', asANewPerson: 'ask' })).toEqual({
        joined: false,
        reason: 'no_leaf_of_user',
      });
      expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
    });

    it('the D1 self-join on a base still holding the other leaf joins, as a further device', async () => {
      const ctx = makeCtx({ externalJoinStandingIn: vi.fn().mockResolvedValue('further-device') });
      // The D1 join reads its seat WITH the base: nobody owes it a Welcome.
      ctx.delivery.fetchGroupInfo.mockResolvedValue({
        groupInfo: 'AA==',
        baseEpoch: 5,
        activeEpoch: 5,
        seat: { status: 'pending', welcomeQueued: false, addInFlight: false },
      });
      ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

      expect(await joinAsAGroup(ctx, 'g', { welcomeOwed: 'ask', asANewPerson: 'ask' })).toEqual({
        joined: true,
      });
    });
  });

  it('names no entry for a device whose own leaf is in the tree', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

    expect(await joinAsking(ctx, 'g')).toEqual({ joined: true });
  });

  it('reports a build failure separately from an absent base', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.joinByExternalCommit.mockRejectedValue(new Error('join_by_external_commit: InvalidData'));

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: false, reason: 'build_failed' });
    expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
  });

  /**
   * THE TWO-WELCOME INTERLEAVING (review of #2466). A recovery started by one failed Welcome reaches
   * the join after the drain applied a SECOND Welcome for the group, under the lock the join waits
   * for. Building over the held group wrote OpenMLS's external-join group into the live group's
   * storage rows, and the refusal that followed was read as `build_failed` - which asks a member to
   * re-add a device whose leaf is healthy. Held when the lock is taken means joined, nothing built.
   */
  it('stands down, building nothing, when a Welcome installed the group while it waited for the lock', async () => {
    const held: string[] = [];
    const ctx = makeCtx({
      getLocalGroups: vi.fn(() => held),
      // The drain holds the lock first and applies the second Welcome; the join runs after it.
      runUnderMlsLock: async <T>(fn: () => Promise<T>) => {
        held.push('g');
        return fn();
      },
    });
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true, alreadyHeld: true });
    expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
    expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
    expect(ctx.forgetGroup).not.toHaveBeenCalled();
  });

  it("reads the engine's typed refusal of a held group as joined, and accuses the list that missed it", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.joinByExternalCommit.mockRejectedValue(new Error('GROUP_ALREADY_HELD: g'));

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true, alreadyHeld: true });
    expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('did not say so'));
    error.mockRestore();
  });

  it('never reads a refusal naming ANOTHER held group as joined for this one', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.joinByExternalCommit.mockRejectedValue(new Error('GROUP_ALREADY_HELD: other-group'));

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: false, reason: 'build_failed' });
    expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('the served base is for another group')
    );
    error.mockRestore();
  });

  it('gives up after exhausting the bound on a persistently busy commit lock', async () => {
    const ctx = makeCtx();
    // `concurrent_commit` is the ONE refusal the bound exists for: the base genuinely may move by
    // the next read, and here it never does.
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({
      accepted: false,
      reason: 'concurrent_commit',
      currentEpoch: 5,
    });

    expect(await externalJoin(ctx, 'g')).toEqual({
      joined: false,
      reason: 'refused',
      serverReason: 'concurrent_commit',
      serverEpoch: 5,
    });
    expect(ctx.forgetGroup).toHaveBeenCalledTimes(3);
  });

  // ── The defect this file exists for (COMM-8, production 2026-08-25) ─────────
  //
  // The base is published by a follow-up call from the device whose commit was just accepted, and
  // nothing else ever mints one. Lose that call and `activeEpoch` advances while the published base
  // does not - so the strict gate refuses every commit built on it, for ever. Retrying was not
  // merely useless: each attempt built and then discarded a fresh tree, and the same doomed commit
  // was still being submitted twenty minutes later.

  it('does not attempt a join at all when the published base is behind the group', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 1,
      activeEpoch: 2,
    });

    expect(await externalJoin(ctx, 'g')).toEqual({
      joined: false,
      reason: 'stale_base',
      baseEpoch: 1,
      serverEpoch: 2,
    });
    // The fact was available before any work was done, so none of it happens.
    expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
    expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
    expect(ctx.forgetGroup).not.toHaveBeenCalled();
    expect(ctx.delivery.fetchGroupInfo).toHaveBeenCalledTimes(1);
  });

  it('stops on the stale-base fact rather than burning the remaining attempts', async () => {
    const ctx = makeCtx();
    // A base that looked current, a commit that landed between our read and our submit, and then
    // NOBODY republishing: exactly the production sequence. Termination is the refetched fact, not
    // the attempt count - one submission, not three.
    ctx.delivery.fetchGroupInfo
      .mockResolvedValueOnce({ groupInfo: 'AA==', baseEpoch: 1, activeEpoch: 1 })
      .mockResolvedValue({ groupInfo: 'AA==', baseEpoch: 1, activeEpoch: 2 });
    ctx.delivery.submitCommit.mockResolvedValue({
      accepted: false,
      reason: 'epoch_mismatch',
      currentEpoch: 2,
    });
    ctx.getEpoch.mockReturnValue(2);

    expect(await externalJoin(ctx, 'g')).toEqual({
      joined: false,
      reason: 'stale_base',
      baseEpoch: 1,
      serverEpoch: 2,
    });
    expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(1);
    expect(ctx.forgetGroup).toHaveBeenCalledTimes(1);
  });

  // -- COMM-22 (production 2026-08-26): the joiner's OWN commit is what strands the next one ------
  //
  // COMM-8 above fixed the READER: a joiner no longer burns attempts on a base that is behind. It
  // could not fix the WRITER, and the writer is where the gap comes from - an accepted external
  // commit advances the epoch, and the base for the new one was minted by a SEPARATE follow-up call.
  // An external joiner reloads by construction, so that call was the one thing certain to be lost:
  // 14 seconds later a holder's ordinary read repaired it, long after the next joiner had given up.
  // The base now travels inside the submission, so there is no second call left to lose.

  it('publishes the base its own commit creates inside the submission, not after it', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
    // Exported from the instance the external commit was applied to, BEFORE the merge - the only
    // moment this device holds the tree for epoch 6 and can describe it to a later joiner.
    expect(ctx.exportGroupInfo).toHaveBeenCalledWith('g');
    expect(ctx.delivery.submitCommit).toHaveBeenCalledWith(
      'g',
      5,
      expect.any(String),
      ['u:d'],
      'Bwc='
    );
    // AND NOTHING FOLLOWS IT. A fire-and-forget refresh here would be the very call whose loss the
    // defect was made of, so its absence is the assertion.
    expect(ctx.refreshGroupInfo).not.toHaveBeenCalled();
  });

  it('abandons the join rather than publishing a base for the wrong epoch', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    // The instance did not land where an external commit on base 5 must land. The published base is
    // monotonic and cannot be walked back, so a blob stored under the wrong epoch would strand the
    // group for good: the join goes instead, and the caller's welcome_request fallback takes over.
    ctx.getEpoch.mockReturnValue(9);

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: false, reason: 'build_failed' });
    expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
    expect(ctx.mergePendingCommit).not.toHaveBeenCalled();
  });

  it('claims nothing about membership when the commit gate is never reached', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockRejectedValue(new Error('Commit submission HTTP error: 502'));

    // A TRANSPORT FAILURE IS NOT AN ANSWER: this used to be relabelled an epoch race and retried
    // against a server that had never been reached.
    expect(await externalJoin(ctx, 'g')).toEqual({ joined: false, reason: 'unreachable' });
    expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(1);
    // The staged external commit still goes - it cannot be cleared, and a pending one left unmerged
    // breaks every later operation on the group.
    expect(ctx.forgetGroup).toHaveBeenCalledWith('g', 0);
    expect(ctx.mergePendingCommit).not.toHaveBeenCalled();
  });

  // A 429 IS AN ANSWER, and the wait it names holds for every group of this account: the join
  // reports it typed, and the next join does not even build a commit until it has passed.
  it('reports a rate-limited join with its wait, and builds nothing more while the wait holds', async () => {
    resetCommitRateLimit();
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockRejectedValue(
      new ApiRefusalError(429, 'RATE_LIMITED', 'Commit submission HTTP error (429)', {
        retryAfterMs: 20_000,
      })
    );

    const first = await externalJoin(ctx, 'g');
    expect(first).toMatchObject({ joined: false, reason: 'rate_limited' });
    expect((first as { retryAfterMs: number }).retryAfterMs).toBeGreaterThan(19_000);
    // Refused before the gate: the commit was built in memory and is dropped, never retried.
    expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(1);
    expect(ctx.forgetGroup).toHaveBeenCalledWith('g', 0);

    const other = makeCtx();
    expect(await externalJoin(other, 'g2')).toMatchObject({
      joined: false,
      reason: 'rate_limited',
    });
    expect(other.joinByExternalCommit).not.toHaveBeenCalled();
    expect(other.delivery.submitCommit).not.toHaveBeenCalled();
    resetCommitRateLimit();
  });

  // A 409 SEAT_CLAIM_OVERTAKEN IS AN ANSWER TOO: someone else's eviction moved the group's seat
  // generation while the server asked whether this device may join, so nothing advanced and the
  // retry meets a fresh claim. Each refusal proves an eviction happened, which is what bounds it.
  it('retries at once when an unrelated eviction overtook its seat claim, and joins', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit
      .mockRejectedValueOnce(
        new ApiRefusalError(409, 'SEAT_CLAIM_OVERTAKEN', 'Commit submission HTTP error (409)')
      )
      .mockResolvedValueOnce({ accepted: true, newEpoch: 6 });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
    expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(2);
    // The refused external commit cannot be cleared, so its group goes before the retry builds anew.
    expect(ctx.forgetGroup).toHaveBeenCalledWith('g', 0);
    expect(ctx.mergePendingCommit).toHaveBeenCalledTimes(1);
  });

  it('reads the commit gate\'s EXTERNAL_ENTRY_NOT_ADMITTED as "ask a member", and never retries', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockRejectedValue(
      new ApiRefusalError(403, 'EXTERNAL_ENTRY_NOT_ADMITTED', 'Commit submission HTTP error (403)')
    );

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: false, reason: 'no_leaf_of_user' });
    // One submission only: the same commit would be refused the same, and nothing advanced.
    expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(1);
    // The refused external commit is dropped, never merged.
    expect(ctx.forgetGroup).toHaveBeenCalledWith('g', 0);
    expect(ctx.mergePendingCommit).not.toHaveBeenCalled();
  });

  it('reads the gate\'s 503 ADMISSION_UNREADABLE as an answer: a typed refusal at once, no immediate retry, never "unreachable"', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockRejectedValue(
      new ApiRefusalError(503, 'ADMISSION_UNREADABLE', 'Commit submission HTTP error (503)')
    );

    expect(await externalJoin(ctx, 'g')).toEqual({
      joined: false,
      reason: 'refused',
      serverReason: 'admission_unreadable',
    });
    // ONE submission: the recovery cadence is the retry, not a loop against a failing database.
    expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(1);
    expect(ctx.mergePendingCommit).not.toHaveBeenCalled();
  });

  it('reports a seat claim overtaken on every attempt as a typed refusal', async () => {
    const ctx = makeCtx();
    ctx.delivery.fetchGroupInfo.mockResolvedValue({
      groupInfo: 'AA==',
      baseEpoch: 5,
      activeEpoch: 5,
    });
    ctx.delivery.submitCommit.mockRejectedValue(
      new ApiRefusalError(409, 'SEAT_CLAIM_OVERTAKEN', 'Commit submission HTTP error (409)')
    );

    expect(await externalJoin(ctx, 'g')).toEqual({
      joined: false,
      reason: 'refused',
      serverReason: 'seat_claim_overtaken',
    });
    expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(3);
  });
});

/**
 * ONE DOOR AT A TIME, ASKED OF THE BASE IN HAND (channel-encryption section 20). A key group's join
 * judges its door by this device's seat as the server serves it WITH the base it would build on,
 * read there AFTER that base: an admitter's Add stores the base and writes the seat in one
 * transaction, and holds the add lock until its Welcomes are queued. The caller's own earlier read
 * could predate the Add - 11 of 11 kept rig consoles, 2026-10-25..29, where the device joined over
 * the Add and took the admitter's Welcome for a redelivery.
 */
describe('BaseMlsService.externalJoin - an owed Welcome, served with the base', () => {
  const owedOpts = { welcomeOwed: 'ask' as const };
  const joinChecking = (ctx: unknown, groupId: string): Promise<ExternalJoinOutcome> =>
    (
      BaseMlsService.prototype.externalJoin as unknown as (
        g: string,
        o: typeof owedOpts
      ) => Promise<ExternalJoinOutcome>
    ).call(ctx, groupId, owedOpts);

  /**
   * A key group whose transport serves each base WITH this device's seat, as chat-delivery does: one
   * answer per attempt, so the seat can never be older than the base it is judged against.
   */
  const keyGroup = (...answers: Array<{ baseEpoch: number; seat?: Record<string, unknown> }>) => {
    const fetch = vi.fn();
    for (const a of answers) {
      fetch.mockResolvedValueOnce({
        groupInfo: 'AA==',
        baseEpoch: a.baseEpoch,
        activeEpoch: a.baseEpoch,
        ...(a.seat ? { seat: a.seat } : {}),
      });
    }
    const ctx = makeCtx({
      distributionScopeByGroup: new Map([['g', { kind: 'workspace', workspaceId: 'w' }]]),
      distributionGroupInfo: { fetch, publish: vi.fn().mockResolvedValue({ stored: true }) },
    });
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });
    return { ctx, fetch };
  };

  it.each([
    ['welcome-queued', { status: 'pending', welcomeQueued: true, addInFlight: false }],
    ['add-in-flight', { status: 'pending', welcomeQueued: false, addInFlight: true }],
    // A queued Welcome is a fact on its own; an unread lock cannot take it away.
    ['welcome-queued', { status: 'pending', welcomeQueued: true }],
  ])('stands down on a seat served %s with the base, building nothing', async (reading, seat) => {
    const { ctx, fetch } = keyGroup({ baseEpoch: 5, seat });

    expect(await joinChecking(ctx, 'g')).toEqual({
      joined: false,
      reason: 'welcome_owed',
      reading,
    });
    // ONE read carries both: the device's own id names the seat, and no second request is made (the
    // harness has no `getDeviceMemberships` at all, so a separate seat read would throw).
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: 'w' }, 'd');
    expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
    expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
  });

  it.each([
    ['no seat served', undefined, 'none served'],
    [
      'an add lock the server could not read',
      { status: 'pending', welcomeQueued: false },
      'add lock unread',
    ],
  ])('answers seat_unreadable, not welcome_owed, on %s', async (_label, seat, said) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx } = keyGroup({ baseEpoch: 5, seat });

    expect(await joinChecking(ctx, 'g')).toEqual({ joined: false, reason: 'seat_unreadable' });
    expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).toContain(`came without a readable seat (${said})`);
    warn.mockRestore();
  });

  it.each([
    ['no seat at all', { status: 'none' }],
    ['a seat nothing follows', { status: 'pending', welcomeQueued: false, addInFlight: false }],
    ['an active seat', { status: 'active' }],
  ])('serves itself on %s', async (_label, seat) => {
    const { ctx } = keyGroup({ baseEpoch: 5, seat });

    expect(await joinChecking(ctx, 'g')).toEqual({ joined: true });
    expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(1);
  });

  it('re-reads the seat with the fresher base after an epoch race, and stands down on it', async () => {
    // THE RACE THIS CLOSES, AS A RETRY. The first attempt's base carries no Add and the seat says so;
    // its commit loses to an Add, which stored base 6 and this device's seat with it. The retry's
    // ONE read brings both, so the device stands down on base 6 instead of joining over the Add.
    const { ctx, fetch } = keyGroup(
      { baseEpoch: 5, seat: { status: 'none' } },
      { baseEpoch: 6, seat: { status: 'pending', welcomeQueued: true, addInFlight: false } }
    );
    ctx.delivery.submitCommit.mockReset();
    ctx.delivery.submitCommit.mockResolvedValueOnce({ accepted: false, reason: 'epoch_mismatch' });

    expect(await joinChecking(ctx, 'g')).toEqual({
      joined: false,
      reason: 'welcome_owed',
      reading: 'welcome-queued',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(ctx.delivery.submitCommit).toHaveBeenCalledTimes(1);
    expect(ctx.joinByExternalCommit).toHaveBeenCalledTimes(1);
  });

  it('judges no seat for a join that did not ask', async () => {
    const { ctx } = keyGroup({ baseEpoch: 5 });

    expect(await externalJoin(ctx, 'g')).toEqual({ joined: true });
  });
});

/**
 * THE FENCE IS READ AGAIN UNDER THE LOCK (`BaseMlsService.fenceCommits`, the close of the worker). The
 * join reads it at its entry, then PARKS on the key-package publication and the GroupInfo fetch with no
 * lead hold for the close to see: a close that fences meanwhile - handed over (the runner fences, then
 * waits) or lost (the runner fences and destroys at once) - must not be given a commit built after it,
 * and one built but not yet sent is dropped instead of posted.
 */
describe('BaseMlsService.externalJoin - a join parked before the lock honours a fence raised meanwhile', () => {
  const BASE = { groupInfo: 'AA==', baseEpoch: 5, activeEpoch: 5 };

  /** The ways a close raises the fence on a service it holds: the runner's own two paths. */
  const WAYS = [
    [
      'handed-over',
      async (ctx: ReturnType<typeof makeCtx>) => {
        (BaseMlsService.prototype.fenceCommits as () => void).call(ctx);
      },
    ],
    [
      'lost',
      async (ctx: ReturnType<typeof makeCtx>) => {
        const service = Object.assign(ctx, {
          exportSecret: async () => 1,
          pauseSocket: () => undefined,
          destroy: () => undefined,
          fenceCommits: BaseMlsService.prototype.fenceCommits,
        });
        const runner = createMlsHostServiceRunner({
          create: async () => service as unknown as IMlsService,
          log: () => undefined,
        });
        await runner.run({ member: 'exportSecret', args: [] }, {});
        runner.close('lost');
      },
    ],
  ] as const;

  beforeEach(() => {
    resetLeadHoldsForTests();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it.each(WAYS)(
    '%s: parked on the GroupInfo fetch, then fenced: nothing is built, nothing is sent, no hold is left',
    async (_way, fence) => {
      const ctx = makeCtx();
      let serve!: (v: unknown) => void;
      ctx.delivery.fetchGroupInfo.mockReturnValue(new Promise((resolve) => (serve = resolve)));
      const join = externalJoin(ctx, 'g').catch((e: unknown) => e);
      await vi.waitFor(() => expect(ctx.delivery.fetchGroupInfo).toHaveBeenCalled());
      await fence(ctx);
      serve(BASE);
      expect(await join).toBeInstanceOf(CommitsFencedError);
      expect(ctx.joinByExternalCommit).not.toHaveBeenCalled();
      expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
      expect(leadHoldsInFlight()).toBe(0);
    }
  );

  it.each(WAYS)(
    '%s: fenced after the commit was built, before it leaves: dropped in memory, never submitted',
    async (_way, fence) => {
      const ctx = makeCtx();
      ctx.delivery.fetchGroupInfo.mockResolvedValue(BASE);
      let built!: (v: unknown) => void;
      ctx.joinByExternalCommit.mockReturnValue(new Promise((resolve) => (built = resolve)));
      const join = externalJoin(ctx, 'g').catch((e: unknown) => e);
      await vi.waitFor(() => expect(ctx.joinByExternalCommit).toHaveBeenCalled());
      await fence(ctx);
      built({ groupId: 'g', commit: new Uint8Array([9]) });
      expect(await join).toBeInstanceOf(CommitsFencedError);
      expect(ctx.delivery.submitCommit).not.toHaveBeenCalled();
      expect(leadHoldsInFlight()).toBe(0);
    }
  );

  it('an unfenced join is unchanged (the same parked fetch, nothing raised)', async () => {
    const ctx = makeCtx();
    let serve!: (v: unknown) => void;
    ctx.delivery.fetchGroupInfo.mockReturnValue(new Promise((resolve) => (serve = resolve)));
    ctx.delivery.submitCommit.mockResolvedValue({ accepted: true, newEpoch: 6 });
    const join = externalJoin(ctx, 'g');
    await vi.waitFor(() => expect(ctx.delivery.fetchGroupInfo).toHaveBeenCalled());
    serve(BASE);
    expect(await join).toEqual({ joined: true });
  });
});
