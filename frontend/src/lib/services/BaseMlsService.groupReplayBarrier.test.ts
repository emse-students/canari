/**
 * THE ARCHIVE REPLAY'S BARRIER, SCOPED TO ONE GROUP (`waitForGroupReplayBarrier`).
 *
 * The whole-mailbox barrier made every walk that had a row wait for the drain of every OTHER
 * conversation's frames. This one waits only for what can change the group it is taken for - and
 * each case below removes one of the guarantees the whole-mailbox barrier gave, which the group
 * scope must still give (deep review of the scoping, 2026-12-31): the group's own open sessions
 * (`decryptPage` bypasses the scheduler), a listing of the mailbox on THIS link, and the two
 * refusals that keep it from hanging. The list of what can change a group is
 * docs/wiki/frontend/restore-replay-group-barrier.md.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseMlsService } from '$lib/services/BaseMlsService';
import type { MlsServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment';
import { pageServiceEnvironment } from '$lib/mls-client/pageServiceEnvironment';
import { flushMacrotask } from '../../test/flush';
import {
  noteUnackedFrame,
  resetUnackedFrames,
} from '$lib/mls-client/messagePipeline/unackedFrames';

const tab = vi.hoisted(() => ({ leadership: 'undecided' as 'undecided' | 'leader' | 'follower' }));
vi.mock('$lib/mls-client/tabLeader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/tabLeader')>()),
  getTabLeadership: () => tab.leadership,
}));

abstract class Harness extends BaseMlsService {}

const makeService = (): BaseMlsService =>
  new (Harness as unknown as new (
    platform: 'web' | 'tauri',
    environment: MlsServiceEnvironment
  ) => BaseMlsService)('web', pageServiceEnvironment);

const poke = (svc: BaseMlsService, patch: Record<string, unknown>): void => {
  Object.assign(svc, patch);
};

/** Macrotask turns, so a barrier that would resolve on its own (a pull is many awaits) has done so. */
const turns = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await flushMacrotask();
};

const GROUP = 'g-x';

describe('waitForGroupReplayBarrier', () => {
  let svc: BaseMlsService;
  let pullPendingMessagesJson: ReturnType<typeof vi.fn>;
  /** Frames the server holds for the group: a pull moves them into the scheduler's bucket. */
  let queued: number;
  /** Whether the server holds a frame for the group that the NEXT pull will list. */
  let serverHoldsFrame: boolean;
  let drainedWaiters: Array<() => void>;
  const waitUntilIdle = vi.fn();
  const waitUntilGroupIdle = vi.fn();

  const catchUp = () =>
    svc as unknown as {
      beginCatchUp(groupId: string): void;
      endCatchUp(groupId: string): void;
      noteSocketOpened(): void;
    };

  /** The test applies the queued frame, as the drain would. */
  const drain = (): void => {
    queued = 0;
    for (const wake of drainedWaiters.splice(0)) wake();
  };

  beforeEach(() => {
    tab.leadership = 'undecided';
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    queued = 0;
    serverHoldsFrame = false;
    drainedWaiters = [];
    svc = makeService();
    pullPendingMessagesJson = vi.fn().mockImplementation(async () => {
      if (serverHoldsFrame) queued += 1;
      serverHoldsFrame = false;
    });
    // THE WHOLE MAILBOX IS NEVER IDLE in these cases (another conversation's frames are queued for
    // ever): a barrier that waited for it would hang, which is the point of the scope.
    waitUntilIdle.mockReset().mockReturnValue(new Promise<void>(() => undefined));
    waitUntilGroupIdle.mockReset().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          if (queued === 0) resolve();
          else drainedWaiters.push(resolve);
        })
    );
    poke(svc, {
      userId: 'user-a',
      messageCallback: vi.fn().mockResolvedValue(true),
      isWsOpen: () => true,
      messageScheduler: {
        waitUntilIdle,
        waitUntilGroupIdle,
        hasQueuedFrom: () => false,
        draining: false,
      },
      delivery: { ackMessages: vi.fn().mockResolvedValue(undefined), pullPendingMessagesJson },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not wait for the drain of the OTHER conversations, which the whole-mailbox barrier does', async () => {
    let settled = false;
    void svc.waitForGroupReplayBarrier('archive replay', GROUP, null).then(() => (settled = true));
    await turns();

    expect(settled).toBe(true);
    // It settled although the whole mailbox never goes idle here (the pull's own tail waits on it in
    // the background), and the wait asked for is the group's, with the Welcomes arm (a Welcome's
    // effective group is known only once it is applied).
    expect(waitUntilGroupIdle).toHaveBeenCalledWith(GROUP, true);
  });

  it('waits for an open catch-up session on THAT group, and only for that one', async () => {
    catchUp().beginCatchUp(GROUP);
    let settled = false;
    const barrier = svc
      .waitForGroupReplayBarrier('archive replay', GROUP, null)
      .then(() => (settled = true));
    await turns();
    // The scheduler is idle and the pull is done: only the session is in the way, and `decryptPage`
    // is invisible to the scheduler (2026-09-08, SecretReuseError generations 43 and 44).
    expect(settled).toBe(false);
    expect(waitUntilGroupIdle).not.toHaveBeenCalled();

    catchUp().endCatchUp(GROUP);
    await barrier;
    expect(settled).toBe(true);
  });

  it('is not held by a session on ANOTHER group, which spends another ratchet', async () => {
    catchUp().beginCatchUp('g-other');
    await expect(svc.waitForGroupReplayBarrier('archive replay', GROUP, null)).resolves.toBe(
      undefined
    );
    catchUp().endCatchUp('g-other');
  });

  it('needs EVERY session on the group to close - sessions on one group nest', async () => {
    catchUp().beginCatchUp(GROUP);
    catchUp().beginCatchUp(GROUP);
    let settled = false;
    const barrier = svc
      .waitForGroupReplayBarrier('archive replay', GROUP, null)
      .then(() => (settled = true));
    catchUp().endCatchUp(GROUP);
    await turns();
    expect(settled).toBe(false);
    catchUp().endCatchUp(GROUP);
    await barrier;
    expect(settled).toBe(true);
  });

  it('lists the mailbox again on a reopened socket with nothing in flight, and waits for the frame it lists', async () => {
    // First barrier: lists, as any barrier on a fresh link does.
    await svc.waitForGroupReplayBarrier('archive replay', GROUP, null);
    expect(pullPendingMessagesJson).toHaveBeenCalledTimes(1);
    // A barrier on a link already listed pulls nothing more.
    await svc.waitForGroupReplayBarrier('archive replay', GROUP, null);
    expect(pullPendingMessagesJson).toHaveBeenCalledTimes(1);

    // THE SOCKET REOPENS: frames queued while it was down are listed only by the pull of this link,
    // and the scheduler is empty, idle and pullless - a bucket wait alone resolves here.
    catchUp().noteSocketOpened();
    serverHoldsFrame = true;
    let settled = false;
    const barrier = svc
      .waitForGroupReplayBarrier('archive replay', GROUP, null)
      .then(() => (settled = true));
    await turns();

    expect(pullPendingMessagesJson).toHaveBeenCalledTimes(2);
    // The frame the server held for the group is in the bucket now, and the replay waits for it.
    expect(settled).toBe(false);
    drain();
    await barrier;
    expect(settled).toBe(true);
  });

  it('pulls nothing on a follower tab, which has no mailbox of its own', async () => {
    tab.leadership = 'follower';
    poke(svc, { isWsOpen: () => false });
    const complaint = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await svc.waitForGroupReplayBarrier('archive replay', GROUP, null);

    // A follower that pulled would be refused at `error` (`mayPull`): none is asked.
    expect(complaint).not.toHaveBeenCalled();

    expect(pullPendingMessagesJson).not.toHaveBeenCalled();
    expect(waitUntilGroupIdle).toHaveBeenCalledWith(GROUP, true);
  });

  it('refuses, loudly, with no inbound pipeline registered - nothing could drain what it pulls', async () => {
    poke(svc, { messageCallback: undefined });
    const complaint = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(svc.waitForGroupReplayBarrier('archive replay', GROUP, null)).resolves.toBe(
      undefined
    );

    // The refusal comes BEFORE the pull: it is the pull that fills a queue nothing can empty.
    expect(pullPendingMessagesJson).not.toHaveBeenCalled();
    expect(waitUntilGroupIdle).not.toHaveBeenCalled();
    expect(complaint).toHaveBeenCalledOnce();
    expect(String(complaint.mock.calls[0]?.[0])).toContain('archive replay');
  });

  it('refuses, loudly, from inside a session on the same group instead of never resolving', async () => {
    catchUp().beginCatchUp(GROUP);
    const complaint = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(svc.waitForGroupReplayBarrier('a nested caller', GROUP, GROUP)).resolves.toBe(
      undefined
    );

    expect(pullPendingMessagesJson).not.toHaveBeenCalled();
    expect(complaint).toHaveBeenCalledOnce();
    expect(String(complaint.mock.calls[0]?.[0])).toContain('a nested caller');
    catchUp().endCatchUp(GROUP);
  });

  it('waits for a pull already in flight before it trusts the listing', async () => {
    let open!: () => void;
    poke(svc, {
      pendingPullInFlight: new Promise<void>((resolve) => {
        open = () => {
          poke(svc, { pendingPullInFlight: null });
          resolve();
        };
      }),
    });
    let settled = false;
    const barrier = svc
      .waitForGroupReplayBarrier('archive replay', GROUP, null)
      .then(() => (settled = true));
    await turns();
    expect(settled).toBe(false);
    open();
    await barrier;
    expect(settled).toBe(true);
  });

  it('waits for the listing of a pull that is OWED, joined rather than duplicated', async () => {
    let listedOwed!: () => void;
    const fetched = new Promise<void>((resolve) => (listedOwed = resolve));
    // A drain is running, so an ask is owed rather than issued (`askPull`).
    poke(svc, {
      messageScheduler: {
        waitUntilIdle,
        waitUntilGroupIdle,
        hasQueuedFrom: () => false,
        draining: true,
      },
      owedPull: {
        groups: new Set([GROUP]),
        fetched: { promise: fetched },
        done: { promise: fetched },
      },
    });
    let settled = false;
    const barrier = svc
      .waitForGroupReplayBarrier('archive replay', GROUP, null)
      .then(() => (settled = true));
    await turns();
    expect(settled).toBe(false);
    expect(pullPendingMessagesJson).not.toHaveBeenCalled();
    poke(svc, { owedPull: null, mailboxEmptiedByAPull: true });
    listedOwed();
    await barrier;
    expect(settled).toBe(true);
  });

  it('lists again when the socket reopens WHILE the bucket wait runs', async () => {
    await svc.waitForGroupReplayBarrier('archive replay', GROUP, null);
    expect(pullPendingMessagesJson).toHaveBeenCalledTimes(1);

    // The wait of step 3 is held open (a Welcome's drain, a session elsewhere)...
    let release!: () => void;
    waitUntilGroupIdle.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve))
    );
    catchUp().noteSocketOpened();
    let settled = false;
    const barrier = svc
      .waitForGroupReplayBarrier('archive replay', GROUP, null)
      .then(() => (settled = true));
    await turns();
    expect(pullPendingMessagesJson).toHaveBeenCalledTimes(2);
    // ...and the socket flaps meanwhile: the link it listed is not this one any more.
    catchUp().noteSocketOpened();
    serverHoldsFrame = true;
    release();
    await turns();

    expect(pullPendingMessagesJson).toHaveBeenCalledTimes(3);
    expect(settled).toBe(false);
    drain();
    await barrier;
    expect(settled).toBe(true);
  });

  /**
   * THE WELCOME'S OWN RE-FETCH. Frames of a group left unacknowledged while it was unknown are asked
   * for at the END of the drain that applied its Welcome (`onDrainEnd`), after every frame of the
   * drain has woken its waiters. A barrier released on the Welcome frame alone passed before that
   * ask existed, and the replay then decrypted rows the re-fetch handed to live delivery.
   */
  it('does not resolve before the re-fetch a Welcome causes has LISTED', async () => {
    const real = makeService();
    const sent = vi.fn();
    let listing!: () => void;
    const pullPending = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          listing = resolve;
        })
    );
    poke(real, {
      userId: 'user-a',
      isWsOpen: () => true,
      mailboxEmptiedByAPull: true,
      messageCallback: vi.fn().mockImplementation(async () => {
        (real as unknown as { noteWelcomeInstalled(g: string): void }).noteWelcomeInstalled('g-w');
        noteUnackedFrame('g-w', 'unknown-group');
        return true;
      }),
      delivery: { ackMessages: sent, pullPendingMessagesJson: pullPending },
    });
    (real as unknown as { enqueueMessage(m: unknown, c: 'live'): void }).enqueueMessage(
      {
        senderId: 'peer',
        ciphertext: new Uint8Array([1]),
        groupId: 'g-w',
        isWelcome: true,
        isCommit: false,
      },
      'live'
    );
    // ANOTHER GROUP'S FRAME BEHIND THE WELCOME: the drain yields between the two, so the Welcome's
    // frame has ended and the drain has not - the window a per-frame release would pass through.
    (real as unknown as { enqueueMessage(m: unknown, c: 'live'): void }).enqueueMessage(
      {
        senderId: 'peer',
        ciphertext: new Uint8Array([2]),
        groupId: 'g-z',
        isWelcome: false,
        isCommit: false,
      },
      'live'
    );
    let settled = false;
    const barrier = real
      .waitForGroupReplayBarrier('archive replay', 'g-w', null)
      .then(() => (settled = true));
    await turns();
    // The Welcome was applied, its drain ended, and the re-fetch it owes is fetching.
    expect(pullPending).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    listing();
    await barrier;
    expect(settled).toBe(true);
    resetUnackedFrames();
  });

  /**
   * ONE LINK-DOWN RULE. The Welcome's re-fetch used to be dropped whenever the socket was closed,
   * while the barrier took a closed socket with the network up for pullable: on a cold start with the
   * socket still connecting nothing was asked, nothing moved, and the replay decrypted the rows the
   * reconnect's pull then delivered again.
   */
  it('does not resolve before the Welcome re-fetch lists, with the socket still CONNECTING and the network up', async () => {
    const real = makeService();
    let listing!: () => void;
    const pullPending = vi
      .fn()
      // The barrier's own first listing, before the Welcome is applied...
      .mockResolvedValueOnce(undefined)
      // ...and the re-fetch the Welcome causes, which the test holds open.
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            listing = resolve;
          })
      )
      .mockResolvedValue(undefined);
    poke(real, {
      userId: 'user-a',
      isWsOpen: () => false,
      mailboxEmptiedByAPull: true,
      environment: { ...pageServiceEnvironment, connectivity: { isOffline: false } },
      messageCallback: vi.fn().mockImplementation(async () => {
        (real as unknown as { noteWelcomeInstalled(g: string): void }).noteWelcomeInstalled('g-w');
        noteUnackedFrame('g-w', 'unknown-group');
        return true;
      }),
      delivery: { ackMessages: vi.fn(), pullPendingMessagesJson: pullPending },
    });
    // Step 3 is held until the barrier's first listing is done and the Welcome is queued.
    let openBucketWait!: () => void;
    const bucketWaitOpen = new Promise<void>((resolve) => (openBucketWait = resolve));
    const realWait = (
      real as unknown as {
        messageScheduler: {
          waitUntilGroupIdle(g: string, w: boolean): Promise<void>;
        };
      }
    ).messageScheduler;
    const original = realWait.waitUntilGroupIdle.bind(realWait);
    vi.spyOn(realWait, 'waitUntilGroupIdle').mockImplementationOnce(async (g, w) => {
      await bucketWaitOpen;
      return original(g, w);
    });
    let settled = false;
    const barrier = real
      .waitForGroupReplayBarrier('archive replay', 'g-w', null)
      .then(() => (settled = true));
    await turns();
    expect(pullPending).toHaveBeenCalledTimes(1);
    (real as unknown as { enqueueMessage(m: unknown, c: 'live'): void }).enqueueMessage(
      {
        senderId: 'peer',
        ciphertext: new Uint8Array([1]),
        groupId: 'g-w',
        isWelcome: true,
        isCommit: false,
      },
      'live'
    );
    openBucketWait();
    await turns();
    expect(pullPending).toHaveBeenCalledTimes(2);
    expect(settled).toBe(false);
    listing();
    await barrier;
    expect(settled).toBe(true);
    resetUnackedFrames();
  });

  it('counts an ask that JOINS an owed pull as moved - and reads a pull nobody may issue once', async () => {
    // A pull is owed and its listing is already in (`fetched` resolved), so the first pass stands on
    // it. Nobody issues it (a drain is "running" for ever), exactly the `issueOwedPull` refusal.
    const fetched = Promise.resolve();
    const owed = {
      groups: new Set([GROUP]),
      fetched: { promise: fetched },
      done: { promise: new Promise<void>(() => undefined) },
    };
    poke(svc, {
      mailboxEmptiedByAPull: true,
      owedPull: owed,
      messageScheduler: {
        waitUntilIdle,
        waitUntilGroupIdle,
        hasQueuedFrom: () => false,
        draining: true,
      },
    });
    const owe = vi.spyOn(svc as unknown as { owePull(g: string[]): Promise<void> }, 'owePull');
    let release!: () => void;
    waitUntilGroupIdle.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve))
    );
    let settled = false;
    const barrier = svc
      .waitForGroupReplayBarrier('archive replay', GROUP, null)
      .then(() => (settled = true));
    await turns();
    expect(owe).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    // A refetch JOINS the record the barrier stands on (same object, no new record) while step 3
    // waits. By identity nothing changed; by ask count something asked for a listing since.
    owe.mockClear();
    (svc as unknown as { owePull(g: string[]): Promise<void> }).owePull([GROUP]);
    release();
    await turns();

    // It went back to the listing (its own ask joined the record again) instead of resolving early...
    expect(owe).toHaveBeenCalledTimes(2);
    // ...and then read the record it cannot see issued ONCE: two bucket waits in all, no spin.
    expect(waitUntilGroupIdle).toHaveBeenCalledTimes(2);
    expect(settled).toBe(true);
    await barrier;
  });

  it('a follower tab never reaches the pull refusal when a Welcome asks for its re-fetch', async () => {
    tab.leadership = 'follower';
    noteUnackedFrame('g-w', 'unknown-group');
    const complaint = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const asked = (
      svc as unknown as { refetchFramesLeftBehind(r: string, t: string): boolean }
    ).refetchFramesLeftBehind('unknown-group', 'welcome processed');

    expect(asked).toBe(true);
    expect(complaint).not.toHaveBeenCalled();
    expect(pullPendingMessagesJson).not.toHaveBeenCalled();
    resetUnackedFrames();
  });

  it('a tab PROMOTED during its follower wait lists like a leader instead of returning', async () => {
    tab.leadership = 'follower';
    waitUntilGroupIdle.mockImplementationOnce(async () => {
      tab.leadership = 'leader';
    });

    await svc.waitForGroupReplayBarrier('archive replay', GROUP, null);

    expect(pullPendingMessagesJson).toHaveBeenCalledTimes(1);
  });

  /**
   * AN UNTAGGED WELCOME names its group only once applied. Its installed group's left-behind frames
   * are asked for all the same, and the scheduler's orphan hold has something to wait for.
   */
  it('re-fetches for the group an UNTAGGED Welcome installed', async () => {
    const real = makeService();
    const pullPending = vi.fn().mockResolvedValue(undefined);
    poke(real, {
      userId: 'user-a',
      isWsOpen: () => true,
      mailboxEmptiedByAPull: true,
      messageCallback: vi.fn().mockImplementation(async () => {
        // What `handleWelcome` does for a Welcome with no envelope group: notes the installed one.
        (real as unknown as { noteWelcomeInstalled(g: string): void }).noteWelcomeInstalled('g-u');
        noteUnackedFrame('g-u', 'unknown-group');
        return true;
      }),
      delivery: { ackMessages: vi.fn(), pullPendingMessagesJson: pullPending },
    });
    (real as unknown as { enqueueMessage(m: unknown, c: 'live'): void }).enqueueMessage(
      { senderId: 'peer', ciphertext: new Uint8Array([1]), isWelcome: true, isCommit: false },
      'live'
    );
    await turns();

    expect(pullPending).toHaveBeenCalledTimes(1);
    resetUnackedFrames();
  });

  it('leaves no install mark behind when an UNTAGGED Welcome installed and then threw', async () => {
    const real = makeService();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    poke(real, {
      userId: 'user-a',
      isWsOpen: () => true,
      mailboxEmptiedByAPull: true,
      messageCallback: vi.fn().mockImplementation(async () => {
        // `handleWelcome` noted the installed group, then something after the install threw.
        (real as unknown as { noteWelcomeInstalled(g: string): void }).noteWelcomeInstalled('g-u');
        throw new Error('after the install');
      }),
      delivery: { ackMessages: vi.fn(), pullPendingMessagesJson: vi.fn() },
    });
    (real as unknown as { enqueueMessage(m: unknown, c: 'live'): void }).enqueueMessage(
      { senderId: 'peer', ciphertext: new Uint8Array([1]), isWelcome: true, isCommit: false },
      'live'
    );
    await turns();

    expect((real as unknown as { welcomesInstalled: Set<string> }).welcomesInstalled.size).toBe(0);
  });

  it('takes the WHOLE-mailbox barrier for a key group, whose frames change other conversations', async () => {
    poke(svc, { isDistributionGroup: (id: string) => id === 'k-1' });
    const whole = vi.fn().mockResolvedValue(undefined);
    poke(svc, { waitForMessageQueueIdle: whole });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await svc.waitForGroupReplayBarrier('archive replay', 'k-1', null);

    expect(whole).toHaveBeenCalledWith('archive replay', null);
    expect(waitUntilGroupIdle).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
  });
});
