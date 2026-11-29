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

  it('a prevented beforeunload moves nothing; the pagehide after it hands the lead over', async () => {
    const leader = await openDocument();
    const follower = await openDocument();

    // A prompt is up: nothing is decided yet, whatever the member answers.
    leader.fire('beforeunload', { defaultPrevented: true });
    await deliverBroadcasts();
    expect(leader.mod.getTabLeadership()).toBe('leader');
    expect(follower.promoted).toBe(0);

    // Answered "Leave": the event stays prevented, and the `pagehide` decides.
    leader.fire('pagehide', { persisted: false });
    await deliverBroadcasts();
    expect(leader.mod.getTabLeadership()).toBe('follower');
    expect(leader.mod.leaderLockReleasedForUnload()).toBe(true);
    expect(follower.mod.getTabLeadership()).toBe('leader');
    expect(follower.promoted).toBe(1);
    // A leaving page is not demoted: it has no session to tear down, nor a reload to start.
    expect(leader.demoted).toBe(0);
  });

  /** The Navigation Timing record of the document opened next says how it was started. */
  function nextDocumentStartedBy(type: 'reload' | 'navigate'): void {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { type } as unknown as PerformanceEntry,
    ]);
  }

  it("a reload whose login runs BEFORE the old page's pagehide waits for its predecessor and leads - no promotion, no second reload", async () => {
    const before = await openDocument();
    // Its own client id is read from the browser's record once it serves (answered on a later task).
    await deliverBroadcasts();

    // CHROMIUM'S ORDER: the new document commits and logs in while the old one has only had its
    // `beforeunload` - its unload runs later, in its own process.
    before.fire('beforeunload');
    nextDocumentStartedBy('reload');
    const after = await openDocument({ pending: true });
    await deliverBroadcasts();
    expect(after.mod.getTabLeadership()).toBe('undecided');
    expect(before.mod.getTabLeadership()).toBe('leader');

    before.fire('pagehide', { persisted: false });
    await deliverBroadcasts();
    expect(await after.elected).toBe(true);
    expect(after.mod.getTabLeadership()).toBe('leader');
    // THE DEFECT: it followed, was granted the lock from the queue, and reloaded once more.
    expect(after.promoted).toBe(0);
    expect(manager.serving()).toBe(true);
    expect(sessionStorage.getItem('canari_tab_leader_predecessor')).toBeNull();
  });

  it('the mark stays when the page stays, is removed when the leader stops leading, and a page not started by a reload takes the ordinary path', async () => {
    const leader = await openDocument();
    await deliverBroadcasts();
    leader.fire('beforeunload');
    expect(sessionStorage.getItem('canari_tab_leader_predecessor')).not.toBeNull();
    // A proof it stayed is not a proof it will not leave (a click during a slow navigation).
    leader.fire('pointerdown');
    expect(sessionStorage.getItem('canari_tab_leader_predecessor')).not.toBeNull();

    // The next document was a navigation, not a reload: it spends the mark, probes, and follows.
    nextDocumentStartedBy('navigate');
    const other = await openDocument();
    expect(other.mod.getTabLeadership()).toBe('follower');
    expect(sessionStorage.getItem('canari_tab_leader_predecessor')).toBeNull();

    // Marked again, then the lead is given up: a follower is nobody's predecessor.
    leader.fire('beforeunload');
    expect(sessionStorage.getItem('canari_tab_leader_predecessor')).not.toBeNull();
    leader.mod.setTabLeadEligibility(false, 'session unavailable');
    await settle();
    expect(sessionStorage.getItem('canari_tab_leader_predecessor')).toBeNull();
  });

  it('a copied mark is spent by a document that runs no election: a reload of that tab does not wait on a live leader', async () => {
    const original = await openDocument();
    await deliverBroadcasts();
    // A prompt answered "Stay" leaves the mark; "Duplicate tab" copies `sessionStorage`.
    original.fire('beforeunload');
    original.fire('pointerdown');
    expect(sessionStorage.getItem('canari_tab_leader_predecessor')).not.toBeNull();

    // The duplicate stops at its login screen: no election, but the import spent the mark.
    await openDocument({ noElection: true });
    expect(sessionStorage.getItem('canari_tab_leader_predecessor')).toBeNull();

    // F5 in the duplicate: a `reload`, while the original - the mark's client - holds the lock.
    nextDocumentStartedBy('reload');
    const reloaded = await openDocument();
    // THE DEFECT: it waited in the queue for a release a living leader never makes.
    expect(reloaded.mod.getTabLeadership()).toBe('follower');
    expect(original.mod.getTabLeadership()).toBe('leader');
  });

  it('a page waiting on a predecessor that stays follows it when it says it still serves', async () => {
    const original = await openDocument();
    await deliverBroadcasts();
    original.fire('beforeunload');
    nextDocumentStartedBy('reload');
    const waiting = await openDocument({ pending: true });
    await deliverBroadcasts();
    expect(waiting.mod.getTabLeadership()).toBe('undecided');

    // The prompt was answered "Stay": the leader says `leader_serving` again, and the wait ends on it.
    original.fire('pointerdown');
    await deliverBroadcasts();
    expect(await waiting.elected).toBe(false);
    expect(waiting.mod.getTabLeadership()).toBe('follower');
    expect(original.mod.getTabLeadership()).toBe('leader');
  });

  it('a leader whose page is clicked during a slow navigation still hands the lead to its reload at the pagehide', async () => {
    const before = await openDocument();
    await deliverBroadcasts();
    before.fire('beforeunload');
    // The member clicks while the navigation loads: the departure model reads it as "stayed".
    before.fire('pointerdown');
    nextDocumentStartedBy('reload');
    const after = await openDocument({ pending: true });
    await deliverBroadcasts();
    expect(after.mod.getTabLeadership()).toBe('undecided');

    // The `pagehide` comes, with no `beforeunload` since the click: still a departure for the lead.
    before.fire('pagehide', { persisted: false });
    await deliverBroadcasts();
    expect(before.mod.getTabLeadership()).toBe('follower');
    expect(await after.elected).toBe(true);
    expect(after.promoted).toBe(0);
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
    // No engine should deliver one after a non-persisted `pagehide`: it is said as an accusation.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    alone.fire('pageshow', { persisted: false });
    await settle();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('a pageshow followed a non-persisted pagehide')
    );
    expect(alone.demotions).toEqual(['lead-moved']);
    expect(alone.mod.leaderLockReleasedForUnload()).toBe(false);
    // The lock was free: granted at once, promoted in place - its copy reloads before it serves.
    expect(alone.mod.getTabLeadership()).toBe('leader');
    expect(alone.promoted).toBe(1);
  });
});
