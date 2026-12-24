// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * THE NATIVE SIDE SAYS AN ANSWER WAITS, AND THE PAGE DRAINS IT - ONCE (calls-answer-from-ring.md, "The iPhone's
 * answer never joined"). Driven through a real window event against a mocked native command: the
 * file is drained by `read_and_clear_pending_call_accept` and the answer handed over once, even when
 * the event fires twice.
 */
const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('$lib/utils/sessionLog', () => ({ appendLog: vi.fn() }));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => true }));
/** The platform, and the native "unlocked and active" fact the iPhone's drain is gated on. */
let ios = false;
let unlockedAndActive = true;
const deviceLockRead = vi.fn(async () => unlockedAndActive);
vi.mock('$lib/utils/appVersion', () => ({ isIosTauriRuntime: () => ios }));
vi.mock('$lib/mobile/deviceLock', () => ({ deviceUnlockedAndActive: () => deviceLockRead() }));
/** The tab's side of the election, and the leader-change subscribers, driven by each test. */
let leadership: 'undecided' | 'leader' | 'follower' = 'leader';
/** Whether the page runs in a single-instance webview (the election's own rule for Tauri). */
let singleWebview = true;
/** Ends the pending election, when a test started one. */
let decideElection: ((side: 'leader' | 'follower') => void) | null = null;
const leaderChanged = new Set<(why: string) => void>();
vi.mock('$lib/mls-client/tabLeader', () => ({
  getTabLeadership: () => leadership,
  whenTabLeadershipDecided: () =>
    new Promise<'leader' | 'follower'>((resolve) => {
      decideElection = resolve;
    }),
  isSingleWebviewRuntime: () => singleWebview,
  onLeaderTabChanged: (fn: (why: string) => void) => {
    leaderChanged.add(fn);
    return () => leaderChanged.delete(fn);
  },
}));

const {
  NATIVE_CALL_ACCEPT_EVENT,
  drainNativePendingCallAccept,
  hasFreshNativeCallAnswer,
  listenForNativeCallAccept,
  setPendingCallAcceptHandler,
  setPendingCallAcceptRecordedListener,
  setSessionCaughtUp,
  takePendingCallAccept,
} = await import('./pendingCallAccept');

/** The native file: present once, then removed by the drain that read it. */
function nativeFileHolding(answer: object): void {
  let file: string | null = JSON.stringify(answer);
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd !== 'read_and_clear_pending_call_accept') throw new Error(`unexpected ${cmd}`);
    const raw = file;
    file = null;
    return raw;
  });
}

/** Lets the drains the events started run to their end. */
const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  setSessionCaughtUp(false);
  setPendingCallAcceptHandler(null);
  takePendingCallAccept();
  invoke.mockReset();
  leadership = 'leader';
  singleWebview = true;
  setPendingCallAcceptRecordedListener(null);
  ios = false;
  unlockedAndActive = true;
  deviceLockRead.mockClear();
});

describe('canari:call-accept', () => {
  it('drains the native file and hands the answer over once, even when it fires twice', async () => {
    const handler = vi.fn((_why: string) => takePendingCallAccept());
    setPendingCallAcceptHandler(handler);
    setSessionCaughtUp(true);
    nativeFileHolding({
      groupId: 'group-1',
      callId: 'call-1',
      callerId: 'peer',
      hasVideo: false,
      acceptedAt: Date.now(),
    });
    const stop = listenForNativeCallAccept();

    window.dispatchEvent(new CustomEvent(NATIVE_CALL_ACCEPT_EVENT));
    window.dispatchEvent(new CustomEvent(NATIVE_CALL_ACCEPT_EVENT));
    await settle();

    expect(invoke).toHaveBeenCalledWith('read_and_clear_pending_call_accept');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.results[0]?.value).toMatchObject({ callId: 'call-1', groupId: 'group-1' });
    stop();
  });

  it('at the PIN gate the answer is handed over at once - the session shows the call, its join waits', async () => {
    const handler = vi.fn();
    setPendingCallAcceptHandler(handler);
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() });
    const stop = listenForNativeCallAccept();

    window.dispatchEvent(new CustomEvent(NATIVE_CALL_ACCEPT_EVENT));
    await settle();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith('the answer was recorded');
    stop();
  });

  it('drains nothing once unsubscribed', async () => {
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() });
    listenForNativeCallAccept()();
    window.dispatchEvent(new CustomEvent(NATIVE_CALL_ACCEPT_EVENT));
    await settle();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('a FOLLOWER tab leaves the file for the leader, and the tab taking the lead reads it', async () => {
    const handler = vi.fn((_why: string) => takePendingCallAccept());
    setPendingCallAcceptHandler(handler);
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() });
    leadership = 'follower';
    const stop = listenForNativeCallAccept();

    window.dispatchEvent(new CustomEvent(NATIVE_CALL_ACCEPT_EVENT));
    await settle();
    expect(invoke).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();

    leadership = 'leader';
    for (const fn of leaderChanged) fn('promoted');
    await settle();
    expect(invoke).toHaveBeenCalledWith('read_and_clear_pending_call_accept');
    expect(handler).toHaveBeenCalledTimes(1);
    stop();
  });
});

/**
 * A COLD START DECIDES ITS UNLOCK FROM THE ANSWER (owner decision of 2026-12-05): the login flow
 * joins the drain before it chooses between the fingerprint and the call-only unlock, so the drain
 * must neither wait for the election the login itself starts nor race a second drain into reading
 * an emptied file.
 */
describe('the drain a cold start decides on', () => {
  it('a single webview drains before any election - the election would answer leader anyway', async () => {
    leadership = 'undecided';
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() });
    await drainNativePendingCallAccept();
    expect(invoke).toHaveBeenCalledWith('read_and_clear_pending_call_accept');
    expect(hasFreshNativeCallAnswer()).toBe(true);
  });

  it('a browser tab with no decided side still waits for its election', async () => {
    leadership = 'undecided';
    singleWebview = false;
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() });
    const drained = drainNativePendingCallAccept();
    await settle();
    expect(invoke).not.toHaveBeenCalled();
    expect(hasFreshNativeCallAnswer()).toBe(false);
    // The election answers follower: the file stays for the leader, and the drain ends.
    decideElection?.('follower');
    await drained;
    expect(invoke).not.toHaveBeenCalled();
  });

  it('two drains at once record the answer ONCE and both see it', async () => {
    const recorded = vi.fn();
    setPendingCallAcceptRecordedListener(recorded);
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() });
    await Promise.all([drainNativePendingCallAccept(), drainNativePendingCallAccept()]);
    // The second request runs one more pass after the first, which finds the file gone.
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(hasFreshNativeCallAnswer()).toBe(true);
  });

  it('an answer older than the bound is not a fresh native answer', async () => {
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() - 10 * 60_000 });
    await drainNativePendingCallAccept();
    expect(hasFreshNativeCallAnswer()).toBe(false);
  });
});

/**
 * ON THE IPHONE, A DRAIN BEFORE THE APP IS ACTIVE ON AN UNLOCKED PHONE LEAVES THE FILE (GO re-review
 * of #4470): a PushKit background launch, or a CallKit answer still on the lock screen, must not
 * spend the answer - on a `phone-locked` refusal of the call-answer unlock, or in a memory a CallKit
 * End can no longer cancel. The handover at activation tells the page, which drains it then.
 */
describe('the iPhone drains the answer only once the app is active on an unlocked phone', () => {
  it('a background launch leaves the file; the handover drains it ONCE and decides again', async () => {
    ios = true;
    unlockedAndActive = false;
    const recorded = vi.fn();
    setPendingCallAcceptRecordedListener(recorded);
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() });

    // The mount and the cold start drain while the app is in the background: nothing is read.
    await Promise.all([drainNativePendingCallAccept(), drainNativePendingCallAccept()]);
    expect(deviceLockRead).toHaveBeenCalledTimes(2);
    expect(invoke).not.toHaveBeenCalled();
    expect(hasFreshNativeCallAnswer()).toBe(false);
    expect(recorded).not.toHaveBeenCalled();

    // The person unlocks and the app becomes active: the handover's event drains it.
    unlockedAndActive = true;
    const stop = listenForNativeCallAccept();
    window.dispatchEvent(new CustomEvent(NATIVE_CALL_ACCEPT_EVENT));
    await settle();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(hasFreshNativeCallAnswer()).toBe(true);
    expect(recorded).toHaveBeenCalledTimes(1);

    // Single-use: a repeated handover finds the file gone and decides nothing a second time.
    window.dispatchEvent(new CustomEvent(NATIVE_CALL_ACCEPT_EVENT));
    await settle();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(recorded).toHaveBeenCalledTimes(1);
    stop();
  });

  it('an answer left past its bound is drained at the handover but is no fresh answer', async () => {
    ios = true;
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() - 10 * 60_000 });
    await drainNativePendingCallAccept();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(hasFreshNativeCallAnswer()).toBe(false);
  });

  it('Android drains at once, unlocked or not - its answer intent is the activation', async () => {
    unlockedAndActive = false;
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() });
    await drainNativePendingCallAccept();
    expect(deviceLockRead).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(hasFreshNativeCallAnswer()).toBe(true);
  });
});

/**
 * THE HANDOVER'S EVENT IS NEVER ABSORBED BY A DRAIN THAT DECIDED BEFORE IT (final check of #4470):
 * a pass in flight that read the iPhone as not yet active leaves the file; the activation event
 * arriving during that pass must still get the file drained - once.
 */
describe('a drain asked during a refusing drain runs again', () => {
  it('the activation event during a not-active pass still drains the answer exactly once', async () => {
    ios = true;
    unlockedAndActive = false;
    const recorded = vi.fn();
    setPendingCallAcceptRecordedListener(recorded);
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() });
    // The first pass's device read is held open: the app is not active when it answers.
    let answerFirstRead: ((v: boolean) => void) | null = null;
    deviceLockRead.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answerFirstRead = resolve;
        })
    );
    const stop = listenForNativeCallAccept();

    const mountDrain = drainNativePendingCallAccept();
    await settle();
    expect(answerFirstRead).not.toBeNull();
    // didBecomeActive: the phone is now unlocked and active, and the handover tells the page
    // while the first pass is still in flight.
    unlockedAndActive = true;
    window.dispatchEvent(new CustomEvent(NATIVE_CALL_ACCEPT_EVENT));
    answerFirstRead!(false);
    await mountDrain;
    await settle();

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(hasFreshNativeCallAnswer()).toBe(true);
    stop();
  });
});
