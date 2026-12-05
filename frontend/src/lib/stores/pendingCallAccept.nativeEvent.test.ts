// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * THE NATIVE SIDE SAYS AN ANSWER WAITS, AND THE PAGE DRAINS IT - ONCE (calls.md, "The iPhone's
 * answer never joined"). Driven through a real window event against a mocked native command: the
 * file is drained by `read_and_clear_pending_call_accept` and the answer handed over once, even when
 * the event fires twice.
 */
const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('$lib/utils/sessionLog', () => ({ appendLog: vi.fn() }));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => true }));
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

  it('two drains at once read the file ONCE and both see the answer', async () => {
    const recorded = vi.fn();
    setPendingCallAcceptRecordedListener(recorded);
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() });
    await Promise.all([drainNativePendingCallAccept(), drainNativePendingCallAccept()]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(hasFreshNativeCallAnswer()).toBe(true);
  });

  it('an answer older than the bound is not a fresh native answer', async () => {
    nativeFileHolding({ groupId: 'g', callId: 'c', acceptedAt: Date.now() - 10 * 60_000 });
    await drainNativePendingCallAccept();
    expect(hasFreshNativeCallAnswer()).toBe(false);
  });
});
