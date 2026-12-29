// @vitest-environment happy-dom
vi.mock('$lib/utils/hex', () => ({
  saveMlsState: vi.fn().mockResolvedValue(undefined),
}));

import {
  requestReAdd,
  cancelReAdd,
  forgetProvenDeadEnds,
  provenDeadEnds,
  RECOVERY_TIMEOUT_MS,
  recoverForkedGroup,
  recoverRosterDisagreement,
  resetReAddCooldowns,
  isReAddDue,
  reAddIsInFlight,
} from './recovery';
import { NotAGroupMemberError } from '$lib/mls-client/mlsDeliveryApi';
import { MlsPerGroupScheduler } from '$lib/mls-client/mlsPerGroupScheduler';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { saveMlsState } from '$lib/utils/hex';
import { resetHistoryReconciliation, setHistoryProbeSender } from './historyReconcile';
import { purgeLocalConversationRecord } from './groupActions';
import { registerGroupFollower } from './groupFollowers';
import { enumerateNotReadyGroups, markGroupNotReady } from './notReadyRegistry';
import { noteUnresolvedPass, readUnresolvedPasses } from './unresolvedRetries';
import { retireIfEvicted } from './eviction';
import {
  hideUnopenable,
  isHiddenFromList,
  isUnopenableHere,
  loadHiddenUnopenable,
  releaseHiddenOnceActive,
  resetNoHolderReadings,
} from './noHolder.svelte';
import { isAskedAsANewPerson } from './newPersonAsk.svelte';
import {
  isKindRewriteRefused,
  noteKindRewriteRefused,
  resetKindRewriteRefused,
} from './kindRewriteRefused.svelte';
import {
  resetReportedUninvitedEntries,
  setUninvitedEntryReporter,
} from '$lib/mls-client/uninvitedEntry';

beforeEach(() => {
  vi.mocked(saveMlsState).mockClear();
  // Reboot deadline / not-ready markers persist in localStorage across tests - reset between cases.
  if (typeof localStorage !== 'undefined') localStorage.clear();
  // The recovery cooldown is module-global - reset it so throttling never leaks between cases.
  resetReAddCooldowns();
  // External-join success reconciles the group; the coalescing window is module-global, so it is
  // reset between cases or the second case in a file would silently skip its ask.
  resetHistoryReconciliation();
  probeSender.mockClear();
  setHistoryProbeSender(probeSender);
});

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * What `requestReAdd` asks of the join in a GROUP conversation (every case's default meta): a further
 * device of a member asks a member, and so does a new person - slice 3 of the admission fix-forward.
 */
const GROUP_DOOR = { asAFurtherDevice: 'ask', asANewPerson: 'ask' };
/** The D1 further-device self-join in a group: it reads the seat, and asks too as a new person. */
const D1_GROUP_DOOR = { welcomeOwed: 'ask', asANewPerson: 'ask' };

/** Every group id a case below drives, so the default account list seats the account in each. */
const SEATED_GROUPS = ['g1', 'g-dm', 'g-fork', 'g-stuck', 'ghost', 'graine-group', 'left', 'tomb'];

/** Stands in for the session-registered probe sender, which the reconciliation refuses to run without. */
const probeSender = vi.fn().mockResolvedValue(true);

function makeMls(overrides: Record<string, unknown> = {}) {
  return {
    // Default = group alive on server (neither absent nor tombstone).
    //
    // `isGroup` IS PART OF THE DEFAULT because the join now refuses to proceed without it: the
    // conversation row it must exist behind is a DM or a group, and the server row is the only
    // thing that says which. A stub omitting it puts every case on the deferral path.
    getGroupMeta: vi
      .fn()
      .mockResolvedValue({ groupId: 'mock-group', isGroup: true, deletedAt: null }),
    getGroupServerStatus: vi
      .fn()
      .mockResolvedValue({ groupId: 'mock-group', isGroup: true, deletedAt: null }),
    // Creating the conversation row ANNOUNCES it, so a frame buffered `absent-conversation` for
    // this group becomes routable at that instant.
    notifyConversationAvailable: vi.fn(),
    getLocalGroups: vi.fn().mockReturnValue([]),
    getEpoch: vi.fn().mockReturnValue(0),
    sendWelcomeRequest: vi.fn().mockResolvedValue(null),
    sendBaseRefreshRequest: vi.fn().mockResolvedValue({ noPeerOnline: false }),
    sendHistoryRequest: vi.fn().mockResolvedValue({ noPeerOnline: false }),
    // A reconciliation waits for this device's own inbound queue before asking anybody anything;
    // no case here is about the mailbox, so it is already idle.
    // No distribution group here: `reconcileGroup` asks this before anything else,
    // because a seed carrier has no history to reconcile.
    isDistributionGroup: vi.fn().mockReturnValue(false),
    noteDistributionGroup: vi.fn(),
    waitForMessageQueueIdle: vi.fn().mockResolvedValue(undefined),
    // A seat whose Welcome is queued pulls this device's own mailbox (`welcome-queued`).
    fetchPendingMessages: vi.fn().mockResolvedValue(undefined),
    // Default = external join unavailable, so tests exercise the welcome_request fallback.
    externalJoin: vi.fn().mockResolvedValue({ joined: false, reason: 'no_base_published' }),
    forgetGroup: vi.fn(),
    // A dropped state is checkpointed (`dropGroupState`) - the Remove half of a re-admission drops one.
    persistCheckpoint: vi.fn().mockResolvedValue(undefined),
    getDeviceId: vi.fn().mockReturnValue('self-device'),
    // Default = the server holds no PENDING row for this device, so no member owes it a Welcome and
    // the self-service external join is this device's to make. The rows are what separate the two
    // populations `requestReAdd` serves, so a stub that answers nothing puts every case on the
    // "could not tell" path and none of them reach the join at all.
    getDeviceMemberships: vi.fn().mockResolvedValue([]),
    // The server's ACTIVE device rows. The door no longer reads them (the join reads the tree it is
    // built on), and a case below pins that an empty answer does not let a further device in.
    getGroupMembers: vi.fn().mockResolvedValue([]),
    // Default = THIS ACCOUNT holds a seat in every group a case names. With no row for this device
    // (the default above) the seam reads the account's seat before choosing a door, and a seated
    // account keeps the self-service join; the ADM-2 cases below override it with a list that does
    // not name the group (an ask declined, its seat gone).
    getUserGroups: vi
      .fn()
      .mockResolvedValue(SEATED_GROUPS.map((groupId) => ({ groupId, name: '', isGroup: true }))),
    // The self-service join now CLEARS the roster seat it joined on, so the stub owes this call.
    // Without it the success path would reject on `undefined.catch` and every join test would pass
    // for the wrong reason.
    updateInvitationStatus: vi.fn().mockResolvedValue(undefined),
    // Our leaf is in the tree of a group we hold, unless a test says otherwise.
    isGroupActive: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

/**
 * One membership row in the shape `getDeviceMemberships` returns.
 *
 * `facts` IS OMITTED BY DEFAULT ON PURPOSE. A row carrying neither `welcomeQueued` nor `addInFlight`
 * is what a server older than those fields answers, and the rows above pin that a `pending` row is
 * still read as "owed" in that case - the behaviour every shipped client has. A test that always
 * passed the facts could not tell that branch from the new one.
 */
function membership(
  groupId: string,
  status: 'pending' | 'active',
  facts?: {
    welcomeQueued?: boolean;
    addInFlight?: boolean;
    awaitingAdmission?: boolean;
    admittedAtEpoch?: number;
  }
) {
  return {
    id: `m-${groupId}`,
    userId: 'user-a',
    deviceId: 'self-device',
    groupId,
    status,
    ...facts,
  };
}

function makeConversations(entries: Array<[string, object]> = []) {
  return new Map(entries) as any;
}

function makeDeps(overrides: Record<string, unknown> = {}) {
  return {
    mlsService: makeMls(),
    storage: null,
    userId: 'user-a',
    deviceKey: () => 'device-key-123',
    conversations: makeConversations(),
    getSelectedContact: () => null,
    setSelectedContact: vi.fn(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    deleteConversation: vi.fn().mockResolvedValue(undefined),
    // REQUIRED on `RecoveryDeps`: a landed external join announces the group ready.
    onGroupReady: vi.fn(),
    log: vi.fn(),
    ...overrides,
  } as any;
}

// ── requestReAdd ─────────────────────────────────────────────────────────────

describe('requestReAdd', () => {
  it('does not external-join a group a member already owes us a Welcome for', async () => {
    // THE REGRESSION THIS PINS COST GRP-4 ABOUT HALF ITS JOINS. An invited device whose membership
    // is still `pending` has an Add in flight for its own leaf; serving itself an external commit
    // puts two parties in the same tree, and the loser of that race is evicted by the winner's
    // duplicate-leaf repair. Nor is a welcome_request ours to send: the Welcome is on its way, and
    // a member answering one would replace the leaf the Add is writing (DUP-2, 2026-10-25).
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi
      .fn()
      .mockResolvedValue([
        membership('g1', 'pending', { welcomeQueued: false, addInFlight: true }),
      ]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('skips the pass, and accuses, on a pending row that lacks a fact', async () => {
    // Every deployed server writes both since 2026-09-03: a row without them did not answer, which is
    // "could not be read" - never a wait for a Welcome, never a licence to serve itself.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([membership('g1', 'pending')]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(deps.mlsService.fetchPendingMessages).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('lacks welcomeQueued or addInFlight')
    );
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('membership status unreadable - skipping this round')
    );
    error.mockRestore();
  });

  it('counts, durably, each pass a pending row does not answer (R-E11) - and never a transport failure', async () => {
    // A retry with no exit is evidence, kept in storage so a cold start does not reset it, and only
    // reported: nothing here ends the retry. The SERVER answered and said nothing, so the pass counts;
    // a failed read is the network, not a dead end, and counts nothing.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unanswered = makeDeps();
    unanswered.mlsService.getDeviceMemberships = vi
      .fn()
      .mockResolvedValue([membership('g-unanswered', 'pending')]);
    await requestReAdd('g-unanswered', unanswered);
    expect(readUnresolvedPasses('user-a', 'g-unanswered', 'seat-unreadable')).toBe(1);

    const offline = makeDeps();
    offline.mlsService.getDeviceMemberships = vi.fn().mockRejectedValue(new Error('offline'));
    await requestReAdd('g-offline', offline);
    expect(readUnresolvedPasses('user-a', 'g-offline', 'seat-unreadable')).toBe(0);

    // A row that DOES answer ends the count: the retry the number described is over.
    noteUnresolvedPass('user-a', 'g-answers', 'seat-unreadable');
    const answers = makeDeps();
    answers.mlsService.getDeviceMemberships = vi
      .fn()
      .mockResolvedValue([
        membership('g-answers', 'pending', { welcomeQueued: false, addInFlight: true }),
      ]);
    await requestReAdd('g-answers', answers);
    expect(readUnresolvedPasses('user-a', 'g-answers', 'seat-unreadable')).toBe(0);
    error.mockRestore();
  });

  it('does not pull the mailbox from a follower tab - the leader drains it', async () => {
    // `fetchPendingMessages` refuses a follower at a level that accuses a caller not gated on
    // leadership; this seam is that caller unless it asks first.
    const leadership = await import('$lib/mls-client/tabLeader');
    const spy = vi.spyOn(leadership, 'getTabLeadership').mockReturnValue('follower');
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      membership('g1', 'pending', {
        welcomeQueued: true,
        addInFlight: false,
        admittedAtEpoch: 3,
      }),
    ]);
    deps.mlsService.fetchPendingMessages = vi.fn().mockResolvedValue(undefined);

    await requestReAdd('g1', deps);

    expect(deps.mlsService.fetchPendingMessages).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('a follower tab does not pull, the leader drains it')
    );
    spy.mockRestore();
  });

  it('external-joins a group whose membership is already active', async () => {
    // The other half of the same discriminator: `active` is a device that joined once and may since
    // have lost its local state, which is the ONLY population external join was written for.
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([membership('g1', 'active')]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
  });

  it('a successful external join raises the group-ready seam, as a Welcome does', async () => {
    // It set the row `active` and said nothing to the outbox, so a message held while the device
    // was out waited for its own backoff (review, 2026-10-31).
    const onGroupReady = vi.fn();
    const deps = { ...makeDeps(), onGroupReady };
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([membership('g1', 'active')]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(onGroupReady).toHaveBeenCalledWith('g1');
  });

  describe("the entrant's own word for an entry no member made (admission fix-forward, slice 1)", () => {
    const sent = vi.fn().mockResolvedValue(undefined);
    beforeEach(() => {
      sent.mockClear();
      resetReportedUninvitedEntries();
      setUninvitedEntryReporter(sent);
    });
    afterEach(() => setUninvitedEntryReporter(null));

    it('reports a group entry by the seat reading that opened the door', async () => {
      const deps = makeDeps();
      deps.mlsService.getDeviceMemberships = vi
        .fn()
        .mockResolvedValue([membership('g1', 'active')]);
      deps.mlsService.externalJoin = vi
        .fn()
        .mockResolvedValue({ joined: true, enteredWithNoLeafAtEpoch: 8 });

      await requestReAdd('g1', deps);

      expect(sent).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'entrant-not-pending', groupId: 'g1', epoch: 8 })
      );
    });

    it('reports nothing for a join that entered on a leaf of its own account', async () => {
      const deps = makeDeps();
      deps.mlsService.getDeviceMemberships = vi
        .fn()
        .mockResolvedValue([membership('g1', 'active')]);
      deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

      await requestReAdd('g1', deps);

      expect(sent).not.toHaveBeenCalled();
    });
  });

  describe('a new person asks a member instead of entering a group conversation alone (admission fix-forward, slice 3)', () => {
    // THE GATE'S TEST (docs/wiki/protocols/admission-fix-forward.md#the-gate-that-lifts-the-refusal):
    // a client at the emission build, in a GROUP conversation, on a served tree that answers
    // `no-leaf-of-user`, builds no commit and asks a member - one case per seat reading that reaches
    // the door. The join answers `no_leaf_of_user` before building anything
    // (`BaseMlsService.externalJoin.test.ts`); this seam asks, and NOTHING else, whoever answers.
    const newPerson = (rows: unknown[], answer: unknown) => {
      const deps = makeDeps();
      deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue(rows);
      deps.mlsService.externalJoin = vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'no_leaf_of_user' });
      deps.mlsService.sendWelcomeRequest = vi.fn().mockResolvedValue(answer);
      return deps;
    };

    it.each([
      [
        'unhonoured-seat',
        [membership('g1', 'pending', { welcomeQueued: false, addInFlight: false })],
      ],
      ['not-pending', [membership('g1', 'active')]],
      ['no-device-row', []],
    ])(
      'on a %s seat: asks a member, builds nothing, and does not join when nobody is online',
      async (_reading, rows) => {
        const deps = newPerson(rows, { status: 'stored' });

        await requestReAdd('g1', deps);

        expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
        expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
        // A NEW PERSON'S ask, kept for every member's next connection - never `selfJoinIfNobody`: a
        // user with no leaf has nothing in the tree to vouch for it, so there is no door of its own.
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1', {
          asANewPerson: true,
        });
        // The conversation's notice says what it waits for - a member's Add.
        expect(isAskedAsANewPerson('g1')).toBe(true);
        expect(deps.mlsService.updateInvitationStatus).not.toHaveBeenCalled();
        expect(deps.onGroupReady).not.toHaveBeenCalled();
        // Still on the watchdog's cadence: the ask is put again until a member's Welcome lands.
        expect(enumerateNotReadyGroups('user-a')).toContain('g1');
        expect(deps.log).toHaveBeenCalledWith(
          expect.stringContaining("a new person's door is a member's Add, never their own commit")
        );
      }
    );

    it('asks again on the cadence, whatever the server did with the ask', async () => {
      const deps = newPerson([membership('g1', 'active')], {
        status: 'forwarded',
        target: 'user-b:web-b',
      });
      await requestReAdd('g1', deps);
      resetReAddCooldowns();
      await requestReAdd('g1', deps);
      expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
      expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(2);
    });

    it('the D1 self-join that finds no leaf of the account on its fresh base never joins, and asks once per pass', async () => {
      // The account's other leaf was removed between the two reads: the further device's self-join
      // would now be an entry no member made. One ask was already put this pass, so none is added:
      // the next pass's first join reads the same tree and asks as a new person.
      const deps = makeDeps();
      deps.mlsService.getDeviceMemberships = vi
        .fn()
        .mockResolvedValue([
          membership('g1', 'pending', { welcomeQueued: false, addInFlight: false }),
        ]);
      deps.mlsService.externalJoin = vi
        .fn()
        .mockResolvedValueOnce({ joined: false, reason: 'further_device' })
        .mockResolvedValueOnce({ joined: false, reason: 'no_leaf_of_user' });
      deps.mlsService.sendWelcomeRequest = vi
        .fn()
        .mockResolvedValue({ status: 'stored', selfJoin: true });

      await requestReAdd('g1', deps);

      expect(deps.mlsService.externalJoin).toHaveBeenNthCalledWith(2, 'g1', D1_GROUP_DOOR);
      expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(2);
      expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
      expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1', {
        selfJoinIfNobody: true,
      });
      expect(deps.mlsService.updateInvitationStatus).not.toHaveBeenCalled();
      expect(deps.log).toHaveBeenCalledWith(
        expect.stringContaining('the next pass asks as a new person')
      );

      // The next pass: the first join reads the same tree, and the new person's ask is put.
      resetReAddCooldowns();
      deps.mlsService.externalJoin = vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'no_leaf_of_user' });
      await requestReAdd('g1', deps);
      expect(deps.mlsService.sendWelcomeRequest).toHaveBeenLastCalledWith('g1', {
        asANewPerson: true,
      });
    });

    describe('the ask is recorded against the epoch pair and the seat, never a clock', () => {
      const atPair = (activeEpoch: number | undefined) =>
        vi.fn().mockResolvedValue({
          groupId: 'g1',
          isGroup: true,
          deletedAt: null,
          baseEpoch: activeEpoch,
          activeEpoch,
        });
      // THE ONE READING A RECORD IS WRITTEN FOR: a `pending` row every member's sweep reads.
      const pendingSeat = () => [
        membership('g1', 'pending', { welcomeQueued: false, addInFlight: false }),
      ];
      // Between two passes of one session only the cadence's throttle is lifted;
      // `resetReAddCooldowns` would also clear the record, as a new session does.
      let clock = 1_000_000;
      const pass = async (deps: ReturnType<typeof makeDeps>) => {
        clock += RECOVERY_TIMEOUT_MS + 1;
        vi.setSystemTime(clock);
        await requestReAdd('g1', deps);
      };
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(clock);
      });
      afterEach(() => vi.useRealTimers());

      it.each(['stored', 'forwarded'])(
        'on an unhonoured seat, a %s ask is put nothing again while the pair and the seat stand',
        async (status) => {
          const deps = newPerson(pendingSeat(), { status });
          deps.mlsService.getGroupMeta = atPair(4);
          await pass(deps);
          await pass(deps);
          await pass(deps);
          expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
          expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
          // The seat is still read on every pass: a Decline removing it ends the wait.
          expect(deps.mlsService.getDeviceMemberships).toHaveBeenCalledTimes(3);
          expect(isAskedAsANewPerson('g1')).toBe(true);
        }
      );

      it.each([
        ['not-pending', () => [membership('g1', 'active')]],
        ['no-device-row', () => []],
      ])(
        'on a %s seat no sweep reads, a forwarded ask is put again on every pass',
        async (_reading, rows) => {
          // A quiet group, one member online: the server stores nothing for a forwarded ask, and
          // the member's next sweep reads no `pending` row for this person - the ask is all there is.
          const deps = newPerson(rows(), { status: 'forwarded' });
          deps.mlsService.getGroupMeta = atPair(4);
          await pass(deps);
          await pass(deps);
          await pass(deps);
          expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(3);
          expect(isAskedAsANewPerson('g1')).toBe(true);
        }
      );

      it('asks again once the group moved, and the notice comes down until it is answered', async () => {
        const deps = newPerson(pendingSeat(), { status: 'stored' });
        deps.mlsService.getGroupMeta = atPair(4);
        await pass(deps);
        deps.mlsService.getGroupMeta = atPair(5);
        deps.mlsService.sendWelcomeRequest = vi.fn().mockResolvedValue(null);
        await pass(deps);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
        expect(deps.log).toHaveBeenCalledWith(
          expect.stringContaining(
            'moved since this device asked as a new person (4/4|unhonoured-seat -> 5/5|unhonoured-seat)'
          )
        );
        // The re-ask had no answer: no ask stands, and the notice does not claim one.
        expect(isAskedAsANewPerson('g1')).toBe(false);
      });

      it('asks again once the seat reading changed', async () => {
        const deps = newPerson(pendingSeat(), { status: 'stored' });
        deps.mlsService.getGroupMeta = atPair(4);
        await pass(deps);
        deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([]);
        await pass(deps);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
        expect(deps.log).toHaveBeenCalledWith(
          expect.stringContaining('(4/4|unhonoured-seat -> 4/4|no-device-row)')
        );
      });

      it('records nothing when the server sent no epoch pair', async () => {
        const deps = newPerson(pendingSeat(), { status: 'stored' });
        deps.mlsService.getGroupMeta = atPair(undefined);
        await pass(deps);
        await pass(deps);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
      });

      it('asks again when a peer comes online, and the notice comes down with the record', async () => {
        const deps = newPerson(pendingSeat(), { status: 'stored' });
        deps.mlsService.getGroupMeta = atPair(4);
        await pass(deps);
        forgetProvenDeadEnds(deps.log);
        expect(isAskedAsANewPerson('g1')).toBe(false);
        await pass(deps);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
        expect(isAskedAsANewPerson('g1')).toBe(true);
      });

      it('records nothing for an ask that was not put (refused, or no answer)', async () => {
        for (const answer of [{ status: 'refused', reason: 'not_a_member' }, null]) {
          resetReAddCooldowns();
          const deps = newPerson(pendingSeat(), answer);
          deps.mlsService.getGroupMeta = atPair(4);
          await pass(deps);
          await pass(deps);
          expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
          expect(isAskedAsANewPerson('g1')).toBe(false);
        }
      });

      it('the notice comes down when the group becomes joinable', async () => {
        const deps = newPerson(pendingSeat(), { status: 'stored' });
        deps.mlsService.getGroupMeta = atPair(4);
        await pass(deps);
        cancelReAdd('g1');
        expect(isAskedAsANewPerson('g1')).toBe(false);
        await pass(deps);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
      });

      it("the notice comes down when a later join is not a new person's", async () => {
        const deps = newPerson([membership('g1', 'active')], { status: 'forwarded' });
        deps.mlsService.getGroupMeta = atPair(4);
        await pass(deps);
        expect(isAskedAsANewPerson('g1')).toBe(true);
        deps.mlsService.externalJoin = vi
          .fn()
          .mockResolvedValue({ joined: false, reason: 'unreachable' });
        await pass(deps);
        expect(isAskedAsANewPerson('g1')).toBe(false);
      });
    });

    it("never in a 1:1's D1 self-join either: the peer's further device joins on the base as before", async () => {
      const deps = makeDeps({
        conversations: makeConversations([
          ['g1', { id: 'g1', name: 'Peer', lifecycle: 'pending', conversationType: 'direct' }],
        ]),
      });
      deps.mlsService.getGroupMeta = vi
        .fn()
        .mockResolvedValue({ groupId: 'g1', isGroup: false, name: '', deletedAt: null });
      deps.mlsService.getDeviceMemberships = vi
        .fn()
        .mockResolvedValue([
          membership('g1', 'pending', { welcomeQueued: false, addInFlight: false }),
        ]);
      deps.mlsService.externalJoin = vi
        .fn()
        .mockResolvedValueOnce({ joined: false, reason: 'further_device' })
        .mockResolvedValueOnce({ joined: true });
      deps.mlsService.sendWelcomeRequest = vi
        .fn()
        .mockResolvedValue({ status: 'stored', selfJoin: true });

      await requestReAdd('g1', deps);

      expect(deps.mlsService.externalJoin).toHaveBeenNthCalledWith(1, 'g1', {
        asAFurtherDevice: 'ask',
      });
      expect(deps.mlsService.externalJoin).toHaveBeenNthCalledWith(2, 'g1', { welcomeOwed: 'ask' });
      expect(deps.mlsService.updateInvitationStatus).toHaveBeenCalled();
    });

    it('never in a 1:1: the peer IS the conversation, and its own door stays open', async () => {
      const deps = makeDeps({
        conversations: makeConversations([
          ['g1', { id: 'g1', name: 'Peer', lifecycle: 'pending', conversationType: 'direct' }],
        ]),
      });
      deps.mlsService.getGroupMeta = vi
        .fn()
        .mockResolvedValue({ groupId: 'g1', isGroup: false, name: '', deletedAt: null });
      deps.mlsService.getDeviceMemberships = vi
        .fn()
        .mockResolvedValue([membership('g1', 'active')]);
      deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

      await requestReAdd('g1', deps);

      expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', { asAFurtherDevice: 'ask' });
      expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    });
  });

  describe('the direct-row invariant right after the join (review of #5363)', () => {
    async function joinNamedForAlice(tree: string[]) {
      let held = false;
      const deps = makeDeps();
      deps.mlsService.getLocalGroups = vi.fn(() => (held ? ['g1'] : []));
      deps.mlsService.getGroupMemberIdentities = vi.fn().mockResolvedValue(tree);
      deps.mlsService.getConversationKind = vi.fn().mockResolvedValue({ state: 'absent' });
      deps.mlsService.getGroupMeta = vi.fn().mockResolvedValue({
        groupId: 'g1',
        isGroup: false,
        name: 'user-a::alice',
        deletedAt: null,
      });
      deps.mlsService.getDeviceMemberships = vi
        .fn()
        .mockResolvedValue([membership('g1', 'active')]);
      deps.mlsService.externalJoin = vi.fn(async () => {
        held = true;
        return { joined: true };
      });
      await requestReAdd('g1', deps);
      return deps.conversations.get('g1');
    }

    it('a row drawn from the name BEFORE the join is re-typed once the group is held on a foreign tree', async () => {
      const row = await joinNamedForAlice(['user-a', 'mallory', 'eve']);
      expect(row?.conversationType).toBe('group');
      expect(row?.directPeerId).toBeUndefined();
    });

    it('a real 1:1 stays a DM after the join', async () => {
      const row = await joinNamedForAlice(['user-a', 'alice']);
      expect(row?.conversationType).toBe('direct');
      expect(row?.directPeerId).toBe('alice');
    });
  });

  it('a join that does not land raises no group-ready', async () => {
    const onGroupReady = vi.fn();
    const deps = { ...makeDeps(), onGroupReady };
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([membership('g1', 'active')]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: false });

    await requestReAdd('g1', deps);

    expect(onGroupReady).not.toHaveBeenCalled();
  });

  it('waits when a Welcome is actually queued for this device and this group', async () => {
    // `welcomeQueued` is the healthy half of `pending`: the Add worked, delivery is owed, and the
    // frame arrives the moment this device drains its queue. Serving ourselves an external commit
    // here is the GRP-4 race with extra steps.
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      membership('g1', 'pending', {
        welcomeQueued: true,
        addInFlight: false,
        admittedAtEpoch: 3,
      }),
    ]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });
    deps.mlsService.fetchPendingMessages = vi.fn().mockResolvedValue(undefined);

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    // The Welcome is in THIS device's mailbox, so the mailbox is pulled; asking a member for another
    // one is work done twice, and the second copy would be built on a new KeyPackage.
    expect(deps.mlsService.fetchPendingMessages).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('a Welcome is queued for this device - pulling the mailbox')
    );
    // Still on the watchdog's cadence: each pass re-reads the facts until the Welcome lands.
    expect(localStorage.getItem('mls_not_ready_since:user-a:g1')).not.toBeNull();
  });

  it('waits while a member holds the add lock, even with no Welcome queued yet', async () => {
    // THE WINDOW A QUEUED WELCOME DOES NOT COVER, and the reason `welcomeQueued` alone is not the
    // discriminator. Every Add path takes `mls:addlock:<groupId>` BEFORE writing the roster row and
    // releases it after the Welcome is queued, so "row written, Welcome not yet" is precisely when
    // the lock is held. Reading that instant as "nobody owes me anything" re-opens GRP-4.
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi
      .fn()
      .mockResolvedValue([
        membership('g1', 'pending', { welcomeQueued: false, addInFlight: true }),
      ]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    // DUP-2, 2026-10-25: the adder's answer was lost, its resubmission held the lock, and the joiner
    // - whose first frame was another member's commit - asked every member for a re-add. A member
    // finding the lock free would have REPLACED the leaf the Add had just written.
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('the wait ENDS on the facts: owed on one pass, its own external join on the next', async () => {
    // A wait with no exit is a strand. The exit is the row itself: once the lock is released with no
    // Welcome queued, the next watchdog pass reads `unhonoured-seat` and a device a commit ADMITTED
    // serves itself (a seat no commit admitted is decided on the tree its join is built on - pinned further down).
    let clock = Date.now();
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const deps = makeDeps();
      deps.mlsService.getDeviceMemberships = vi
        .fn()
        .mockResolvedValueOnce([
          membership('g1', 'pending', { welcomeQueued: false, addInFlight: true }),
        ])
        .mockResolvedValue([
          membership('g1', 'pending', {
            welcomeQueued: false,
            addInFlight: false,
            admittedAtEpoch: 4,
          }),
        ]);
      deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

      await requestReAdd('g1', deps);
      expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();

      clock += RECOVERY_TIMEOUT_MS + 1_000;
      await requestReAdd('g1', deps);
      expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
      expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });

  it('joins externally on a seat a commit admitted when neither fact holds', async () => {
    // An Add accepted, its answer lost, the adder holding no lock and no Welcome queued: the seat
    // carries `admittedAtEpoch` and the reading is `unhonoured-seat`. Joining is correct - the
    // external commit replaces the admitted leaf with the same key, in one commit
    // (`mls-core/tests/external_join.rs`) - and this pins that the seam takes that door.
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      {
        ...membership('g1', 'pending', { welcomeQueued: false, addInFlight: false }),
        admittedAtEpoch: 3,
      },
    ]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('does not wait for a Welcome it has just handled, still listed as queued', async () => {
    // The failed-Welcome recovery starts before that Welcome's ACK lands (review of #2466). The row
    // still lists it, and read as owed the device would wait a whole cadence for a spent Welcome.
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      membership('g1', 'pending', {
        welcomeQueued: true,
        addInFlight: false,
        admittedAtEpoch: 3,
      }),
    ]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });
    deps.mlsService.fetchPendingMessages = vi.fn().mockResolvedValue(undefined);

    await requestReAdd('g1', deps, { welcomeHandled: true });

    expect(deps.mlsService.fetchPendingMessages).not.toHaveBeenCalled();
    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
    // And it says what it did: a Welcome listed and read past is not "NO queued Welcome".
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('the row still lists a queued Welcome, read past')
    );
    expect(deps.log).not.toHaveBeenCalledWith(expect.stringContaining('NO queued Welcome'));
  });

  it('stands down when a second Welcome installed the group before its join took the lock', async () => {
    // THE TWO-WELCOME INTERLEAVING (review of #2466): Welcome #1 failed, this recovery read past the
    // queued Welcome #2, and the drain applied #2 before the join's lock. The join builds nothing
    // and says so; the recovery must neither ask a member to re-add a healthy leaf nor redo the
    // Welcome path's work (seat, row, history).
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      membership('g1', 'pending', {
        welcomeQueued: true,
        addInFlight: false,
        admittedAtEpoch: 3,
      }),
    ]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true, alreadyHeld: true });

    await requestReAdd('g1', deps, { welcomeHandled: true });

    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    // The seat is promoted here whichever path made the group held: when the engine held it and
    // this service's list missed it, no Welcome ran and nothing else would end the pending row.
    expect(deps.mlsService.updateInvitationStatus).toHaveBeenCalledWith(
      'self-device',
      'user-a',
      'g1',
      'active'
    );
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('the group was already held when the join took the lock')
    );
  });

  it('does not promote a held seat whose leaf is not proven in the tree (an evicted group stays held)', async () => {
    // The server promotes any unkicked, admitted seat a device reports on itself; it cannot read
    // the tree. Holding the state is not proof of membership - `isGroupActive` is.
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      membership('g1', 'pending', {
        welcomeQueued: false,
        addInFlight: false,
        admittedAtEpoch: 3,
      }),
    ]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true, alreadyHeld: true });
    deps.mlsService.isGroupActive = vi.fn().mockResolvedValue(false);

    await requestReAdd('g1', deps);

    expect(deps.mlsService.updateInvitationStatus).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('our leaf is not proven in its tree')
    );
  });

  describe('a seat no commit admitted - whose door it is (2026-10-27)', () => {
    const unadmitted = () =>
      vi
        .fn()
        .mockResolvedValue([
          membership('g1', 'pending', { welcomeQueued: false, addInFlight: false }),
        ]);

    it('a further device asks a member when the served tree says so, though the server lists no device', async () => {
      // THE DOOR IS READ OFF THE TREE THE COMMIT WOULD BE BUILT ON, never off the server's rows: the
      // rows can be empty (a stale demotion, a fresh start) while the tree still holds the user's
      // leaves, and every member's verdict reads the tree. The join answers `further_device`.
      const deps = makeDeps();
      deps.mlsService.getDeviceMemberships = unadmitted();
      deps.mlsService.getGroupMembers = vi.fn().mockResolvedValue([]);
      deps.mlsService.externalJoin = vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'further_device' });

      await requestReAdd('g1', deps);

      expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
      expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1', {
        selfJoinIfNobody: true,
      });
      expect(deps.mlsService.getGroupMembers).not.toHaveBeenCalled();
      expect(deps.log).toHaveBeenCalledWith(
        expect.stringContaining("a further device of a member - a member's Add")
      );
    });

    it('a further device whose Welcome failed names it in its ask, so the server acknowledges it first', async () => {
      const deps = makeDeps();
      deps.mlsService.getDeviceMemberships = unadmitted();
      deps.mlsService.externalJoin = vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'further_device' });

      await requestReAdd('g1', deps, { welcomeHandled: true, spentWelcomeId: 'q-welcome-1' });

      expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1', {
        selfJoinIfNobody: true,
        spentWelcomeId: 'q-welcome-1',
      });
    });

    describe('a further device asks on the cadence, whatever the server did with the ask (review of #2718)', () => {
      // DEVREVOKE-KEYGROUP (2026-10-29): the same ask went out twice, 20 s apart, for six groups.
      // No answer makes the ask durable - a forwarded one lives on one member's screen, a stored one
      // is drained to a member's screen at its next connection - so a record of "already asked" would
      // strand the device in a quiet group. The member side says its decision once instead.
      const furtherOnPair = (answer: unknown) => {
        const deps = makeDeps();
        deps.mlsService.getGroupMeta = vi.fn().mockResolvedValue({
          groupId: 'g1',
          isGroup: true,
          deletedAt: null,
          baseEpoch: 4,
          activeEpoch: 4,
        });
        deps.mlsService.getDeviceMemberships = unadmitted();
        deps.mlsService.externalJoin = vi
          .fn()
          .mockResolvedValue({ joined: false, reason: 'further_device' });
        deps.mlsService.sendWelcomeRequest =
          answer instanceof Error
            ? vi.fn().mockRejectedValue(answer)
            : vi.fn().mockResolvedValue(answer);
        return deps;
      };
      const twoPasses = async (deps: ReturnType<typeof makeDeps>) => {
        await requestReAdd('g1', deps);
        resetReAddCooldowns();
        await requestReAdd('g1', deps);
      };

      it('a STORED ask is followed, in the same pass, by the self-join (D1)', async () => {
        const deps = furtherOnPair({ status: 'stored', selfJoin: true });
        deps.mlsService.externalJoin = vi
          .fn()
          .mockResolvedValueOnce({ joined: false, reason: 'further_device' })
          .mockResolvedValueOnce({ joined: true });
        await requestReAdd('g1', deps);
        expect(deps.mlsService.externalJoin).toHaveBeenNthCalledWith(1, 'g1', GROUP_DOOR);
        expect(deps.mlsService.externalJoin).toHaveBeenNthCalledWith(2, 'g1', D1_GROUP_DOOR);
        // ONE DOOR PER ANSWER: the ask says the device joins by itself, so the server stores,
        // queues and wakes nothing that would race the join (review of #2832).
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1', {
          selfJoinIfNobody: true,
        });
        expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('selfJoinIfNobody'));
      });

      it("a FORWARDED ask lives on one member's screen, so it is put again on the cadence", async () => {
        const deps = furtherOnPair({ status: 'forwarded', target: 'user-b:web-b' });
        await twoPasses(deps);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
        expect(deps.log).toHaveBeenCalledWith(
          expect.stringContaining('forwarded to one online member')
        );
      });

      it('a failed send is said and asked again on the next pass', async () => {
        const deps = furtherOnPair(new Error('401'));
        await twoPasses(deps);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
        expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('welcome_request failed'));
      });

      it('no answer is said and asked again too', async () => {
        const deps = furtherOnPair(null);
        await twoPasses(deps);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
        expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('got no answer'));
      });
    });

    describe('D1 - a further device lets itself in when no member device is online (owner, 2026-10-31)', () => {
      const furtherThen = (answer: unknown, second: unknown) => {
        const deps = makeDeps();
        deps.mlsService.getDeviceMemberships = unadmitted();
        deps.mlsService.externalJoin = vi
          .fn()
          .mockResolvedValueOnce({ joined: false, reason: 'further_device' })
          .mockResolvedValueOnce(second);
        deps.mlsService.sendWelcomeRequest = vi.fn().mockResolvedValue(answer);
        return deps;
      };

      it('joins on a stored answer and ends the recovery like any self-service join', async () => {
        const deps = furtherThen({ status: 'stored', selfJoin: true }, { joined: true });
        await requestReAdd('g1', deps);
        expect(deps.mlsService.externalJoin).toHaveBeenLastCalledWith('g1', D1_GROUP_DOOR);
        expect(deps.mlsService.updateInvitationStatus).toHaveBeenCalledWith(
          expect.any(String),
          'user-a',
          'g1',
          'active'
        );
        expect(enumerateNotReadyGroups('user-a')).not.toContain('g1');
        expect(deps.log).toHaveBeenCalledWith(
          expect.stringContaining('joining by itself in this pass (D1)')
        );
      });

      it("reports the entrant's own word when the D1 self-join lands on a tree with no leaf of the account", async () => {
        // The account's other leaf went between the two bases: the self-join is then an entry no
        // member made, and its members write `new-person` - so the entrant must say so too, or the
        // admission gate would read zero on a legitimate producer (review of #4078).
        // This pins the SEAM (an accepted join carrying the epoch is reported); it passes on the code
        // before the fix too. The regression itself - the D1 join not reading the standing - is
        // caught in `BaseMlsService.externalJoin.test.ts`.
        const sent = vi.fn().mockResolvedValue(undefined);
        resetReportedUninvitedEntries();
        setUninvitedEntryReporter(sent);
        try {
          const deps = furtherThen(
            { status: 'stored', selfJoin: true },
            { joined: true, enteredWithNoLeafAtEpoch: 11 }
          );
          await requestReAdd('g1', deps);
          expect(sent).toHaveBeenCalledWith(
            expect.objectContaining({ kind: 'entrant-unhonoured-seat', groupId: 'g1', epoch: 11 })
          );
        } finally {
          setUninvitedEntryReporter(null);
        }
      });

      it('does not join when the ask was forwarded: the member online is the door', async () => {
        const deps = furtherThen({ status: 'forwarded', target: 'user-b:web-b' }, { joined: true });
        await requestReAdd('g1', deps);
        expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
      });

      it('does not join when the ask never reached the server, or got no answer', async () => {
        for (const answer of [new Error('offline'), null]) {
          resetReAddCooldowns();
          const deps = makeDeps();
          deps.mlsService.getDeviceMemberships = unadmitted();
          deps.mlsService.externalJoin = vi
            .fn()
            .mockResolvedValue({ joined: false, reason: 'further_device' });
          deps.mlsService.sendWelcomeRequest =
            answer instanceof Error
              ? vi.fn().mockRejectedValue(answer)
              : vi.fn().mockResolvedValue(answer);
          await requestReAdd('g1', deps);
          expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
        }
      });

      it('does not join when the server REFUSED the ask on membership, and says so once', async () => {
        // A refusal is an answer, never "nobody online": no seat, so no door of any kind - and the
        // banner reads unknown, since a refusal carries no no-holder facts.
        const deps = furtherThen({ status: 'refused', reason: 'not_a_member' }, { joined: true });
        await requestReAdd('g1', deps);
        expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
        const lines = deps.log.mock.calls.map(([l]: unknown[]) => String(l));
        expect(lines.filter((l: string) => l.includes('REFUSED (not_a_member)'))).toHaveLength(1);
        expect(lines.some((l: string) => l.includes('joining by itself'))).toBe(false);
        expect(isUnopenableHere('g1')).toBe(false);
      });

      it('waits for the Add the seat served with the base names, and asks nothing more', async () => {
        const deps = furtherThen(
          { status: 'stored', selfJoin: true },
          { joined: false, reason: 'welcome_owed', reading: 'add-in-flight' }
        );
        await requestReAdd('g1', deps);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
        expect(deps.log).toHaveBeenCalledWith(
          expect.stringContaining('add-in-flight on the seat served with the base - waiting')
        );
      });

      it('skips the round on a seat that did not answer', async () => {
        const deps = furtherThen(
          { status: 'stored', selfJoin: true },
          { joined: false, reason: 'seat_unreadable' }
        );
        await requestReAdd('g1', deps);
        expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
      });

      it('ends the recovery when the server holds no seat for us any more', async () => {
        const deps = makeDeps();
        deps.mlsService.getDeviceMemberships = unadmitted();
        deps.mlsService.externalJoin = vi
          .fn()
          .mockResolvedValueOnce({ joined: false, reason: 'further_device' })
          .mockRejectedValueOnce(new NotAGroupMemberError('g1'));
        deps.mlsService.sendWelcomeRequest = vi
          .fn()
          .mockResolvedValue({ status: 'stored', selfJoin: true });
        await requestReAdd('g1', deps);
        expect(deps.log).toHaveBeenCalledWith(
          expect.stringContaining('server holds no membership row for us')
        );
      });

      it.each([
        ['the server holds the door shut', { status: 'stored', selfJoin: false }],
        ['an older server that does not say', { status: 'stored' }],
      ])(
        'waits for a member without a second join or base fetch when %s',
        async (_label, answer) => {
          const deps = furtherThen(answer, { joined: true });
          await requestReAdd('g1', deps);
          expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
          // ONE line per pass carries both facts - no member online, the door shut (noise rule).
          const lines = deps.log.mock.calls.map(([l]: unknown[]) => String(l));
          expect(
            lines.filter((l: string) =>
              l.includes(
                "no member device online - waiting for a member's Add (the server holds the self-join shut)"
              )
            )
          ).toHaveLength(1);
          expect(lines.filter((l: string) => l.includes('no member online'))).toEqual([]);
        }
      );
    });

    it('a 1:1 peer or a demoted device joins by itself when the tree holds no other device of it', async () => {
      // THE 2026-09-03 LOOP, NOT REOPENED: the row reads the same as a further device's, but the
      // tree the join is built on says this device is its user's way in (or already its own leaf).
      const deps = makeDeps();
      deps.mlsService.getDeviceMemberships = unadmitted();
      deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

      await requestReAdd('g1', deps);

      expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
      expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
      expect(deps.log).toHaveBeenCalledWith(
        expect.stringContaining("the join's tree decides whose door it is")
      );
    });

    it('no seat for this device at all goes through the same door', async () => {
      // The account is seated, this device is not. Its own commit would enter around the member it
      // waits for - unless the tree it is built on says it is the user's only way in.
      const deps = makeDeps();
      deps.mlsService.externalJoin = vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'further_device' });

      await requestReAdd('g1', deps);

      expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
      expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1', {
        selfJoinIfNobody: true,
      });
    });
  });

  it('serves itself on an ADMITTED roster seat with no Welcome and no Add in flight', async () => {
    // THE P1 OF 2026-09-03, PINNED for the population it still covers: a seat a commit admitted whose
    // Welcome nobody delivered - no Welcome queued, no member adding. Nothing owes this device
    // anything that exists, so the self-service join is its to make. A seat no commit admitted is
    // decided by whose door it is (the cases above).
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      membership('g1', 'pending', {
        welcomeQueued: false,
        addInFlight: false,
        admittedAtEpoch: 3,
      }),
    ]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it("never serves itself on an invitation link's seat a member has not answered - it asks a member and waits", async () => {
    // THE BYPASS OF THE ADD / DECLINE BANNER (review of #2358). The link's seat carries no Welcome
    // and no add in flight - exactly the unhonoured seat above - so the joiner used to join by
    // itself within one cadence, around the member it was waiting for. The server says which seat
    // it is, and the device is told before it tries rather than learning it from a refusal.
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      membership('g1', 'pending', {
        welcomeQueued: false,
        addInFlight: false,
        awaitingAdmission: true,
      }),
    ]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    // The welcome_request is what reaches a member's `handleWelcomeRequest`, which raises the ask.
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1');
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining("awaiting a member's admission"));
  });

  it('clears the roster seat it joined on, so no member re-adds a leaf already in the tree', async () => {
    // A `pending` row is a WORK ITEM `getPendingInvitations` serves to every member. Joining by
    // external commit and leaving it behind means the next member online calls `addMember` for a
    // leaf that is already there, gets `DuplicateSignature`, and its handler kicks the live leaf.
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      membership('g1', 'pending', {
        welcomeQueued: false,
        addInFlight: false,
        admittedAtEpoch: 3,
      }),
    ]);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.updateInvitationStatus).toHaveBeenCalledWith(
      'self-device',
      'user-a',
      'g1',
      'active'
    );
  });

  it('skips the round entirely when the membership status cannot be read', async () => {
    // A THIRD ANSWER THAT IS NOT A "NO". Collapsing an unreadable status into "not pending" would
    // send the invited population back down the external-join path on exactly the conditions where
    // losing the race is likeliest. The watchdog owns the cadence, so skipping costs one cycle.
    const deps = makeDeps();
    deps.mlsService.getDeviceMemberships = vi.fn().mockRejectedValue(new Error('offline'));

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('external join success short-circuits the welcome_request fallback', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    // External join lands at the current epoch without the peer-driven history bundle, so the
    // group is reconciled. Nothing durable records that: the comparison is cheap enough to re-run
    // on the next connection, and a note written here could not be discharged from anywhere.
    // No exclusion: this is an ordinary trigger, and only a coverage chase has a reason to skip a
    // member it has already heard from.
    expect(deps.mlsService.sendHistoryRequest).toHaveBeenCalledWith('g1', { exclude: [] });
    expect(probeSender).toHaveBeenCalledWith('g1', { incomplete: false });
    // Not-ready marker cleared on success.
    expect(localStorage.getItem('mls_not_ready_since:user-a:g1')).toBeNull();
  });

  it('falls back to a welcome_request when external join is unavailable, and marks not-ready', async () => {
    const deps = makeDeps();

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1');
    // Marked in the persistent registry so the SYNC_WATCHDOG drives the cadence.
    expect(localStorage.getItem('mls_not_ready_since:user-a:g1')).not.toBeNull();
  });

  it('throttles: two immediate calls make a single recovery attempt (cooldown)', async () => {
    const deps = makeDeps();

    await requestReAdd('g1', deps);
    await requestReAdd('g1', deps);

    // The second call is within RECOVERY_TIMEOUT_MS -> throttled by the internal cooldown.
    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
  });

  it('already in WASM -> no recovery attempt (caller must forgetGroup first if forked)', async () => {
    const deps = makeDeps();
    deps.mlsService.getLocalGroups = vi.fn().mockReturnValue(['g1']);

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('group confirmed absent from server -> purges the phantom, no recovery', async () => {
    const deps = makeDeps({
      mlsService: makeMls({
        getGroupMeta: vi.fn().mockResolvedValue(null),
        getGroupServerStatus: vi.fn().mockResolvedValue('absent'),
        getLocalGroups: vi.fn().mockReturnValue([]),
      }),
      conversations: makeConversations([
        ['ghost', { id: 'ghost', name: 'Ghost', lifecycle: 'pending' }],
      ]),
    });

    await requestReAdd('ghost', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(deps.deleteConversation).toHaveBeenCalledWith('ghost');
    expect(deps.conversations.has('ghost')).toBe(false);
  });

  it('group tombstoned server-side (deletedAt) -> marks the conversation removed, no recovery', async () => {
    const deps = makeDeps({
      mlsService: makeMls({
        getGroupMeta: vi
          .fn()
          .mockResolvedValue({ groupId: 'tomb', isGroup: true, deletedAt: '2026-01-01' }),
      }),
      conversations: makeConversations([
        ['tomb', { id: 'tomb', name: 'Gone', lifecycle: 'active' }],
      ]),
    });

    await requestReAdd('tomb', deps);

    expect(deps.conversations.get('tomb')?.lifecycle).toBe('removed');
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('distribution group metadata -> registers it without creating a conversation', async () => {
    const deps = makeDeps({
      mlsService: makeMls({
        getGroupMeta: vi.fn().mockResolvedValue({
          groupId: 'graine-group',
          isGroup: true,
          deletedAt: null,
          distributionWorkspaceId: 'workspace-1',
        }),
      }),
    });

    await requestReAdd('graine-group', deps);

    expect(deps.mlsService.noteDistributionGroup).toHaveBeenCalledWith('graine-group');
    expect(deps.conversations.has('graine-group')).toBe(false);
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  // ── The refusal that used to be a retry ────────────────────────────────────
  //
  // THREE CASES, AND THE LAST TWO ARE WHY THE FIRST ONE IS TRUSTWORTHY. A 403 on the GroupInfo read
  // is the server saying we hold no membership row, which no retry and no peer can change - so it
  // ends the recovery. Before it was typed it arrived as a bare `false`, went to the welcome_request
  // fallback, and came back every minute for as long as the group existed. The negative cases pin
  // the fix from over-reaching: a failure that says NOTHING about membership must still fall back,
  // and a group that simply has no base published yet must still ask a peer.

  it('server refuses the GroupInfo read as a non-member -> retires the conversation and stops', async () => {
    const deps = makeDeps({
      mlsService: makeMls({
        externalJoin: vi.fn().mockRejectedValue(new NotAGroupMemberError('left')),
      }),
      conversations: makeConversations([
        ['left', { id: 'left', name: 'A group we are out of', lifecycle: 'active' }],
      ]),
    });

    await requestReAdd('left', deps);

    expect(deps.conversations.get('left')?.lifecycle).toBe('removed');
    // The whole point: nobody is asked to re-add us to a group whose roster refused us.
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    // And the watchdog must stop enumerating it, or the cadence outlives the answer.
    expect(localStorage.getItem('mls_not_ready_since:user-a:left')).toBeNull();
  });

  /**
   * THIS MODULE IS ADDRESSED BY GROUP ID AND READS THE ROW'S `id`, NEVER THE MAP KEY.
   *
   * No writer produces a row keyed by anything but its `id` (the "received DM keyed by the peer"
   * premise these were written on was refuted 2026-10-04, `setupMessageHandler.test.ts` pins the
   * Welcome writer). These keep a key that differs from the id on purpose: they pin that
   * `findByGroupId` finds a conversation by `id` whatever its key, for both termination and
   * idempotence.
   */
  it('retires a conversation keyed by the PEER, not by the group id', async () => {
    const deps = makeDeps({
      mlsService: makeMls({
        externalJoin: vi.fn().mockRejectedValue(new NotAGroupMemberError('g-dm')),
      }),
      conversations: makeConversations([
        ['peer-user-id', { id: 'g-dm', name: 'A DM we were removed from', lifecycle: 'active' }],
      ]),
    });

    await requestReAdd('g-dm', deps);

    expect(deps.conversations.get('peer-user-id')?.lifecycle).toBe('removed');
  });

  it('short-circuits an already-removed conversation keyed by the PEER', async () => {
    const deps = makeDeps({
      conversations: makeConversations([['peer-user-id', { id: 'g-dm', lifecycle: 'removed' }]]),
    });

    await requestReAdd('g-dm', deps);

    // Idempotence is the whole contract of step 1: a dead conversation starts no network recovery.
    expect(deps.mlsService.getGroupMeta).not.toHaveBeenCalled();
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
  });

  it('and a second call then does nothing at all - terminated by a proof, not by the throttle', async () => {
    const deps = makeDeps({
      mlsService: makeMls({
        externalJoin: vi.fn().mockRejectedValue(new NotAGroupMemberError('left')),
      }),
      conversations: makeConversations([['left', { id: 'left', lifecycle: 'active' }]]),
    });

    await requestReAdd('left', deps);
    // The cooldown is what USED to be the only thing containing this loop, so clearing it is exactly
    // how to tell a real termination from a throttled one: a proof survives the cooldown going away.
    resetReAddCooldowns();
    await requestReAdd('left', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.getGroupMeta).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('a failure that says nothing about membership still falls back to a welcome_request', async () => {
    const deps = makeDeps({
      mlsService: makeMls({
        externalJoin: vi.fn().mockRejectedValue(new Error('GroupInfo fetch HTTP error: 503')),
      }),
      conversations: makeConversations([['g1', { id: 'g1', lifecycle: 'active' }]]),
    });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1');
    expect(deps.conversations.get('g1')?.lifecycle).toBe('active');
    expect(localStorage.getItem('mls_not_ready_since:user-a:g1')).not.toBeNull();
  });

  it('already-removed conversation -> immediate no-op', async () => {
    const deps = makeDeps({
      conversations: makeConversations([['g1', { id: 'g1', lifecycle: 'removed' }]]),
    });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.getGroupMeta).not.toHaveBeenCalled();
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
  });
});

// ── An ask a member declined (ADM-2, 2026-10-25) ─────────────────────────────

describe('requestReAdd - an invitation-link ask a member declined', () => {
  // ADM-2 on alpha.4: the joiner's ask was declined, discovery removed the never-admitted row, and a
  // pass 27 s later re-created the placeholder, tried an external join the server refused (403) and
  // left the conversation listed as `removed`. The decline deletes the account's seat and its
  // device rows, so the server answers no device row AND no seat on the account's list.

  /** The server's answers once the ask was declined: no device row, the group not on the list. */
  function declined(overrides: Record<string, unknown> = {}) {
    return makeMls({
      getDeviceMemberships: vi.fn().mockResolvedValue([]),
      getUserGroups: vi.fn().mockResolvedValue([{ groupId: 'other', name: '', isGroup: true }]),
      externalJoin: vi.fn().mockRejectedValue(new NotAGroupMemberError('g1')),
      ...overrides,
    });
  }

  it('the removal cancels the retry: discovery dropping the row drops the marker the watchdog enumerates', async () => {
    const deps = makeDeps({
      conversations: makeConversations([
        ['g1', { id: 'g1', lifecycle: 'pending', awaitingAdmission: true }],
      ]),
    });
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      membership('g1', 'pending', {
        welcomeQueued: false,
        addInFlight: false,
        awaitingAdmission: true,
      }),
    ]);
    await requestReAdd('g1', deps);
    expect(enumerateNotReadyGroups('user-a')).toEqual(['g1']);

    // Discovery's never-admitted branch, on the list that no longer names the group.
    await purgeLocalConversationRecord({
      conversations: deps.conversations,
      contactKey: 'g1',
      groupId: 'g1',
      userId: 'user-a',
      deleteConversation: deps.deleteConversation,
      log: deps.log,
    });

    expect(deps.conversations.size).toBe(0);
    expect(enumerateNotReadyGroups('user-a')).toEqual([]);
  });

  it('the end is not sticky: a member who Adds the person later is waited for as any Welcome is', async () => {
    // A Decline followed by a member's own Add re-seats the person (mls-protocol, "Who admits a new
    // person"). Nothing local records the decline, so the server's word is read afresh each pass.
    const deps = makeDeps({ mlsService: declined() });
    await requestReAdd('g1', deps);
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();

    resetReAddCooldowns();
    deps.mlsService.getUserGroups = vi
      .fn()
      .mockResolvedValue([{ groupId: 'g1', name: '', isGroup: true }]);
    deps.mlsService.getDeviceMemberships = vi.fn().mockResolvedValue([
      membership('g1', 'pending', {
        welcomeQueued: true,
        addInFlight: false,
        admittedAtEpoch: 3,
      }),
    ]);
    await requestReAdd('g1', deps);

    expect(deps.mlsService.fetchPendingMessages).toHaveBeenCalled();
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('a pass that runs after the removal creates no row, joins nothing, asks nobody, and accuses nobody', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = makeDeps({ mlsService: declined() });

    await requestReAdd('g1', deps);

    expect(deps.conversations.size).toBe(0);
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(deps.mlsService.notifyConversationAvailable).not.toHaveBeenCalled();
    expect(enumerateNotReadyGroups('user-a')).toEqual([]);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('the server lists no seat for this account in the group')
    );
    expect(errors).not.toHaveBeenCalled();
    expect(warns).not.toHaveBeenCalled();
    errors.mockRestore();
    warns.mockRestore();
  });

  it('a declined seat whose row discovery has not removed yet is REMOVED, never retired as `removed`', async () => {
    const deps = makeDeps({
      mlsService: declined(),
      conversations: makeConversations([
        ['g1', { id: 'g1', lifecycle: 'pending', awaitingAdmission: true }],
      ]),
    });

    await requestReAdd('g1', deps);

    expect(deps.conversations.has('g1')).toBe(false);
    expect(deps.deleteConversation).toHaveBeenCalledWith('g1');
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
  });

  it('a conversation this device was in is retired only on the answer of the group itself, never on list absence', async () => {
    // Review of #2493 (F2): the list leaving a group out is not, alone, a removal of a row this
    // device was ever in - discovery asks the group's roster before it retires one, and so does this.
    const notAMember = new ApiRefusalError(403, 'NOT_A_MEMBER', 'getGroupUserMembers failed (403)');
    const deps = makeDeps({
      mlsService: declined({ getGroupUserMembers: vi.fn().mockRejectedValue(notAMember) }),
      conversations: makeConversations([['g1', { id: 'g1', lifecycle: 'active' }]]),
    });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.getGroupUserMembers).toHaveBeenCalledWith('g1');
    expect(deps.conversations.get('g1')?.lifecycle).toBe('removed');
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
  });

  it('an ever-in PENDING row the roster refuses is retired on that proof, and the next pass does nothing', async () => {
    // Re-review of #2493: the reducer used to KEEP a `pending` row on a proven exclusion, the pass
    // cleared its cooldown, and every sweep re-ran it for ever. Rows in this state: demoted from
    // `active` after losing state, or a placeholder of an Add whose person was removed before the
    // Welcome.
    const notAMember = new ApiRefusalError(403, 'NOT_A_MEMBER', 'getGroupUserMembers failed (403)');
    const deps = makeDeps({
      mlsService: declined({ getGroupUserMembers: vi.fn().mockRejectedValue(notAMember) }),
      conversations: makeConversations([['g1', { id: 'g1', lifecycle: 'pending' }]]),
    });

    await requestReAdd('g1', deps);
    expect(deps.conversations.get('g1')?.lifecycle).toBe('removed');
    expect(enumerateNotReadyGroups('user-a')).toEqual([]);

    resetReAddCooldowns();
    await requestReAdd('g1', deps);
    expect(deps.mlsService.getGroupMeta).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.getGroupUserMembers).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
  });

  /**
   * A RE-ADMISSION WHOSE WELCOME NEVER COMES ENDS ON THE SERVER'S ANSWER (review of #2804, F1). The
   * Remove half used to leave a `pending` row over the HELD evicted state, where this pass stands down
   * ("already in WASM") - so nothing ever asked again and nothing told the user. The Remove half now
   * drops the state, and the same row is the ordinary awaiting-Welcome one this pass ends.
   */
  it('the Remove half of a re-admission drops the state, so a server with no seat ends the row `removed`', async () => {
    const notAMember = new ApiRefusalError(403, 'NOT_A_MEMBER', 'getGroupUserMembers failed (403)');
    let held = new Set(['g1']);
    const mlsService = declined({
      getLocalGroups: vi.fn(() => [...held]),
      forgetGroup: vi.fn((id: string) => {
        held = new Set([...held].filter((g) => g !== id));
      }),
      isGroupActive: vi.fn().mockResolvedValue(false),
      getGroupUserMembers: vi.fn().mockRejectedValue(notAMember),
    });
    const deps = makeDeps({
      mlsService,
      conversations: makeConversations([['g1', { id: 'g1', lifecycle: 'active' }]]),
    });

    // The Remove commit of the re-admission this device asked for.
    await retireIfEvicted({
      mlsService,
      conversations: deps.conversations,
      groupId: 'g1',
      evidence: 'remove-commit',
      saveConversation: deps.saveConversation,
      log: deps.log,
      reAddInFlight: true,
    });
    expect(mlsService.forgetGroup).toHaveBeenCalledWith('g1', 0);
    expect(deps.conversations.get('g1')?.lifecycle).toBe('pending');

    // No Welcome; the next pass (the outbox's hold, the watchdog) reaches the server, which answers
    // that this account holds no seat - and the roster refuses it.
    await requestReAdd('g1', deps);

    expect(deps.conversations.get('g1')?.lifecycle).toBe('removed');
    expect(mlsService.externalJoin).not.toHaveBeenCalled();
    expect(enumerateNotReadyGroups('user-a')).toEqual([]);
  });

  it('a seat the account list carries but does not answer skips the round, as the first read would (F3)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = makeDeps({
      mlsService: makeMls({
        getDeviceMemberships: vi.fn().mockResolvedValue([]),
        getUserGroups: vi.fn().mockResolvedValue([
          {
            groupId: 'g1',
            name: '',
            isGroup: true,
            deviceMembership: { status: 'pending', admitted: false },
          },
        ]),
        externalJoin: vi.fn().mockResolvedValue({ joined: true }),
      }),
    });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('lacks welcomeQueued or addInFlight')
    );
    errors.mockRestore();
  });

  it('a list that left out a group whose roster still names us was stale: the pass goes on to its door', async () => {
    const deps = makeDeps({
      mlsService: declined({
        getGroupUserMembers: vi.fn().mockResolvedValue([{ userId: 'user-a' }]),
        externalJoin: vi.fn().mockResolvedValue({ joined: true }),
      }),
      conversations: makeConversations([['g1', { id: 'g1', lifecycle: 'active' }]]),
    });

    await requestReAdd('g1', deps);

    expect(deps.conversations.get('g1')?.lifecycle).toBe('active');
    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
  });

  it('a roster that does not answer retires nothing: the round is skipped', async () => {
    const deps = makeDeps({
      mlsService: declined({ getGroupUserMembers: vi.fn().mockRejectedValue(new Error('502')) }),
      conversations: makeConversations([['g1', { id: 'g1', lifecycle: 'active' }]]),
    });

    await requestReAdd('g1', deps);

    expect(deps.conversations.get('g1')?.lifecycle).toBe('active');
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(enumerateNotReadyGroups('user-a')).toEqual(['g1']);
  });

  it('ends the ask of a community member too, whose key-group trees the list never names (F1)', async () => {
    const deps = makeDeps({
      mlsService: declined({
        getUserGroups: vi.fn().mockResolvedValue([]),
        getLocalGroups: vi.fn().mockReturnValue(['key-group']),
        isDistributionGroup: vi.fn((id: string) => id === 'key-group'),
      }),
      conversations: makeConversations([
        ['g1', { id: 'g1', lifecycle: 'pending', awaitingAdmission: true }],
      ]),
    });

    await requestReAdd('g1', deps);

    expect(deps.conversations.has('g1')).toBe(false);
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(enumerateNotReadyGroups('user-a')).toEqual([]);
  });

  it('reads the device seat the account list carries when the first read had none (F3)', async () => {
    const deps = makeDeps({
      mlsService: makeMls({
        getDeviceMemberships: vi.fn().mockResolvedValue([]),
        getUserGroups: vi.fn().mockResolvedValue([
          {
            groupId: 'g1',
            name: '',
            isGroup: true,
            deviceMembership: {
              status: 'pending',
              welcomeQueued: false,
              addInFlight: false,
              admitted: false,
              awaitingAdmission: true,
            },
          },
        ]),
        externalJoin: vi.fn().mockResolvedValue({ joined: true }),
      }),
    });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1');
  });

  it('an account list that cannot be read decides nothing: the round is skipped', async () => {
    const deps = makeDeps({
      mlsService: declined({ getUserGroups: vi.fn().mockRejectedValue(new Error('HTTP 502')) }),
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    await requestReAdd('g1', deps);

    expect(deps.conversations.size).toBe(0);
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    // Still owed a recovery: the watchdog asks again on its cadence.
    expect(enumerateNotReadyGroups('user-a')).toEqual(['g1']);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('skipping this round'));
    errors.mockRestore();
  });

  it("a joiner's second device, holding no row, asks a member when the account's seat awaits one (review of #2442)", async () => {
    const deps = makeDeps({
      mlsService: makeMls({
        getDeviceMemberships: vi.fn().mockResolvedValue([]),
        getUserGroups: vi.fn().mockResolvedValue([
          {
            groupId: 'g1',
            name: '',
            isGroup: true,
            deviceMembership: null,
            awaitingAdmission: true,
          },
        ]),
        externalJoin: vi.fn().mockResolvedValue({ joined: true }),
      }),
    });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1');
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining("the account's seat awaits a member's admission")
    );
  });

  it("a seat the list says is NOT awaiting keeps a further device's own door (#2832's self-join unchanged)", async () => {
    const deps = makeDeps({
      mlsService: makeMls({
        getDeviceMemberships: vi.fn().mockResolvedValue([]),
        getUserGroups: vi.fn().mockResolvedValue([
          {
            groupId: 'g1',
            name: '',
            isGroup: true,
            deviceMembership: null,
            awaitingAdmission: false,
          },
        ]),
        externalJoin: vi.fn().mockResolvedValue({ joined: true }),
      }),
    });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
  });

  it('a seated account with no row for this device keeps its own door (the control)', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.getUserGroups).toHaveBeenCalledWith('user-a');
    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
  });
});

// ── recoverForkedGroup ─────────────────────────────────────────────────────────

describe('recoverForkedGroup', () => {
  it('forgets the forked group at the known minEpoch then re-adds it', async () => {
    const mls = makeMls({ getLocalGroups: vi.fn().mockReturnValue([]) });
    const deps = makeDeps({ mlsService: mls });

    await recoverForkedGroup('g-fork', deps, 4);

    // minEpoch rejects a stale re-Welcome from the diverged branch.
    expect(mls.forgetGroup).toHaveBeenCalledWith('g-fork', 4);
    // The forgotten group is no longer local -> requestReAdd attempts recovery (external join first).
    expect(mls.externalJoin).toHaveBeenCalledWith('g-fork', GROUP_DOOR);
  });
});

// -- recoverRosterDisagreement ------------------------------------------------

/**
 * THE POPULATION EVERY OTHER ENTRANCE SKIPS: a device holding a well-formed tree for a group whose
 * server roster row never left `pending`. `requestReAdd` returns at its own WASM guard, and the
 * SYNC_WATCHDOG calls `cancelReAdd` on it every 5 s for the same reason - so the only mechanism
 * that can see it is the sender, and the only evidence is the server's refusal.
 */
describe('recoverRosterDisagreement', () => {
  beforeEach(() => resetReAddCooldowns());

  /**
   * A STATEFUL LOCAL SET, because the whole seam turns on the forget being VISIBLE to the guard
   * that runs after it. A static `getLocalGroups` mock reports the group present for ever, so
   * `requestReAdd` returns at its WASM guard and the test passes on a fix that does nothing.
   */
  function makeMlsHolding(groupIds: string[], overrides: Record<string, unknown> = {}) {
    const held = new Set(groupIds);
    return makeMls({
      getLocalGroups: vi.fn(() => [...held]),
      forgetGroup: vi.fn((id: string) => {
        held.delete(id);
      }),
      _rejoin: (id: string) => held.add(id),
      ...overrides,
    });
  }

  it('forgets the tree the server holds no leaf for, then recovers the group', async () => {
    const mls = makeMlsHolding(['g-stuck']);
    const deps = makeDeps({ mlsService: mls });

    await recoverRosterDisagreement('g-stuck', deps);

    // The forget is what makes the seam reachable at all - without it requestReAdd returns at its
    // WASM guard, which is the whole defect.
    expect(mls.forgetGroup).toHaveBeenCalledWith('g-stuck', 0);
    // And recovery actually ran: this device is owed nothing, so it serves itself.
    expect(mls.externalJoin).toHaveBeenCalledWith('g-stuck', GROUP_DOOR);
  });

  it('waits for the Welcome a member owes us instead of joining over the top of the Add', async () => {
    const mls = makeMlsHolding(['g-stuck'], {
      getDeviceMemberships: vi
        .fn()
        .mockResolvedValue([{ groupId: 'g-stuck', status: 'pending', welcomeQueued: true }]),
    });
    const deps = makeDeps({ mlsService: mls });

    await recoverRosterDisagreement('g-stuck', deps);

    expect(mls.forgetGroup).toHaveBeenCalledWith('g-stuck', 0);
    // A pending seat with a Welcome queued is not ours to external-join: two parties would write
    // the same leaf, which is the GRP-4 kick this discriminator exists to prevent.
    expect(mls.externalJoin).not.toHaveBeenCalled();
    // Nor asked for again: the queued Welcome is the door (DUP-2).
    expect(mls.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  /**
   * WHAT THE THROTTLE ACTUALLY PROTECTS, which is not the repeated call but the repeated FORGET of
   * a tree that has since become good. The outbox re-enters on a ladder starting at 2 s, so a
   * device that rejoins between two stuck sends would have its fresh tree discarded by the very
   * seam that just repaired it.
   */
  it('does not discard a tree that has just been rejoined', async () => {
    const mls = makeMlsHolding(['g-stuck']);
    const deps = makeDeps({ mlsService: mls });

    await recoverRosterDisagreement('g-stuck', deps);
    expect(mls.forgetGroup).toHaveBeenCalledTimes(1);

    // The Welcome lands and the group is healthy again.
    (mls as unknown as { _rejoin: (id: string) => void })._rejoin('g-stuck');
    await recoverRosterDisagreement('g-stuck', deps);

    expect(mls.forgetGroup).toHaveBeenCalledTimes(1);
    expect(mls.getLocalGroups()).toContain('g-stuck');
  });

  it('leaves a group it holds no state for alone, and still drives recovery', async () => {
    const mls = makeMlsHolding([]);
    const deps = makeDeps({ mlsService: mls });

    await recoverRosterDisagreement('g-stuck', deps);

    expect(mls.forgetGroup).not.toHaveBeenCalled();
    expect(mls.externalJoin).toHaveBeenCalledWith('g-stuck', GROUP_DOOR);
  });
});

// ── cancelReAdd ────────────────────────────────────────────────────────────────

describe('cancelReAdd', () => {
  it('clears the cooldown so a later desync re-triggers immediately', async () => {
    const deps = makeDeps();

    await requestReAdd('g1', deps);
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);

    // Without cancelReAdd a second immediate call would be throttled; cancelling lets it fire again.
    cancelReAdd('g1');
    await requestReAdd('g1', deps);
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
  });
});

/**
 * A STALE BASE IS A REFUSAL NO RETRY CAN LIFT, AND IT WAS ANSWERED BY ASKING FOR THE WRONG THING.
 *
 * `externalJoin` answers `stale_base` when the published GroupInfo names an epoch the group has
 * left. Only a member holding the tree can mint a new base, so no amount of retrying helps - and
 * until 2026-09-04 this fell into the shared `welcome_request` fallback, which asks a member to
 * MUTATE the tree, take the group's add lock and replay the duplicate-leaf race, in order to obtain
 * something the requester did not need.
 *
 * Measured on production the same day: four of the forty-three groups holding a base were stale, all
 * by exactly ONE epoch, two of them since 2026-08-30 with three devices sitting `pending` on them. A
 * stale base does not drain itself - only a member's next commit republishes one, and a quiet
 * conversation has no next commit.
 */
describe('requestReAdd - a stale base asks for a republish, not for a Welcome', () => {
  const staleBase = () =>
    vi.fn().mockResolvedValue({
      joined: false,
      reason: 'stale_base',
      baseEpoch: 283,
      serverEpoch: 284,
    });

  it('asks for a base refresh and NOT for a Welcome', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = staleBase();

    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendBaseRefreshRequest).toHaveBeenCalledWith('g1');
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('names both epochs, so the log says how far behind the base is', async () => {
    const lines: string[] = [];
    const deps = makeDeps();
    deps.log = (m: string) => lines.push(m);
    deps.mlsService.externalJoin = staleBase();

    await requestReAdd('g1', deps);

    const out = lines.join(' | ');
    expect(out).toContain('283');
    expect(out).toContain('284');
  });

  it.each(['own_key_package_unverified', 'key_package_round_failed'] as const)(
    'asks NOBODY when the own KeyPackage of this device is not published (%s)',
    async (reason) => {
      // A Welcome is built from the requester's own KeyPackage: no member can answer until it exists.
      const deps = makeDeps();
      deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: false, reason });

      await requestReAdd('g1', deps);

      expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
      expect(deps.mlsService.sendBaseRefreshRequest).not.toHaveBeenCalled();
    }
  );

  it('asks NOBODY when the server rate-limited the join - a wait is not a missing seat', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'rate_limited', retryAfterMs: 30_000 });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(deps.mlsService.sendBaseRefreshRequest).not.toHaveBeenCalled();
  });

  it('asks NOBODY when the commit gate could not read its base (503) - the next pass joins again', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({
      joined: false,
      reason: 'refused',
      serverReason: 'admission_unreadable',
    });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(deps.mlsService.sendBaseRefreshRequest).not.toHaveBeenCalled();
  });

  it('still asks for a Welcome when NO base is published - that one a member CAN answer', async () => {
    // The two refusals are not the same question: nothing published means nothing to republish, and
    // a Welcome is then exactly the right favour to ask for.
    const deps = makeDeps();
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'no_base_published' });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1');
    expect(deps.mlsService.sendBaseRefreshRequest).not.toHaveBeenCalled();
  });

  it('a request that never reaches the server is logged, never thrown', async () => {
    // Best-effort by construction: the watchdog runs this seam again while the device still cannot
    // join, and each ask is forwarded to a randomly re-elected member. A swallowed branch with no
    // line is all a loss leaves.
    const lines: string[] = [];
    const deps = makeDeps();
    deps.log = (m: string) => lines.push(m);
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockRejectedValue(new Error('offline'));

    await expect(requestReAdd('g1', deps)).resolves.toBeUndefined();
    expect(lines.join(' | ')).toContain('did not reach the server');
  });

  it('says a REFUSED request is refused - never "elected" - and records it against the pair', async () => {
    const lines: string[] = [];
    const deps = makeDeps();
    deps.log = (m: string) => lines.push(m);
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.sendBaseRefreshRequest = vi
      .fn()
      .mockResolvedValue({ noPeerOnline: false, refused: 'not_a_member' });

    await requestReAdd('g1', deps);

    const out = lines.join(' | ');
    expect(out).toContain('was REFUSED (not_a_member)');
    expect(out).toContain('recorded against 283/284');
    expect(provenDeadEnds()).toEqual([['g1', '283/284']]);
  });
});

/**
 * NOBODY IS REACHABLE TO REPAIR IT, AND THAT IS AN ANSWER RATHER THAN A FAILED ATTEMPT.
 *
 * Measured on production 2026-09-12: a locked-out device ran this seam's full pass - the
 * memberships, the row, the join, the base-refresh ask - against group `4f87267a` once a minute for
 * at least twenty-seven consecutive minutes, and the server answered `NO_PEER_ONLINE members=1`
 * every single time. Its only other member had not connected since 2026-08-03; three groups on that
 * estate had been stale since 2026-08-29, 08-30 and 08-31, so this is a state and not a moment.
 *
 * What these cases pin is that the suppression is a PROOF and not a mute: it is keyed by the two
 * epochs the refusal was measured against, so it survives exactly as long as they do and ends the
 * instant either moves - whoever moved it.
 */
describe('requestReAdd - a dead end the server already proved', () => {
  /**
   * Walks the wall clock past {@link RECOVERY_TIMEOUT_MS} so the ordinary throttle lets the next
   * pass through, WITHOUT touching the dead-end record.
   *
   * `cancelReAdd` would clear both, and a case that cleared both could not tell "the proof held"
   * from "the throttle held" - which is the whole distinction these cases exist to pin. Restored in
   * `afterEach` so no other file inherits a moved clock.
   */
  let clock = Date.now();
  beforeEach(() => {
    clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
  });
  afterEach(() => {
    vi.mocked(Date.now).mockRestore();
  });
  const advanceClockPastThrottle = () => {
    clock += RECOVERY_TIMEOUT_MS + 1_000;
  };

  const staleBase = () =>
    vi.fn().mockResolvedValue({
      joined: false,
      reason: 'stale_base',
      baseEpoch: 283,
      serverEpoch: 284,
    });

  /** The server row as it reads while the base is one epoch behind. */
  const metaAt = (baseEpoch: number | null, activeEpoch: number) =>
    vi.fn().mockResolvedValue({
      groupId: 'g1',
      isGroup: true,
      deletedAt: null,
      baseEpoch,
      activeEpoch,
    });

  it('stops re-running the pass once the server says no member is reachable', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.getGroupMeta = metaAt(283, 284);
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockResolvedValue({ noPeerOnline: true });

    await requestReAdd('g1', deps);
    expect(deps.mlsService.sendBaseRefreshRequest).toHaveBeenCalledTimes(1);

    // The throttle alone would let the next pass through a minute later; the proof holds back the
    // three calls the pair already decides.
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.getDeviceMemberships).toHaveBeenCalledTimes(1);
  });

  it('KEEPS asking the one question the pair does not decide - who is online', async () => {
    // The record is a verdict about the members who are REACHABLE. Both epochs can stand still
    // while that set changes, so the election is re-asked on the ordinary cadence - one HTTP call,
    // not the four a whole pass costs. The server's own handler assumes exactly this ask: it
    // stores nothing for an offline member because "the requester re-asks on its own cadence".
    const deps = makeDeps();
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.getGroupMeta = metaAt(283, 284);
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockResolvedValue({ noPeerOnline: true });

    await requestReAdd('g1', deps);
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendBaseRefreshRequest).toHaveBeenCalledTimes(3);
  });

  it('lets the whole pass run again the moment a member is reachable, with no epoch moving', async () => {
    // THE EXIT THIS RECORD WAS MISSING. The presence edge that used to be the only other way out
    // is fired from a watchlist the chat UI assembles out of DIRECT conversations, so a GROUP -
    // which is what production measured - never put anybody on it.
    const lines: string[] = [];
    const deps = makeDeps();
    deps.log = (m: string) => lines.push(m);
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.getGroupMeta = metaAt(283, 284);
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockResolvedValue({ noPeerOnline: true });

    await requestReAdd('g1', deps);

    // A member connects. Neither epoch has moved - it has not republished anything yet.
    deps.mlsService.sendBaseRefreshRequest = vi
      .fn()
      .mockResolvedValue({ noPeerOnline: false, target: 'u:d' });
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);
    expect(lines.join(' | ')).toContain('a member is reachable again');

    // The record is gone, so the next pass is a whole pass against the unchanged pair.
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);
    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(2);
  });

  it('a REFUSED request does not repeat the whole pass - only the election is re-asked', async () => {
    // Until the refusal was recorded, every watchdog pass ran the memberships, the row, the join and
    // the ask again, to be refused again: nothing durable said it had already been asked.
    const deps = makeDeps();
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.getGroupMeta = metaAt(283, 284);
    deps.mlsService.sendBaseRefreshRequest = vi
      .fn()
      .mockResolvedValue({ noPeerOnline: false, refused: 'not_a_member' });

    await requestReAdd('g1', deps);
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.getDeviceMemberships).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.sendBaseRefreshRequest).toHaveBeenCalledTimes(3);
    expect(provenDeadEnds()).toEqual([['g1', '283/284']]);

    // A commit (re-admission) moves the pair, and the whole pass runs again.
    deps.mlsService.getGroupMeta = metaAt(283, 285);
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);
    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(2);
  });

  it('keeps the record when the re-ask is REFUSED - a refusal elected nobody', async () => {
    // Until 2026-11-01 a refusal arrived as "no answer" and read `noPeerOnline: false`, which this
    // seam takes as "the server elected one": it discharged the proof and logged a member reachable
    // again on the strength of a 403.
    const lines: string[] = [];
    const deps = makeDeps();
    deps.log = (m: string) => lines.push(m);
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.getGroupMeta = metaAt(283, 284);
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockResolvedValue({ noPeerOnline: true });

    await requestReAdd('g1', deps);

    deps.mlsService.sendBaseRefreshRequest = vi
      .fn()
      .mockResolvedValue({ noPeerOnline: false, refused: 'not_a_member' });
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);

    const out = lines.join(' | ');
    expect(out).toContain('re-ask was REFUSED (not_a_member)');
    expect(out).not.toContain('a member is reachable again');
    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(provenDeadEnds()).toEqual([['g1', '283/284']]);
  });

  it('keeps the record when the re-ask never reached the server', async () => {
    // Silence proves nothing about who is reachable, and reading it as "somebody is" would send
    // the whole pass back out on exactly the network conditions that dropped the packet.
    const lines: string[] = [];
    const deps = makeDeps();
    deps.log = (m: string) => lines.push(m);
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.getGroupMeta = metaAt(283, 284);
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockResolvedValue({ noPeerOnline: true });

    await requestReAdd('g1', deps);

    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockRejectedValue(new Error('offline'));
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);

    expect(lines.join(' | ')).toContain('the dead end stands, nothing was learnt');
    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
  });

  it('tries again the moment either epoch moves', async () => {
    const lines: string[] = [];
    const deps = makeDeps();
    deps.log = (m: string) => lines.push(m);
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.getGroupMeta = metaAt(283, 284);
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockResolvedValue({ noPeerOnline: true });

    await requestReAdd('g1', deps);

    // A member came back and repaired the base on its own connection: `baseEpoch` caught up.
    deps.mlsService.getGroupMeta = metaAt(284, 284);
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({ joined: true });
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(lines.join(' | ')).toContain('the group moved since nobody could repair it');
  });

  it('records nothing when a member WAS reachable - that ask is worth repeating', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.getGroupMeta = metaAt(283, 284);
    deps.mlsService.sendBaseRefreshRequest = vi
      .fn()
      .mockResolvedValue({ noPeerOnline: false, target: 'u:d' });

    await requestReAdd('g1', deps);
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);

    // Somebody is working on it, and each ask re-elects a member - so the cadence stands.
    expect(deps.mlsService.sendBaseRefreshRequest).toHaveBeenCalledTimes(2);
  });

  it('records nothing against a server that does not send the epochs', async () => {
    // A client talking to an older server cannot see the state change, so it cannot hold a proof
    // about it either - reading a missing epoch as 0 is the silent arithmetic `classifyBase`
    // refuses for the same reason.
    const deps = makeDeps();
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.getGroupMeta = vi
      .fn()
      .mockResolvedValue({ groupId: 'g1', isGroup: true, deletedAt: null });
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockResolvedValue({ noPeerOnline: true });

    await requestReAdd('g1', deps);
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendBaseRefreshRequest).toHaveBeenCalledTimes(2);
  });

  it('a request that never reached the server proves nothing about who is reachable', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = staleBase();
    deps.mlsService.getGroupMeta = metaAt(283, 284);
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockRejectedValue(new Error('offline'));

    await requestReAdd('g1', deps);
    advanceClockPastThrottle();
    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendBaseRefreshRequest).toHaveBeenCalledTimes(2);
  });
});

/**
 * The promotion after a successful external join finds the row by `id` and saves it by the key it
 * found. Every writer keys a row by its `id` (audited 2026-10-04, `docs/wiki/frontend/modules/chat.md`),
 * so the first case below is a state no writer produces today; it pins that the lookup and the save
 * stay right if one ever does.
 */
describe('requestReAdd - the promotion after a successful external join', () => {
  const joined = () =>
    makeMls({
      getDeviceMemberships: vi.fn().mockResolvedValue([membership('g1', 'active')]),
      externalJoin: vi.fn().mockResolvedValue({ joined: true }),
    });

  it('promotes a conversation keyed by the PEER USER ID, and saves it by that key', async () => {
    const deps = makeDeps({
      mlsService: joined(),
      conversations: makeConversations([['peer-user-42', { id: 'g1', lifecycle: 'pending' }]]),
    });

    await requestReAdd('g1', deps);

    expect(deps.conversations.get('peer-user-42').lifecycle).toBe('active');
    expect(deps.saveConversation).toHaveBeenCalledWith('peer-user-42');
    // The groupId is NOT a key here, and writing under it would leave the real row pending while
    // adding a second, unreachable one.
    expect(deps.conversations.has('g1')).toBe(false);
  });

  it('promotes a conversation keyed by its own groupId, which is the other convention', async () => {
    const deps = makeDeps({
      mlsService: joined(),
      conversations: makeConversations([['g1', { id: 'g1', lifecycle: 'pending' }]]),
    });

    await requestReAdd('g1', deps);

    expect(deps.conversations.get('g1').lifecycle).toBe('active');
    expect(deps.saveConversation).toHaveBeenCalledWith('g1');
  });

  it('writes nothing when the conversation is already active - the common case is free', async () => {
    const deps = makeDeps({
      mlsService: joined(),
      conversations: makeConversations([['peer-user-42', { id: 'g1', lifecycle: 'active' }]]),
    });

    await requestReAdd('g1', deps);

    expect(deps.saveConversation).not.toHaveBeenCalled();
  });

  it('creates the conversation row BEFORE publishing the leaf, never after it', async () => {
    // THE ORDER IS THE ASSERTION, and a test that only checked the row exists AFTERWARDS would pass
    // on the defect: it did exist afterwards - five seconds afterwards, created by a different
    // sweep - and the member's history answer arrived in between and was buffered
    // `absent-conversation` (HEAL-REVOKE-4, 2026-09-06). `externalJoin` is the instant this device
    // becomes addressable, so what the map holds AT THAT CALL is the whole question.
    const deps = makeDeps({ mlsService: joined(), conversations: makeConversations() });
    let rowsWhenTheLeafWentOut = -1;
    deps.mlsService.externalJoin = vi.fn(async () => {
      rowsWhenTheLeafWentOut = deps.conversations.size;
      return { joined: true };
    });

    await requestReAdd('g1', deps);

    expect(rowsWhenTheLeafWentOut).toBe(1);
    expect(deps.conversations.get('g1').id).toBe('g1');
    // And it is persisted, so a reload cannot re-open the window the join just closed.
    expect(deps.saveConversation).toHaveBeenCalledWith('g1');
  });

  it('caps the retry rate when the server row cannot be read, though it made no attempt', async () => {
    // THE WATCHDOG CALLS THIS SEAM EVERY FIVE SECONDS. Deferring the join is right; deferring it
    // without arming the cooldown turns an unreachable server into two HTTP round trips every five
    // seconds, for as long as it stays unreachable. The throttle is the only thing between the two.
    const deps = makeDeps({ mlsService: joined(), conversations: makeConversations() });
    deps.mlsService.getGroupMeta = vi.fn().mockResolvedValue(null);
    deps.mlsService.getGroupServerStatus = vi.fn().mockResolvedValue('error');

    await requestReAdd('g1', deps);
    await requestReAdd('g1', deps);

    // One probe, not two: the second call is refused by the cooldown before it asks anything.
    expect(deps.mlsService.getGroupMeta).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
  });

  it('does not join at all when no row can be built, rather than joining anyway', async () => {
    // A DM whose peer the roster cannot name yet has no row that can be created, so this device
    // must not become reachable for it. The watchdog re-invokes on its cadence; joining first would
    // buy nothing but the window above.
    const deps = makeDeps({
      mlsService: joined(),
      conversations: makeConversations(),
    });
    deps.mlsService.getGroupMeta = vi
      .fn()
      .mockResolvedValue({ groupId: 'g1', isGroup: false, name: '', deletedAt: null });
    deps.mlsService.getGroupUserMembers = vi.fn().mockResolvedValue([{ userId: 'user-a' }]);

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.conversations.size).toBe(0);
  });

  it('stops recovering a group this device owes the server an exit for', async () => {
    // Rejoining a group the user deleted is the DEL-10 resurrection with the halves swapped: the
    // row is refused (correctly), so the join would make this device a member of a group nothing
    // can route for, for ever. Terminating on the owed-exit row is a proof, not a timeout.
    const deps = makeDeps({
      mlsService: joined(),
      conversations: makeConversations(),
      storage: {
        getPendingGroupExits: vi
          .fn()
          .mockResolvedValue([{ groupId: 'g1', kind: 'delete', requestedAt: 1 }]),
      },
    });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.conversations.size).toBe(0);
  });
});

describe('isReAddDue - the cooldown, read instead of learnt by failing', () => {
  let clock = Date.now();
  beforeEach(() => {
    clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
  });
  afterEach(() => {
    vi.mocked(Date.now).mockRestore();
  });

  it('says yes about a group nothing has ever attempted', () => {
    expect(isReAddDue('never-seen')).toBe(true);
  });

  it('agrees with the throttle the seam actually applies', async () => {
    const deps = makeDeps();
    await requestReAdd('g1', deps);

    expect(isReAddDue('g1')).toBe(false);

    clock += RECOVERY_TIMEOUT_MS + 1;
    expect(isReAddDue('g1')).toBe(true);
  });

  it('reports due again as soon as a join clears the cooldown', async () => {
    const deps = makeDeps();
    await requestReAdd('g1', deps);
    cancelReAdd('g1');

    expect(isReAddDue('g1')).toBe(true);
  });

  it('does not silence a reactive caller: asking early still logs the throttle', async () => {
    // The SYNC_WATCHDOG reads the predicate because it DRIVES the cadence. Every other caller
    // arrives with new information, and the rate at which it arrives is worth measuring - so the
    // seam must keep accusing when one of them is early.
    const deps = makeDeps();
    await requestReAdd('g1', deps);
    deps.log = vi.fn();

    await requestReAdd('g1', deps);

    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('throttled'));
  });
});

/**
 * R-D10 - ONE SERVER ANSWER, TWO RECORDS, AND ONE EDGE THAT REACHED ONLY ONE OF THEM.
 *
 * `no_peer_online` is a single fact: the server read the roster and found nobody online to forward
 * to. This device writes it down twice, and the two records are NOT one map - `noRepairerAt` is a
 * proof keyed by the pair of epochs it was taken against, `historyReconcile`'s `deferred` is a note
 * that an ask never went out. What they share is the EDGE that negates the answer, and only the
 * second was discharged by it.
 *
 * **The premise that made that look safe was false.** The record's own doc said nothing about the
 * answer could change while both epochs stood still - but the set it describes is the set of members
 * who are ONLINE, and a member connecting changes it with neither number moving. What actually
 * saved the group was a fact on the OTHER device: `initializeConnection` republishes a stale base
 * for every group that device holds, so a returning holder moves `baseEpoch` itself. That shipped on
 * 2026-09-04, `minClientVersion` does not require it, and a republish that fails is logged and
 * nothing more. An exit that rests on what the far side is running is not an exit.
 *
 * Measured on production 2026-09-12: group `4f87267a` asked once a minute for twenty-seven
 * consecutive minutes and the server answered `NO_PEER_ONLINE members=1` to every one - its only
 * other member had not connected since 2026-08-03. The record is what stopped that storm, and this
 * block is what makes sure it ends when that member finally arrives.
 */
describe('a peer coming back online discharges the proof that nobody could repair (R-D10)', () => {
  let clock = Date.now();
  beforeEach(() => {
    clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
  });
  afterEach(() => {
    vi.mocked(Date.now).mockRestore();
  });

  /** A device locked out of `g1` by a base one epoch behind, with nobody online to republish it. */
  const lockedOut = () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'stale_base', baseEpoch: 283, serverEpoch: 284 });
    deps.mlsService.getGroupMeta = vi.fn().mockResolvedValue({
      groupId: 'g1',
      isGroup: true,
      deletedAt: null,
      baseEpoch: 283,
      activeEpoch: 284,
    });
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockResolvedValue({ noPeerOnline: true });
    return deps;
  };

  it('the ask goes out again on the next pass, with neither epoch moved', async () => {
    const deps = lockedOut();
    await requestReAdd('g1', deps);
    expect(provenDeadEnds()).toEqual([['g1', '283/284']]);

    // THE WHOLE DEFECT. Without this the group waits for a number to move, and the only thing that
    // moves one is the returning member running a repair this device cannot require of it.
    forgetProvenDeadEnds(deps.log);
    clock += RECOVERY_TIMEOUT_MS + 1_000;
    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendBaseRefreshRequest).toHaveBeenCalledTimes(2);
    expect(provenDeadEnds()).toEqual([['g1', '283/284']]);
  });

  it('the THROTTLE is not discharged with it - a presence flap is not a licence to ask', async () => {
    const deps = lockedOut();
    await requestReAdd('g1', deps);

    // Three edges inside one cooldown. The record goes each time; the pass does not.
    forgetProvenDeadEnds(deps.log);
    await requestReAdd('g1', deps);
    forgetProvenDeadEnds(deps.log);
    await requestReAdd('g1', deps);

    // `lastReAddAt` answers "how often may this device ask", which no peer's arrival changes.
    expect(deps.mlsService.sendBaseRefreshRequest).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
  });

  it('says how many groups it just un-stuck, and nothing at all when there are none', async () => {
    const lines: string[] = [];
    const log = (m: string) => lines.push(m);

    // A dead end that ends in silence is indistinguishable from one that was never entered - and an
    // edge that fires every ten seconds must not narrate a map that is empty.
    forgetProvenDeadEnds(log);
    expect(lines).toEqual([]);

    const deps = lockedOut();
    await requestReAdd('g1', deps);
    forgetProvenDeadEnds(log);

    expect(lines.join(' | ')).toContain('a peer came back online - 1 group(s)');
  });

  it('sessionAuth discharges BOTH records of "nobody was online"', async () => {
    // WHY A SOURCE TEST (WP-T5: keep). Both discharges are driven above; that the session's one
    // peers-online edge calls BOTH is a wiring statement in `sessionAuth`, which runs only over a
    // live MLS client, store and gateway - a harness for it would assert its own mocks.
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(
      join(process.cwd(), 'src', 'lib', 'composables', 'session', 'sessionAuth.ts'),
      'utf8'
    );
    const edge = src.slice(src.indexOf('onPeersCameOnline(() => {'));
    const body = edge.slice(0, edge.indexOf('\n    });'));

    // One answer, two records. The history reconciliations wait on their own trees
    // (`setPeerWaitArmer`, over `whenAnyComesOnline`); the dead ends are discharged by this edge.
    expect(src).toContain('setPeerWaitArmer(\n      memberWaitArmer({');
    expect(src).toContain('watch: (users, retry) => whenAnyComesOnline(users, retry)');
    expect(body).toContain('forgetProvenDeadEnds(');
  });
});

/**
 * THE ENTRY'S EXISTENCE, NOT ITS AGE.
 *
 * `lastReAddAt` answers two questions that must not be confused. `isReAddDue` reads its AGE - how
 * often may this device ask - and that is a rate limit, which is a clock. `reAddIsInFlight` reads
 * whether there is an entry at all: written when this device commits to an attempt, deleted the
 * moment a Welcome or an external join lands. A clock cannot say whether the Remove commit in hand
 * is the first half of our own re-admission, and that decision must not be taken by one.
 */
describe('reAddIsInFlight - the fact that separates our own repair from an eviction', () => {
  let clock = Date.now();
  beforeEach(() => {
    clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
  });
  afterEach(() => {
    vi.mocked(Date.now).mockRestore();
  });

  it('answers no about a group this device never asked about - the shape of a real eviction', () => {
    expect(reAddIsInFlight('never-seen')).toBe(false);
  });

  it('answers yes from the moment an attempt is made', async () => {
    await requestReAdd('g1', makeDeps());

    expect(reAddIsInFlight('g1')).toBe(true);
  });

  it('outlives the cooldown, because the Welcome is what ends it and not the clock', async () => {
    await requestReAdd('g1', makeDeps());

    clock += RECOVERY_TIMEOUT_MS + 1;
    // Due for another attempt, and STILL in flight: the first one was never answered.
    expect(isReAddDue('g1')).toBe(true);
    expect(reAddIsInFlight('g1')).toBe(true);
  });

  it('ends when the Welcome lands', async () => {
    await requestReAdd('g1', makeDeps());
    cancelReAdd('g1');

    expect(reAddIsInFlight('g1')).toBe(false);
  });
});

// ── D5: the banner is read off one answer's facts, never off a pending state ─────────────────────

describe('requestReAdd - the no-holder banner (D5)', () => {
  const STALE = { baseEpoch: 3, activeEpoch: 5 };
  const NOTHING_ON_ITS_WAY = {
    status: 'pending',
    welcomeQueued: false,
    addInFlight: false,
  } as const;
  /** No other user's device holds it and is alive, and no wake went out. */
  const GONE = { liveHolderDevices: 0, wakeSent: false };
  const noBase = (answer: unknown) => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'no_base_published' });
    deps.mlsService.sendWelcomeRequest =
      answer instanceof Error
        ? vi.fn().mockRejectedValue(answer)
        : vi.fn().mockResolvedValue(answer);
    return deps;
  };

  beforeEach(() => {
    resetNoHolderReadings();
    resetReAddCooldowns();
  });

  it('is raised on the full fact set, and taken down by the next answer that differs', async () => {
    await requestReAdd(
      'g1',
      noBase({ status: 'stored', facts: { base: null, seat: NOTHING_ON_ITS_WAY, holders: GONE } })
    );
    expect(isUnopenableHere('g1')).toBe(true);

    resetReAddCooldowns();
    await requestReAdd('g1', noBase({ status: 'forwarded', target: 'user-b:web-b' }));
    expect(isUnopenableHere('g1')).toBe(false);
  });

  it.each([
    ['a stored ask with no facts (an older server)', { status: 'stored' }],
    ['a forwarded ask (a member device is online)', { status: 'forwarded', target: 'u:d' }],
    ['no answer', null],
    ['a transport error', new Error('offline')],
    [
      'a queued Welcome',
      {
        status: 'stored',
        facts: {
          base: null,
          seat: { status: 'pending', welcomeQueued: true, addInFlight: false },
          holders: GONE,
        },
      },
    ],
    [
      'an Add in flight',
      {
        status: 'stored',
        facts: {
          base: STALE,
          seat: { status: 'pending', welcomeQueued: false, addInFlight: true },
          holders: GONE,
        },
      },
    ],
    [
      'an add lock that was not read',
      {
        status: 'stored',
        facts: { base: null, seat: { status: 'pending', welcomeQueued: false }, holders: GONE },
      },
    ],
    [
      'a current base (the device lets itself in)',
      {
        status: 'stored',
        facts: { base: { baseEpoch: 5, activeEpoch: 5 }, seat: NOTHING_ON_ITS_WAY, holders: GONE },
      },
    ],
    [
      'a member who still holds it and is alive (a slow group)',
      {
        status: 'stored',
        facts: {
          base: null,
          seat: NOTHING_ON_ITS_WAY,
          holders: { liveHolderDevices: 1, wakeSent: false },
        },
      },
    ],
    [
      'a wake this answer sent to member phones',
      {
        status: 'stored',
        facts: {
          base: null,
          seat: NOTHING_ON_ITS_WAY,
          holders: { liveHolderDevices: 0, wakeSent: true },
        },
      },
    ],
  ])('is not raised for %s', async (_label, answer) => {
    await requestReAdd('g1', noBase(answer));
    expect(isUnopenableHere('g1')).toBe(false);
  });

  it('reads the facts of a base-refresh answer too, and drops them when the group joins', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = vi.fn().mockResolvedValue({
      joined: false,
      reason: 'stale_base',
      baseEpoch: 3,
      serverEpoch: 5,
    });
    deps.mlsService.sendBaseRefreshRequest = vi.fn().mockResolvedValue({
      noPeerOnline: true,
      facts: { base: STALE, seat: NOTHING_ON_ITS_WAY, holders: GONE },
    });
    await requestReAdd('g1', deps);
    expect(isUnopenableHere('g1')).toBe(true);

    cancelReAdd('g1');
    expect(isUnopenableHere('g1')).toBe(false);
  });
});

describe('requestReAdd - an ask the server answers from our own seat (admit_redundant)', () => {
  // M2 of the review of #4392: an ACTIVE seat whose device lost its state was re-added by nobody -
  // each member's Add was refused `admit_redundant` (active), one KeyPackage per cadence, for ever.
  // The ask route now answers it itself, and the device demotes its own seat AT THE STAMP the answer
  // read, and asks once more. MF1 of the third review: it never undoes a join - not one this engine
  // holds, and not one the server recorded after the answer.
  const ACTIVE = { status: 'answered', cause: 'active', seatStamp: '1733150000123456' } as const;
  const answering = (...answers: unknown[]) => {
    const deps = makeDeps();
    const ask = vi.fn();
    for (const a of answers) ask.mockResolvedValueOnce(a);
    deps.mlsService.sendWelcomeRequest = ask;
    deps.mlsService.runUnderGroupHold = vi.fn(
      (_groupId: string, fn: (lend: <R>(r: () => Promise<R>) => Promise<R>) => Promise<unknown>) =>
        fn((request) => request())
    ) as typeof deps.mlsService.runUnderGroupHold;
    deps.mlsService.updateInvitationStatus = vi.fn().mockResolvedValue({ kind: 'reported' });
    return deps;
  };
  const demotions = (deps: ReturnType<typeof makeDeps>) =>
    (deps.mlsService.updateInvitationStatus as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => c[3] === 'pending'
    );

  beforeEach(() => {
    resetNoHolderReadings();
    resetReAddCooldowns();
  });

  it("'active': demotes its own seat AT THE ANSWER'S STAMP, then asks again in the same pass", async () => {
    const deps = answering(ACTIVE, { status: 'forwarded', target: 'ua:da' });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.updateInvitationStatus).toHaveBeenCalledWith(
      'self-device',
      'user-a',
      'g1',
      'pending',
      { seatStamp: '1733150000123456' }
    );
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
  });

  it("THE PASS RACED THE JOIN: 'active' while the engine now HOLDS the group - read under the MLS lock - nothing demoted", async () => {
    const deps = answering(ACTIVE);
    // The member's Welcome installed while this pass was asking: the group is held when the lock is taken.
    let held: string[] = [];
    deps.mlsService.getLocalGroups = vi.fn(() => held);
    deps.mlsService.runUnderGroupHold = vi.fn(
      async (
        _groupId: string,
        fn: (lend: <R>(r: () => Promise<R>) => Promise<R>) => Promise<unknown>
      ) => {
        held = ['g1'];
        return fn((request) => request());
      }
    ) as typeof deps.mlsService.runUnderGroupHold;

    await requestReAdd('g1', deps);

    expect(demotions(deps)).toHaveLength(0);
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('HOLDS the group'));
  });

  it('A WELCOME INSTALL DURING THE HELD CHECK WAITS FOR THE DEMOTION ANSWER, then its join report re-activates the seat', async () => {
    // The real mutex: the check and the demotion are one hold, the install takes the same mutex.
    const scheduler = new MlsPerGroupScheduler('web');
    const deps = answering(ACTIVE);
    let held: string[] = [];
    deps.mlsService.getLocalGroups = vi.fn(() => held);
    deps.mlsService.runUnderMlsLock = <T>(fn: () => Promise<T>) => scheduler.runUnderMlsLock(fn);
    deps.mlsService.runUnderGroupHold = <T>(
      groupId: string,
      fn: (lend: <R>(request: () => Promise<R>) => Promise<R>) => Promise<T>
    ) =>
      scheduler.runCommitUnderMlsLock(groupId, () =>
        fn((request) => scheduler.lendMlsLockWhile(groupId, request))
      );
    // The server's seat, at its stamp: a demotion applies only to the seat the answer read.
    const seat: { status: 'active' | 'pending'; stamp: string } = {
      status: 'active',
      stamp: ACTIVE.seatStamp,
    };
    const order: string[] = [];
    let answerDemotion!: () => void;
    let install: Promise<void> | null = null;
    deps.mlsService.updateInvitationStatus = vi.fn(
      async (
        _d: string,
        _u: string,
        _g: string,
        status: 'pending' | 'active',
        opts?: { seatStamp?: string }
      ) => {
        if (status === 'active') {
          seat.status = 'active';
          seat.stamp = 'after-the-join';
          order.push('join reported');
          return { kind: 'reported' as const };
        }
        // The member's Welcome arrives while the demotion is on the network: its install asks the mutex.
        install = deps.mlsService
          .runUnderMlsLock(async () => {
            order.push('welcome installed');
            held = ['g1'];
          })
          .then(async () => {
            await deps.mlsService.updateInvitationStatus('self-device', 'user-a', 'g1', 'active');
          });
        await new Promise<void>((resolve) => (answerDemotion = resolve));
        if (opts?.seatStamp !== seat.stamp) {
          return { kind: 'refused' as const, status: 409, code: 'SEAT_CHANGED', reason: null };
        }
        seat.status = 'pending';
        order.push('demotion answered');
        return { kind: 'reported' as const };
      }
    ) as typeof deps.mlsService.updateInvitationStatus;
    deps.mlsService.sendWelcomeRequest = vi
      .fn()
      .mockResolvedValueOnce(ACTIVE)
      .mockResolvedValueOnce({ status: 'forwarded', target: 'ua:da' });

    const pass = requestReAdd('g1', deps);
    await vi.waitFor(() => expect(install).not.toBeNull());
    // Held off by the mutex: nothing installed while the demotion has no answer.
    await Promise.resolve();
    expect(order).toEqual([]);
    answerDemotion();
    await pass;
    await install;

    expect(order).toEqual(['demotion answered', 'welcome installed', 'join reported']);
    expect(seat.status).toBe('active');
  });

  it('A FOLLOWER TAB neither joins nor asks: its copy never holds what the leader joined since it loaded', async () => {
    const leadership = await import('$lib/mls-client/tabLeader');
    const spy = vi.spyOn(leadership, 'getTabLeadership').mockReturnValue('follower');
    const deps = answering(ACTIVE);

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(demotions(deps)).toHaveLength(0);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('the leader tab recovers it'));
    spy.mockRestore();
  });

  it("'active' answered in a FOLLOWER TAB demotes nothing - its copy cannot prove the group lost", async () => {
    const leadership = await import('$lib/mls-client/tabLeader');
    const spy = vi.spyOn(leadership, 'getTabLeadership').mockReturnValue('leader');
    const deps = answering();
    // The tab is a follower by the time the answer is read (the leadership moved during the ask).
    deps.mlsService.sendWelcomeRequest = vi.fn(async () => {
      spy.mockReturnValue('follower');
      return ACTIVE;
    });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.runUnderGroupHold).not.toHaveBeenCalled();
    expect(demotions(deps)).toHaveLength(0);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('in a follower tab'));
    spy.mockRestore();
  });

  it('a seat written since the answer (SEAT_CHANGED) is not demoted, and no second ask goes out', async () => {
    const deps = answering(ACTIVE);
    deps.mlsService.updateInvitationStatus = vi
      .fn()
      .mockResolvedValue({ kind: 'refused', status: 409, code: 'SEAT_CHANGED', reason: null });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('SEAT_CHANGED'));
  });

  it("'active' with no stamp: not demoted - a demotion without one could undo a join", async () => {
    const deps = answering({ status: 'answered', cause: 'active' });

    await requestReAdd('g1', deps);

    expect(demotions(deps)).toHaveLength(0);
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
  });

  it("'active' again right after the demotion: said, and left to the cadence - one demotion per pass", async () => {
    const deps = answering(ACTIVE, ACTIVE);

    await requestReAdd('g1', deps);

    expect(demotions(deps)).toHaveLength(1);
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(2);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining("answered 'active' again"));
  });

  it('a demotion that was not reported is not followed by a second ask', async () => {
    const deps = answering(ACTIVE);
    deps.mlsService.updateInvitationStatus = vi
      .fn()
      .mockResolvedValue({ kind: 'unanswered', status: null });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('our seat was not demoted'));
  });

  it("'welcome_queued': waits for its mailbox - no demotion, no second ask", async () => {
    const deps = answering({ status: 'answered', cause: 'welcome_queued' });

    await requestReAdd('g1', deps);

    expect(demotions(deps)).toHaveLength(0);
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledTimes(1);
  });
});

describe('requestReAdd - the removers it reaches announce their group to the outbox', () => {
  /** A follower that records the removals announced while it is registered. */
  function watchRemovals() {
    const removed = vi.fn().mockResolvedValue(undefined);
    const stop = registerGroupFollower({ rekeyed: vi.fn().mockResolvedValue(true), removed });
    return { removed, stop };
  }

  it('purgePhantomConversation (a group the server confirms absent)', async () => {
    const { removed, stop } = watchRemovals();
    const deps = makeDeps({
      mlsService: makeMls({
        getGroupMeta: vi.fn().mockResolvedValue(null),
        getGroupServerStatus: vi.fn().mockResolvedValue('absent'),
        getLocalGroups: vi.fn().mockReturnValue([]),
      }),
      conversations: makeConversations([
        ['ghost', { id: 'ghost', name: 'Ghost', lifecycle: 'pending' }],
      ]),
    });
    await requestReAdd('ghost', deps);
    expect(removed).toHaveBeenCalledWith('ghost');
    stop();
  });

  it("stopRecovering's never-admitted purge (a declined ask)", async () => {
    const { removed, stop } = watchRemovals();
    const deps = makeDeps({
      mlsService: makeMls({
        getDeviceMemberships: vi.fn().mockResolvedValue([]),
        getUserGroups: vi.fn().mockResolvedValue([{ groupId: 'other', name: '', isGroup: true }]),
        externalJoin: vi.fn().mockRejectedValue(new NotAGroupMemberError('g1')),
      }),
      conversations: makeConversations([
        ['g1', { id: 'g1', lifecycle: 'pending', awaitingAdmission: true }],
      ]),
    });
    await requestReAdd('g1', deps);
    expect(removed).toHaveBeenCalledWith('g1');
    expect(deps.conversations.has('g1')).toBe(false);
    stop();
  });
});

describe('requestReAdd - a self group ("Mes notes") the server labels for this account', () => {
  const selfMeta = { groupId: 'g1', isGroup: false, kind: 'self', deletedAt: null };
  const selfDeps = (roster: unknown) => {
    const deps = makeDeps();
    deps.mlsService.getGroupMeta = vi.fn().mockResolvedValue(selfMeta);
    deps.mlsService.getGroupUserMembers = roster;
    return deps;
  };

  it('an honest one on a new device: a pending row, the join answers further_device, a member is asked', async () => {
    // HEAL-REVOKE-5: the row used to be refused for an unheld group, so the join below never ran.
    const deps = selfDeps(vi.fn().mockResolvedValue([{ userId: 'user-a' }]));
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'further_device' });

    await requestReAdd('g1', deps);

    expect(deps.conversations.get('g1')).toMatchObject({
      conversationType: 'self',
      lifecycle: 'pending',
    });
    // Asked as a new person too: a tree with no leaf of this account is never joined by its own commit.
    // And only on a tree that is this account's alone: the label decides nothing.
    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', {
      ...GROUP_DOOR,
      onlyThisUser: 'ask',
    });
    expect(deps.mlsService.sendWelcomeRequest).toHaveBeenCalledWith('g1', {
      selfJoinIfNobody: true,
    });
  });

  it('a label on a tree holding a leaf of someone else is not joined: the row becomes a group and is not asked again', async () => {
    // The server relabelled a FOREIGN group "Mes notes": the join reads the GroupInfo tree and
    // refuses (`not_own_tree`) before building anything. Nobody is asked, and a second pass does not
    // even fetch the group again on the label.
    const deps = selfDeps(vi.fn().mockResolvedValue([{ userId: 'user-a' }]));
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'not_own_tree' });

    await requestReAdd('g1', deps);

    expect(deps.conversations.get('g1')).toMatchObject({
      conversationType: 'group',
      lifecycle: 'pending',
    });
    expect(deps.saveConversation).toHaveBeenCalledWith('g1');
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();

    // The sweep that comes back costs NOTHING: no server read, no new attempt, whatever the throttle.
    const metaReads = deps.mlsService.getGroupMeta.mock.calls.length;
    const membershipReads = deps.mlsService.getDeviceMemberships.mock.calls.length;
    await requestReAdd('g1', deps);
    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.getGroupMeta.mock.calls.length).toBe(metaReads);
    expect(deps.mlsService.getDeviceMemberships.mock.calls.length).toBe(membershipReads);
  });

  it('a row the user hid stays hidden after the refusal (the forged label does not list it again)', async () => {
    loadHiddenUnopenable('user-a');
    hideUnopenable('user-a', 'g1');
    const deps = selfDeps(vi.fn().mockResolvedValue([{ userId: 'user-a' }]));
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'not_own_tree' });

    await requestReAdd('g1', deps);

    expect(deps.conversations.get('g1')).toMatchObject({ conversationType: 'group' });
    expect(isHiddenFromList('g1', 'pending')).toBe(true);
    releaseHiddenOnceActive('g1');
  });

  it('the D1 self-join reads the same refusal: nothing joined, row re-typed', async () => {
    const deps = selfDeps(vi.fn().mockResolvedValue([{ userId: 'user-a' }]));
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValueOnce({ joined: false, reason: 'further_device' })
      .mockResolvedValueOnce({ joined: false, reason: 'not_own_tree' });
    deps.mlsService.sendWelcomeRequest = vi
      .fn()
      .mockResolvedValue({ status: 'stored', selfJoin: true });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenNthCalledWith(2, 'g1', {
      welcomeOwed: 'ask',
      asANewPerson: 'ask',
      onlyThisUser: 'ask',
    });
    expect(deps.conversations.get('g1')).toMatchObject({ conversationType: 'group' });
  });

  it('an ordinary group join never asks for the own-tree check', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'further_device' });
    await requestReAdd('g1', deps);
    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith('g1', GROUP_DOOR);
  });

  it('a label on a tree holding no leaf of this account builds no commit of its own', async () => {
    // A server-forged label on a foreign group: the join is never the plain one that would enter it.
    const deps = selfDeps(vi.fn().mockResolvedValue([{ userId: 'user-a' }]));
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'no_leaf_of_user' });

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.externalJoin).toHaveBeenCalledWith(
      'g1',
      expect.objectContaining({ asANewPerson: 'ask' })
    );
  });

  it("the roster's own 403 ends the recovery: no row, no join", async () => {
    const deps = selfDeps(
      vi.fn().mockRejectedValue(new ApiRefusalError(403, 'NOT_A_MEMBER', 'roster refused'))
    );

    await requestReAdd('g1', deps);

    expect(deps.conversations.has('g1')).toBe(false);
    expect(deps.mlsService.externalJoin).not.toHaveBeenCalled();
  });
});

describe('requestReAdd - a heal the held conversation kind refused is over', () => {
  beforeEach(() => resetKindRewriteRefused());

  it('asks for no Welcome, leaves the cadence, and does not try again - not even after a reload', async () => {
    const deps = makeDeps();
    deps.mlsService.externalJoin = vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'kind_rewrite' });
    markGroupNotReady('user-a', 'g1');
    expect(enumerateNotReadyGroups('user-a')).toContain('g1');

    await requestReAdd('g1', deps);

    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(deps.mlsService.sendBaseRefreshRequest).not.toHaveBeenCalled();
    expect(enumerateNotReadyGroups('user-a')).not.toContain('g1');
    expect(isKindRewriteRefused('g1')).toBe(true);

    // THE CADENCE: a later pass (past the throttle) does not even join again.
    resetReAddCooldowns();
    await requestReAdd('g1', deps);
    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(deps.mlsService.sendWelcomeRequest).not.toHaveBeenCalled();

    // A RELOAD: the memory is gone, the durable list is not.
    resetKindRewriteRefused();
    expect(isKindRewriteRefused('g1')).toBe(false);
    resetReAddCooldowns();
    await requestReAdd('g1', deps);
    expect(deps.mlsService.externalJoin).toHaveBeenCalledTimes(1);
    expect(isKindRewriteRefused('g1')).toBe(true);
  });

  it('a conversation that is healthy again (cancelReAdd) has no refusal left', () => {
    noteKindRewriteRefused('user-a', 'g1');
    expect(isKindRewriteRefused('g1')).toBe(true);
    cancelReAdd('g1');
    expect(isKindRewriteRefused('g1')).toBe(false);
  });
});
