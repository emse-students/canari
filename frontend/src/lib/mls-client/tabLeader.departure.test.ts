// @vitest-environment happy-dom
/**
 * THE LEAD IS LET GO WHEN THE PAGE LEAVES, NEVER WHEN IT ONLY MAY (review of #4223, 2026-11-29).
 *
 * The leader released its Web Lock on `beforeunload`. That event is cancelled by an unsaved-changes
 * prompt, the map and space editors' prompts, and fired by a `mailto:` or `tel:` link with no
 * departure at all - and the page that led then ran on as a follower with no request for the lock.
 * The release is now at the departure `utils/pageUnload.ts` decides: the `pagehide` (not
 * `persisted`) that follows a `beforeunload`.
 *
 * Several documents of one browser, one lock manager (`tabLeaderDocuments.test-helper.ts`).
 */
import {
  deliverBroadcasts,
  FakeBroadcastChannel,
  fakeLockManager,
  leavePage,
  openDocument,
  settle,
} from './tabLeaderDocuments.test-helper';

describe('tabLeader - the lead is released at the departure, not at beforeunload', () => {
  let manager: ReturnType<typeof fakeLockManager>;
  const origLocks = navigator.locks;

  beforeEach(() => {
    manager = fakeLockManager();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: manager.locks });
    FakeBroadcastChannel.reset();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: origLocks });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('a sole tab whose beforeunload is cancelled keeps the lead, and the member acting on it changes nothing', async () => {
    const alone = await openDocument();
    expect(alone.mod.getTabLeadership()).toBe('leader');

    // An unsaved-changes prompt answered "Stay", or a `mailto:` link: no `pagehide` follows.
    alone.fire('beforeunload');
    await settle();
    // THE DEFECT: the lock was released here and the page ran on as a follower, queued nowhere.
    expect(alone.mod.getTabLeadership()).toBe('leader');
    expect(manager.isHeld()).toBe(true);
    expect(manager.serving()).toBe(true);
    expect(alone.mod.leaderLockReleasedForUnload()).toBe(false);

    // The proof it stayed lifts the maybe-leaving state; the lead was never in question.
    alone.fire('pointerdown');
    await settle();
    expect(alone.mod.getTabLeadership()).toBe('leader');
    expect(alone.demoted).toBe(0);

    // And a real departure later still hands the lock on.
    leavePage(alone);
    await settle();
    expect(manager.isHeld()).toBe(false);
  });

  it('a cancelled beforeunload in the leader promotes no other tab', async () => {
    const leader = await openDocument();
    const follower = await openDocument();
    leader.fire('beforeunload');
    await deliverBroadcasts();
    expect(leader.mod.getTabLeadership()).toBe('leader');
    expect(follower.mod.getTabLeadership()).toBe('follower');
    expect(follower.promoted).toBe(0);
    expect(manager.queued()).toBe(1);
  });

  it('a real unload hands the lead over: beforeunload, then pagehide - prevented or not', async () => {
    const leader = await openDocument();
    const follower = await openDocument();

    // A prompt the member answered "Leave" leaves with the event prevented: the `pagehide` decides.
    leader.fire('beforeunload', { defaultPrevented: true });
    leader.fire('pagehide', { persisted: false });
    await deliverBroadcasts();

    expect(leader.mod.getTabLeadership()).toBe('follower');
    expect(leader.mod.leaderLockReleasedForUnload()).toBe(true);
    expect(follower.mod.getTabLeadership()).toBe('leader');
    expect(follower.promoted).toBe(1);
    // A leaving page is not demoted: it has no session to tear down, nor a reload to start.
    expect(leader.demoted).toBe(0);
  });

  it('a reload hands the lead to the new document, which serves at once', async () => {
    const before = await openDocument();
    leavePage(before);
    await settle();
    expect(manager.isHeld()).toBe(false);

    // The reload's page runs its election at its login, after the old document's `pagehide`.
    const after = await openDocument();
    expect(after.mod.getTabLeadership()).toBe('leader');
    expect(after.promoted).toBe(0);
    expect(manager.serving()).toBe(true);
    expect(manager.queued()).toBe(0);
  });

  it('a follower that leaves withdraws its request: the lock is never granted to a dying page', async () => {
    const leader = await openDocument();
    const follower = await openDocument();
    expect(manager.queued()).toBe(1);

    leavePage(follower);
    await settle();
    expect(manager.queued()).toBe(0);

    leavePage(leader);
    await settle();
    expect(follower.promoted).toBe(0);
    expect(manager.isHeld()).toBe(false);
  });

  it('a page shown again after leaving takes its place back: the lead it released is handed over as a lost one', async () => {
    const alone = await openDocument({ reloadsOnDemotion: false });
    leavePage(alone);
    await settle();
    expect(manager.isHeld()).toBe(false);

    // Any `pageshow` proves the document alive: its session hears the lead moved, and it queues again.
    alone.fire('pageshow', { persisted: false });
    await settle();
    expect(alone.demotions).toEqual(['lead-moved']);
    expect(alone.mod.leaderLockReleasedForUnload()).toBe(false);
    // The lock was free: granted at once, promoted in place - its copy reloads before it serves.
    expect(alone.mod.getTabLeadership()).toBe('leader');
    expect(alone.promoted).toBe(1);
  });
});
