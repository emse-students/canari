/**
 * `isGroupDrained` - "has this device merged everything the server holds for the group", read as a
 * fact and never waited for (the admission gate's first observation stands on it,
 * channel-encryption section 25). Each case removes ONE piece of the evidence and expects `false`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseMlsService } from '$lib/services/BaseMlsService';
import {
  GroupDrainAbandonedError,
  MailboxListingIncompleteError,
} from '$lib/mls-client/IMlsService';
import type { MlsPerGroupScheduler, MlsQueuedMessage } from '$lib/mls-client/mlsPerGroupScheduler';
import { flushMacrotask } from '../../test/flush';

/** @see BaseMlsService.deliveryIdentity.test.ts - same reason the cast is what instantiates the base. */
abstract class Harness extends BaseMlsService {
  // `destroy` releases the socket through the platform half; this harness has none.
  protected override pausePlatformSocket(): void {}
}

const makeService = (): BaseMlsService =>
  new (Harness as unknown as new (platform: 'web' | 'tauri') => BaseMlsService)('web');

/** A service whose last pull emptied the mailbox, with no pull running and its socket open. */
function drainedService(idle: (groupId: string) => boolean = () => true): BaseMlsService {
  const svc = makeService();
  Object.assign(svc, {
    mailboxEmptiedByAPull: true,
    pendingPullInFlight: null,
    isWsOpen: () => true,
    messageScheduler: { isGroupIdle: idle },
  });
  return svc;
}

describe('isGroupDrained', () => {
  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  it('holds when the last pull emptied the mailbox, none runs, the socket is open and the group is idle', () => {
    expect(drainedService().isGroupDrained('g-1')).toBe(true);
  });

  it('does not hold before a pull has listed the whole mailbox', () => {
    const svc = drainedService();
    Object.assign(svc, { mailboxEmptiedByAPull: false });
    expect(svc.isGroupDrained('g-1')).toBe(false);
  });

  it('does not hold while a pull is running', () => {
    const svc = drainedService();
    Object.assign(svc, { pendingPullInFlight: new Promise<void>(() => undefined) });
    expect(svc.isGroupDrained('g-1')).toBe(false);
  });

  it('does not hold while a pull is owed and not yet started', () => {
    // Asked while a drain ran (a held live key-group frame, a re-fetch): the listing it was asked
    // for has not happened, whatever the last pull said.
    const svc = drainedService();
    Object.assign(svc, { owedPull: { groups: new Set(['g-1']) } });
    expect(svc.isGroupDrained('g-1')).toBe(false);
  });

  it('does not hold once the socket the pull was trusted with has dropped', () => {
    const svc = drainedService();
    Object.assign(svc, { isWsOpen: () => false });
    expect(svc.isGroupDrained('g-1')).toBe(false);
  });

  it('does not hold on a NEW link until a pull has listed the mailbox again', () => {
    // A resume: the last pull of the previous link emptied the mailbox hours ago, and frames were
    // queued while the socket was down. Only the reconnect's pull lists them (2026-11-04).
    const svc = drainedService();
    (svc as unknown as { noteSocketOpened(): void }).noteSocketOpened();
    expect(svc.isGroupDrained('g-1')).toBe(false);
  });

  it('does not hold while the group has frames queued, parked or being applied', () => {
    const svc = drainedService((groupId) => groupId !== 'g-1');
    expect(svc.isGroupDrained('g-1')).toBe(false);
    expect(svc.isGroupDrained('g-2')).toBe(true);
  });
});

/**
 * `whenGroupDrained` - the same fact as an EVENT. It is woken where the evidence changes (a group's
 * frames done, a pull ended) and nowhere else, so these drive those two events and nothing else.
 */
describe('whenGroupDrained', () => {
  /** The service's own scheduler and pull, reached the way the class reaches them. */
  const inner = (svc: BaseMlsService) =>
    svc as unknown as {
      messageScheduler: MlsPerGroupScheduler;
      fetchPendingMessages(): Promise<void>;
    };

  /** A service with its real scheduler, its socket open, and a pull that lists an empty mailbox. */
  function liveService(): BaseMlsService {
    const svc = makeService();
    Object.assign(svc, {
      userId: 'user-a',
      isWsOpen: () => true,
      delivery: {
        ackMessages: vi.fn().mockResolvedValue(undefined),
        pullPendingMessagesJson: vi.fn().mockResolvedValue(undefined),
      },
    });
    return svc;
  }

  const frameOf = (groupId: string): MlsQueuedMessage => ({
    senderId: 'bob',
    ciphertext: new Uint8Array(1),
    groupId,
    isWelcome: false,
    isCommit: false,
  });

  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('resolves at once on a drained group', async () => {
    const svc = liveService();
    Object.assign(svc, { mailboxEmptiedByAPull: true });
    await expect(svc.whenGroupDrained('g-1')).resolves.toBeUndefined();
  });

  it('waits for the first full pull at start-up, and resolves when that pull ends', async () => {
    const svc = liveService();
    let drained = false;
    void svc.whenGroupDrained('g-1').then(() => {
      drained = true;
    });
    // Idle, socket open - but nothing has listed the mailbox yet.
    await Promise.resolve();
    expect(drained).toBe(false);

    await inner(svc).fetchPendingMessages();
    await Promise.resolve();
    expect(drained).toBe(true);
  });

  it("resolves when the listing lands, not when OTHER groups' frames are all applied", async () => {
    // A call answered on the ring waits for its own group (calls-answer-group-current.md, "The answer joins on its own
    // group"): another conversation's frame still queued - here never drained - holds the pull's
    // settle, and must not hold the group whose listing already proved it has nothing queued.
    const svc = liveService();
    inner(svc).messageScheduler.enqueue(frameOf('g-other'));
    let callGroup = false;
    let pullDone = false;
    void svc.whenGroupDrained('g-call').then(() => (callGroup = true));
    void inner(svc)
      .fetchPendingMessages()
      .then(() => (pullDone = true));
    await flushMacrotask();

    expect(callGroup).toBe(true);
    expect(pullDone).toBe(false);
    expect(svc.isGroupDrained('g-other')).toBe(false);
  });

  it("pullForGroup ends at the listing, never at the drain of OTHER groups' frames", async () => {
    // The answer on the call ring asks this pull (calls-answer-group-current.md, "The answer joins on its own group"):
    // another conversation's frame queued and never applied holds the whole pull's end, and the
    // call's own ask must be answered the moment its listing landed.
    const svc = liveService();
    inner(svc).messageScheduler.enqueue(frameOf('g-other'));
    const pull = svc as unknown as { pullForGroup(g: string): Promise<'listed' | 'incomplete'> };
    let answer: string | null = null;
    void pull.pullForGroup('g-call').then((a) => (answer = a));
    await flushMacrotask();

    expect(answer).toBe('listed');
    // The drain of the other conversation is still owed: the ask did not wait for it.
    expect(svc.isGroupDrained('g-other')).toBe(false);
  });

  it('pullForGroup owed behind a running pull ends at ITS listing, not at the drain after it', async () => {
    const svc = liveService();
    let release!: () => void;
    const pullJson = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((r) => (release = r)))
      .mockResolvedValue(undefined);
    Object.assign(svc, {
      delivery: {
        ackMessages: vi.fn().mockResolvedValue(undefined),
        pullPendingMessagesJson: pullJson,
      },
    });
    const pull = svc as unknown as { pullForGroup(g: string): Promise<'listed' | 'incomplete'> };
    void inner(svc).fetchPendingMessages();
    await flushMacrotask();
    inner(svc).messageScheduler.enqueue(frameOf('g-other'));
    let answer: string | null = null;
    void pull.pullForGroup('g-call').then((a) => (answer = a));
    await flushMacrotask();
    expect(answer).toBeNull();

    release();
    await flushMacrotask();

    expect(pullJson).toHaveBeenCalledTimes(2);
    expect(answer).toBe('listed');
  });

  it("pullForGroup asked during the seeding hold ends at the boot pull's listing, not at its drain", async () => {
    // A cold start: the ask joins the ONE boot pull the seeding issues; another conversation's
    // frame never applied holds that pull's `done`, and must not hold the call's own ask.
    const svc = liveService();
    Object.assign(svc, { awaitingRowSeeding: true });
    inner(svc).messageScheduler.enqueue(frameOf('g-other'));
    const hold = svc as unknown as {
      pullForGroup(g: string): Promise<'listed' | 'incomplete'>;
      releaseRowSeedingHold(trigger: string): void;
    };
    let answer: string | null = null;
    void hold.pullForGroup('g-call').then((a) => (answer = a));
    await flushMacrotask();
    expect(answer).toBeNull();

    hold.releaseRowSeedingHold('the restore seeded the conversation rows');
    await flushMacrotask();

    expect(answer).toBe('listed');
    expect(svc.isGroupDrained('g-other')).toBe(false);
  });

  it('asked from INSIDE one of the group frames, resolves only once that frame has returned', async () => {
    const svc = liveService();
    Object.assign(svc, { mailboxEmptiedByAPull: true });
    const scheduler = inner(svc).messageScheduler;
    const order: string[] = [];
    scheduler.enqueue(frameOf('g-1'));

    await scheduler.drain(async () => {
      order.push('frame');
      // The ask's own frame: chained on, never awaited - awaiting it here could never return.
      void svc.whenGroupDrained('g-1').then(() => order.push('drained'));
      await Promise.resolve();
      await Promise.resolve();
      order.push('frame returned');
    });
    await Promise.resolve();

    expect(order).toEqual(['frame', 'frame returned', 'drained']);
  });

  it('is settled as INCOMPLETE, never as drained, by the pull that would prove the mailbox empty failing', async () => {
    const svc = liveService();
    Object.assign(svc, {
      delivery: {
        ackMessages: vi.fn().mockResolvedValue(undefined),
        pullPendingMessagesJson: vi.fn().mockRejectedValue(new Error('500')),
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const wait = svc.whenGroupDrained('g-1');

    await inner(svc).fetchPendingMessages();

    // The failed pull IS the event the wait was owed: settled typed, and said.
    await expect(wait).rejects.toBeInstanceOf(MailboxListingIncompleteError);
    expect(warn.mock.calls.flat().join(' ')).toContain('1 drain waiter(s)');
  });

  it('a pull begun on the previous link does not mark the NEW link listed (socket flap mid-pull)', async () => {
    // Review of #3030, B2: P1 starts on link 1, link 2 opens, P1 then lists the mailbox. Frames
    // queued while the socket was down need link 2's own pull, which waits for the socket to settle
    // and the unresolved commits first - a long window to read "listed" in.
    const svc = liveService();
    let release!: () => void;
    Object.assign(svc, {
      delivery: {
        ackMessages: vi.fn().mockResolvedValue(undefined),
        pullPendingMessagesJson: vi
          .fn()
          .mockImplementationOnce(() => new Promise<void>((r) => (release = r)))
          .mockResolvedValue(undefined),
      },
    });
    const listed = () =>
      (svc as unknown as { mailboxEmptiedByAPull: boolean }).mailboxEmptiedByAPull;

    const p1 = inner(svc).fetchPendingMessages();
    await flushMacrotask();
    (svc as unknown as { noteSocketOpened(): void }).noteSocketOpened();
    release();
    await p1;
    expect(listed()).toBe(false);
    expect(svc.isGroupDrained('g-1')).toBe(false);

    // The new link's own pull is the one that says it.
    await inner(svc).fetchPendingMessages();
    expect(listed()).toBe(true);
    expect(svc.isGroupDrained('g-1')).toBe(true);
  });

  it('is rejected, typed, when the service is destroyed - no waiter outlives sign-out', async () => {
    const svc = liveService();
    Object.assign(svc, { destroyPlatformResources: () => undefined });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const waiting = svc.whenGroupDrained('g-1');

    svc.destroy();

    await expect(waiting).rejects.toBeInstanceOf(GroupDrainAbandonedError);
    expect(
      (svc as unknown as { pendingGroupDrainWaiters(): number }).pendingGroupDrainWaiters()
    ).toBe(0);
  });

  it('a waiter whose caller stopped is removed at once, never left for the next pull to wake', async () => {
    const svc = liveService();
    const stop = new AbortController();
    const waiting = svc.whenGroupDrained('g-1', stop.signal);

    stop.abort(new Error('the call ended'));

    await expect(waiting).rejects.toThrow('the call ended');
    expect(
      (svc as unknown as { pendingGroupDrainWaiters(): number }).pendingGroupDrainWaiters()
    ).toBe(0);
  });

  it('is rejected at once when asked AFTER the destroy - a late waiter is never left pending', async () => {
    const svc = liveService();
    Object.assign(svc, { destroyPlatformResources: () => undefined });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    svc.destroy();

    await expect(svc.whenGroupDrained('g-1')).rejects.toBeInstanceOf(GroupDrainAbandonedError);
    expect(
      (svc as unknown as { pendingGroupDrainWaiters(): number }).pendingGroupDrainWaiters()
    ).toBe(0);
  });
});
