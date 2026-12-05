/**
 * THE BROADCASTER'S STATE MACHINE with a fake camera, recorder, uploader and server: preview ->
 * live -> (reconnecting) -> away -> live again on the SAME live -> ended, by every road the brief
 * names - the End button, a 410 from the uploader, a return after the window, a lens taken, and the
 * screen leaving. No real clock, no real sleep.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveRefusalError } from './api';
import { LiveBroadcast, startProblemOf } from './liveBroadcast.svelte';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { fakeCamera, fakeDeps, liveView, LIMITS, LIVE_ID, KEY } from './liveBroadcast.test-helper';
import { FakeMediaStream, studioOn } from './liveStudio.test-helper';
import { CameraAccessError } from '$lib/reels/cameraAccess';
import { fragment, initSegment, join, readTimes } from './fmp4.test-helper';
import {
  LIVE_BACKLOG_MARGIN_SEGMENTS,
  LIVE_RECORDER_STOP_BOUND_MS,
  LIVE_SEGMENT_MS,
} from './constants';

const ended = () => new LiveRefusalError(410, 'LIVE_ENDED', 'ended', 'ended', null, null, null);
const cut = () =>
  new LiveRefusalError(410, 'LIVE_ENDED', 'ended', 'ended', null, null, null, 'cut');
const refused = (code: string) =>
  new LiveRefusalError(409, code, code, 'refused', null, null, null);

async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

/** A broadcast in preview with the camera open and the limits read. */
async function ready(associationId: string | null = null) {
  const f = fakeDeps();
  const cam = fakeCamera();
  const b = new LiveBroadcast(cam.session, associationId, f.deps);
  await cam.session.start();
  await b.loadLimits();
  return { ...f, cam, b };
}

/** One recorder chunk through the real pipeline, and the queue it reached. */
async function chunk(r: { onChunk: (c: Blob) => void }, bytes: Uint8Array) {
  r.onChunk(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  await vi.waitFor(() => undefined);
  await settle();
}

beforeEach(() => {
  for (const level of ['debug', 'log', 'warn'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LiveBroadcast - preview and start', () => {
  it('Start waits for the camera AND the server limits, and is refused on an engine that cannot record', async () => {
    const f = fakeDeps();
    const cam = fakeCamera();
    const b = new LiveBroadcast(cam.session, null, f.deps);
    expect(b.canStart).toBe(false);
    await cam.session.start();
    expect(b.canStart).toBe(false);
    await b.loadLimits();
    expect(b.canStart).toBe(true);

    const g = fakeDeps();
    g.deps.recordingSupported.mockReturnValue(false);
    const c2 = fakeCamera();
    const b2 = new LiveBroadcast(c2.session, null, g.deps);
    await c2.session.start();
    await b2.loadLimits();
    await b2.start();
    expect(b2.startProblem).toBe('unsupported');
    expect(g.deps.startLive).not.toHaveBeenCalled();
  });

  it('limits: a bare gateway 404 is the switch, no answer is offline', async () => {
    const f = fakeDeps();
    f.deps.fetchLiveLimits.mockRejectedValueOnce(
      new LiveRefusalError(404, null, 'off', 'disabled', null, null, null)
    );
    const b = new LiveBroadcast(fakeCamera().session, null, f.deps);
    await b.loadLimits();
    expect(b.limitsProblem).toBe('disabled');
    f.deps.fetchLiveLimits.mockRejectedValueOnce(new TransportFailureError(new TypeError('x')));
    await b.loadLimits();
    expect(b.limitsProblem).toBe('offline');
  });

  it('goes on air: the generated key and the association reach the server, a recorder runs on the open camera, the screen is held', async () => {
    const { b, deps, recorders, cam } = await ready('asso-1');
    await b.start();
    expect(deps.startLive).toHaveBeenCalledWith(KEY, 'asso-1', undefined, null, false);
    expect(b.phase).toBe('live');
    expect(b.liveId).toBe(LIVE_ID);
    expect(recorders).toHaveLength(1);
    expect(recorders[0].stream).toBe(cam.session.stream);
    expect(deps.wakeLock.hold).toHaveBeenCalled();
  });

  it('a suspension keeps its end date, a withdrawal has its own reason', async () => {
    const { b, deps } = await ready();
    deps.startLive.mockRejectedValueOnce(
      new LiveRefusalError(
        403,
        'LIVE_BROADCAST_SUSPENDED',
        '',
        'suspended',
        null,
        null,
        null,
        null,
        '2026-11-20T10:00:00.000Z'
      )
    );
    await b.start();
    expect(b.startProblem).toBe('suspended');
    expect(b.startSuspendedUntil).toBe('2026-11-20T10:00:00.000Z');
    expect(
      startProblemOf(
        new LiveRefusalError(403, 'LIVE_BROADCAST_WITHDRAWN', '', 'withdrawn', null, null, null)
      )
    ).toBe('withdrawn');
  });

  it('a refused start returns to the preview with its reason, read from the code', async () => {
    const { b, deps } = await ready();
    deps.startLive.mockRejectedValueOnce(refused('LIVE_ALREADY_OPEN'));
    await b.start();
    expect(b.phase).toBe('preview');
    expect(b.startProblem).toBe('already-open');
    expect(startProblemOf(refused('LIVE_MUTED'))).toBe('muted');
    expect(
      startProblemOf(
        new LiveRefusalError(403, 'LIVE_ASSOCIATION_FORBIDDEN', '', 'refused', null, null, null)
      )
    ).toBe('association-forbidden');
    expect(
      startProblemOf(
        new LiveRefusalError(403, 'LIVE_ASSOCIATION_ARCHIVED', '', 'refused', null, null, null)
      )
    ).toBe('association-archived');
    expect(
      startProblemOf(
        new LiveRefusalError(429, 'LIVE_START_RATE', '', 'rate-limited', null, null, null)
      )
    ).toBe('rate-limited');
    expect(startProblemOf(new TransportFailureError(new TypeError('x')))).toBe('offline');
  });
});

describe('LiveBroadcast - the first-live rules (L11)', () => {
  const NEVER = { version: 1, acceptedVersion: null, acceptedAt: null };
  const rulesRefusal = () =>
    new LiveRefusalError(403, 'LIVE_RULES_NOT_ACCEPTED', '', 'refused', null, null, null);

  it('never accepted: Start waits for "I accept", and the start then carries the version', async () => {
    const f = fakeDeps();
    f.deps.fetchLiveRules.mockResolvedValue(NEVER);
    const cam = fakeCamera();
    const b = new LiveBroadcast(cam.session, null, f.deps);
    await cam.session.start();
    await b.loadLimits();
    expect(b.rulesPending).toBe(true);
    expect(b.canStart).toBe(false);
    b.acceptRules();
    expect(b.rulesPending).toBe(false);
    expect(b.canStart).toBe(true);
    await b.start();
    expect(f.deps.startLive).toHaveBeenCalledWith(KEY, undefined, 1, null, false);
    expect(b.phase).toBe('live');
  });

  it('accepted at this version before: no rules step, and the start carries no version', async () => {
    const { b, deps } = await ready();
    expect(b.rulesPending).toBe(false);
    await b.start();
    expect(deps.startLive).toHaveBeenCalledWith(KEY, undefined, undefined, null, false);
  });

  it('the rules changed since (accepted v1, now v2): shown again', async () => {
    const f = fakeDeps();
    f.deps.fetchLiveRules.mockResolvedValue({ version: 2, acceptedVersion: 1, acceptedAt: 'x' });
    const b = new LiveBroadcast(fakeCamera().session, null, f.deps);
    await b.loadLimits();
    expect(b.rulesPending).toBe(true);
  });

  it('LIVE_RULES_NOT_ACCEPTED: the rules are read again and shown, with their own sentence', async () => {
    const { b, deps } = await ready();
    deps.startLive.mockRejectedValueOnce(rulesRefusal());
    deps.fetchLiveRules.mockResolvedValueOnce({ version: 2, acceptedVersion: 1, acceptedAt: 'x' });
    await b.start();
    expect(b.phase).toBe('preview');
    expect(b.startProblem).toBe('rules-not-accepted');
    expect(deps.fetchLiveRules).toHaveBeenCalledTimes(2);
    expect(b.rulesPending).toBe(true);
    b.acceptRules();
    expect(b.startProblem).toBeNull();
    await b.start();
    expect(deps.startLive).toHaveBeenLastCalledWith(KEY, undefined, 2, null, false);
  });

  it('LIVE_RULES_NOT_ACCEPTED with the re-read failing: the limits Retry, Start waits', async () => {
    const { b, deps } = await ready();
    deps.startLive.mockRejectedValueOnce(rulesRefusal());
    deps.fetchLiveRules.mockRejectedValueOnce(new TransportFailureError(new TypeError('x')));
    await b.start();
    expect(b.limitsProblem).toBe('offline');
    expect(b.rules).toBeNull();
    expect(b.canStart).toBe(false);
  });

  it('a rules read that fails is the limits problem, and Start waits', async () => {
    const f = fakeDeps();
    f.deps.fetchLiveRules.mockRejectedValueOnce(new TransportFailureError(new TypeError('x')));
    const cam = fakeCamera();
    const b = new LiveBroadcast(cam.session, null, f.deps);
    await cam.session.start();
    await b.loadLimits();
    expect(b.limitsProblem).toBe('offline');
    expect(b.canStart).toBe(false);
  });

  it('LIVE_MUTED is its own sentence, and records nothing about the rules', async () => {
    const { b, deps } = await ready();
    deps.startLive.mockRejectedValueOnce(
      new LiveRefusalError(403, 'LIVE_MUTED', '', 'refused', null, null, null)
    );
    await b.start();
    expect(b.startProblem).toBe('muted');
    expect(deps.fetchLiveRules).toHaveBeenCalledTimes(1);
  });
});

describe('LiveBroadcast - the right to broadcast, read before Start (WP-L8)', () => {
  const UNTIL = '2026-11-20T10:00:00.000Z';
  const CLEAR = { cutsOnRecord: 1, suspendedUntil: null, withdrawnAt: null };
  const SUSPENDED = { cutsOnRecord: 2, suspendedUntil: UNTIL, withdrawnAt: null };
  const WITHDRAWN = {
    cutsOnRecord: 3,
    suspendedUntil: UNTIL,
    withdrawnAt: '2026-11-01T08:00:00.000Z',
  };
  const suspendedRefusal = () =>
    new LiveRefusalError(
      403,
      'LIVE_BROADCAST_SUSPENDED',
      '',
      'suspended',
      null,
      null,
      null,
      null,
      UNTIL
    );

  async function readyWith(standing: typeof CLEAR | typeof SUSPENDED | typeof WITHDRAWN) {
    const f = fakeDeps();
    f.deps.fetchLiveStanding.mockResolvedValue(standing);
    const cam = fakeCamera();
    const b = new LiveBroadcast(cam.session, null, f.deps);
    await cam.session.start();
    await b.loadLimits();
    return { ...f, b };
  }

  it('a member with cuts on record and no suspension may start', async () => {
    const { b } = await readyWith(CLEAR);
    expect(b.standingBar).toBeNull();
    expect(b.canStart).toBe(true);
  });

  it('a running suspension is known before Start: Start is not offered and no start is sent', async () => {
    const { b, deps } = await readyWith(SUSPENDED);
    expect(b.standingBar).toBe('suspended');
    expect(b.standing?.suspendedUntil).toBe(UNTIL);
    expect(b.canStart).toBe(false);
    await b.start();
    expect(deps.startLive).not.toHaveBeenCalled();
    expect(b.startProblem).toBeNull();
  });

  it('a withdrawal comes before a suspension: it has no end to wait for', async () => {
    const { b } = await readyWith(WITHDRAWN);
    expect(b.standingBar).toBe('withdrawn');
    expect(b.canStart).toBe(false);
  });

  it('a standing that cannot be read is the limits problem, and Start waits', async () => {
    const f = fakeDeps();
    f.deps.fetchLiveStanding.mockRejectedValueOnce(new TransportFailureError(new TypeError('x')));
    const cam = fakeCamera();
    const b = new LiveBroadcast(cam.session, null, f.deps);
    await cam.session.start();
    await b.loadLimits();
    expect(b.limitsProblem).toBe('offline');
    expect(b.standing).toBeNull();
    expect(b.canStart).toBe(false);
    // The Retry reads the three again.
    await b.loadLimits();
    expect(b.limitsProblem).toBeNull();
    expect(b.canStart).toBe(true);
  });

  it('reading again after the suspension ended offers Start', async () => {
    const { b, deps } = await readyWith(SUSPENDED);
    deps.fetchLiveStanding.mockResolvedValue(CLEAR);
    await b.loadLimits();
    expect(b.standingBar).toBeNull();
    expect(b.canStart).toBe(true);
  });

  it('a start refused for a suspension that landed since: the standing is read again and says it, once', async () => {
    const { b, deps } = await readyWith(CLEAR);
    deps.startLive.mockRejectedValueOnce(suspendedRefusal());
    deps.fetchLiveStanding.mockResolvedValue(SUSPENDED);
    await b.start();
    expect(deps.fetchLiveStanding).toHaveBeenCalledTimes(2);
    expect(b.phase).toBe('preview');
    expect(b.standingBar).toBe('suspended');
    expect(b.startProblem).toBeNull();
    expect(b.canStart).toBe(false);
  });

  it('a start refused for the standing whose re-read fails: the limits Retry, Start waits', async () => {
    const { b, deps } = await readyWith(CLEAR);
    deps.startLive.mockRejectedValueOnce(suspendedRefusal());
    deps.fetchLiveStanding.mockRejectedValueOnce(new TransportFailureError(new TypeError('x')));
    await b.start();
    expect(b.limitsProblem).toBe('offline');
    expect(b.standing).toBeNull();
    expect(b.canStart).toBe(false);
  });
});

describe('LiveBroadcast - on air', () => {
  it("a chunk is sealed for the live and queued at the uploader's next index", async () => {
    const { b, deps, recorders, uploaders } = await ready();
    await b.start();
    await chunk(recorders[0], join(initSegment(), fragment()));
    expect(uploaders[0].sent.map((s) => s.index)).toEqual([0]);
    expect(deps.seal).toHaveBeenCalledWith(KEY, LIVE_ID, 0, expect.any(Uint8Array));
  });

  it('a retried send shows "reconnecting" with the backlog, a stored one clears it', async () => {
    const { b, uploaders } = await ready();
    await b.start();
    const u = uploaders[0];
    u.backlog = 3;
    u.options.onRetry!(0, 1, new TransportFailureError(new TypeError('x')));
    expect(b.health).toBe('retrying');
    expect(b.backlog).toBe(3);
    u.backlog = 0;
    u.options.onStored!({ index: 0, name: 'n', nextIndex: 1 });
    expect(b.health).toBe('ok');
    expect(b.backlog).toBe(0);
  });

  it("a 410 from the uploader ends the screen with the server's cause, and asks no end of a live already ended", async () => {
    const { b, deps, uploaders, recorders, cam } = await ready();
    await b.start();
    uploaders[0].options.onStopped!(ended());
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('server');
    expect(deps.endLive).not.toHaveBeenCalled();
    expect(recorders[0].stop).toHaveBeenCalled();
    expect(cam.control.opened[0].video.stop).toHaveBeenCalled();
    expect(deps.wakeLock.release).toHaveBeenCalled();
  });

  it('a 410 whose endReason is cut ends the screen as a moderation cut, with no end asked', async () => {
    const { b, deps, uploaders } = await ready();
    await b.start();
    uploaders[0].options.onStopped!(cut());
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('cut');
    expect(deps.endLive).not.toHaveBeenCalled();
  });

  it("a 410 whose endReason is association ends the screen as the association's end (decision 7)", async () => {
    const { b, deps, uploaders } = await ready();
    await b.start();
    uploaders[0].options.onStopped!(
      new LiveRefusalError(410, 'LIVE_ENDED', 'ended', 'ended', null, null, null, 'association')
    );
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('association');
    expect(deps.endLive).not.toHaveBeenCalled();
  });

  it("a cut heard while the End drains is the moderators', not the member's", async () => {
    const { b, uploaders } = await ready();
    await b.start();
    let drain!: () => void;
    uploaders[0].idle.mockImplementation(() => new Promise<void>((r) => (drain = r)));
    const ending = b.end();
    await vi.waitFor(() => expect(uploaders[0].idle).toHaveBeenCalled());
    uploaders[0].options.onStopped!(cut());
    drain();
    await ending;
    expect(b.endCause).toBe('cut');
  });

  it('any other stopping refusal ends as failed, and the live is ended on the server too', async () => {
    const { b, deps, uploaders } = await ready();
    await b.start();
    uploaders[0].options.onStopped!(refused('LIVE_SEGMENT_CONFLICT'));
    expect(b.endCause).toBe('failed');
    expect(deps.endLive).toHaveBeenCalledWith(LIVE_ID);
  });

  it("the chat's end verdict ends the screen exactly as the uploader's would; anything else is ignored", async () => {
    const { b, deps } = await ready();
    await b.start();
    b.chatHeardEnd(refused('LIVE_SEGMENT_CONFLICT'));
    expect(b.phase).toBe('live');
    b.chatHeardEnd(ended());
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('server');
    expect(deps.endLive).not.toHaveBeenCalled();
    // A second report after the end changes nothing.
    b.chatHeardEnd(ended());
    expect(b.endCause).toBe('server');
  });

  it("the chat's 410 with endReason 'cut' ends the screen as a cut", async () => {
    const { b } = await ready();
    await b.start();
    b.chatHeardEnd(new LiveRefusalError(410, 'LIVE_ENDED', '', 'ended', null, null, null, 'cut'));
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('cut');
  });

  it('the chat reads the key the live was started with', async () => {
    const { b } = await ready();
    expect(b.chatKey).toBeNull();
    await b.start();
    expect(b.chatKey).toBe(KEY);
  });

  it('End: the recorder stops, the last chunk is queued, the queue drains, THEN the live is ended', async () => {
    const { b, deps, recorders, uploaders } = await ready();
    await b.start();
    await chunk(recorders[0], initSegment());
    const order: string[] = [];
    recorders[0].stop.mockImplementation(async () => {
      order.push('recorder stopped');
      recorders[0].onChunk(new Blob([fragment() as Uint8Array<ArrayBuffer>]));
    });
    uploaders[0].idle.mockImplementation(async () => {
      order.push(`idle with ${uploaders[0].sent.length} sent`);
    });
    deps.endLive.mockImplementation(async () => {
      order.push('end');
      return { id: LIVE_ID, endedAt: 'x', endReason: 'broadcaster' as const };
    });
    await b.end();
    expect(order).toEqual(['recorder stopped', 'idle with 1 sent', 'end']);
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('broadcaster');
  });

  it('End offline: the camera and the screen lock are given back BEFORE the queue drains, and the drain is bounded by the reconnect window', async () => {
    const { b, deps, uploaders, cam, fireTimers } = await ready();
    await b.start();
    uploaders[0].idle.mockImplementation(() => new Promise(() => {})); // offline: never drains
    const ending = b.end();
    await vi.waitFor(() => expect(cam.control.opened[0].video.stop).toHaveBeenCalled());
    expect(b.phase).toBe('ending');
    expect(deps.wakeLock.release).toHaveBeenCalled();
    expect(uploaders[0].stop).not.toHaveBeenCalled();
    fireTimers(LIMITS.reconnectWindowMs);
    await ending;
    expect(uploaders[0].stop).toHaveBeenCalled(); // the unsent queue is dropped
    expect(deps.endLive).toHaveBeenCalledWith(LIVE_ID);
    expect(b.phase).toBe('ended');
  });

  it('End with a recorder that never answers its stop: the wait is bounded, then the live ends', async () => {
    const { b, deps, recorders, fireTimers } = await ready();
    await b.start();
    recorders[0].stop.mockImplementation(() => new Promise(() => {}));
    const ending = b.end();
    await settle();
    expect(deps.endLive).not.toHaveBeenCalled();
    fireTimers(LIVE_RECORDER_STOP_BOUND_MS);
    await ending;
    expect(deps.endLive).toHaveBeenCalledTimes(1);
    expect(b.phase).toBe('ended');
  });

  it('End settles the screen BEFORE the request resolves, and an unanswered end is retried when the link is back, then answered once', async () => {
    const { b, deps, reconnect, reconnectListeners } = await ready();
    await b.start();
    let fail!: (e: unknown) => void;
    deps.endLive.mockImplementationOnce(() => new Promise((_, rej) => (fail = rej)) as never);
    await b.end();
    // Settled with the request still pending.
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('broadcaster');
    expect(deps.endLive).toHaveBeenCalledTimes(1);
    // A transport failure is no answer: it waits for the link, it does not retry on a clock.
    fail(new TypeError('offline'));
    await vi.waitFor(() => expect(reconnectListeners.size).toBe(1));
    expect(deps.endLive).toHaveBeenCalledTimes(1);
    reconnect();
    await vi.waitFor(() => expect(reconnectListeners.size).toBe(0));
    expect(deps.endLive).toHaveBeenCalledTimes(2);
    reconnect();
    expect(deps.endLive).toHaveBeenCalledTimes(2);
  });

  it('leaving while the end waits for the network ends the live once, and the wait does nothing after', async () => {
    const { b, deps, uploaders, fireTimers } = await ready();
    await b.start();
    uploaders[0].idle.mockImplementation(() => new Promise(() => {}));
    const ending = b.end();
    await vi.waitFor(() => expect(deps.sleep).toHaveBeenCalledWith(LIMITS.reconnectWindowMs));
    b.dispose();
    expect(uploaders[0].stop).toHaveBeenCalled();
    fireTimers(LIMITS.reconnectWindowMs);
    await ending;
    expect(deps.endLive).toHaveBeenCalledTimes(1);
  });

  it('nothing stored for longer than the reconnect window ends the live as a lost connection, dropping the queue', async () => {
    const { b, deps, uploaders, recorders, clock } = await ready();
    await b.start();
    const u = uploaders[0];
    u.backlog = 10;
    clock.t += LIMITS.reconnectWindowMs;
    u.options.onRetry!(0, 9, new TransportFailureError(new TypeError('x')));
    expect(b.phase).toBe('live'); // exactly the window: the server still holds the live
    clock.t += 1;
    u.options.onRetry!(0, 10, new TransportFailureError(new TypeError('x')));
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('connection-lost');
    expect(u.stop).toHaveBeenCalled();
    expect(recorders[0].stop).toHaveBeenCalled();
    expect(deps.endLive).toHaveBeenCalledWith(LIVE_ID);
  });

  it('an absence longer than the window is not silence on air: the return keeps the live, and a new silence ON AIR still ends it', async () => {
    const { b, uploaders, recorders, clock, setHidden } = await ready();
    await b.start();
    const u = uploaders[0];
    setHidden(true);
    b.appHidden();
    expect(b.phase).toBe('away');
    clock.t += LIMITS.reconnectWindowMs * 3;
    setHidden(false);
    b.appVisible();
    await vi.waitFor(() => expect(b.phase).toBe('live'));
    expect(recorders).toHaveLength(2);
    u.backlog = 1;
    u.options.onRetry!(0, 1, new TransportFailureError(new TypeError('x')));
    expect(b.phase).toBe('live');
    clock.t += LIMITS.reconnectWindowMs + 1;
    u.options.onRetry!(0, 2, new TransportFailureError(new TypeError('x')));
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('connection-lost');
  });

  it('a slow but ALIVE uplink (80 % of real time) is never called a lost connection: past the cap it ends as too slow', async () => {
    const { b, uploaders, clock } = await ready();
    await b.start();
    const cap =
      Math.ceil(LIMITS.reconnectWindowMs / LIVE_SEGMENT_MS) + LIVE_BACKLOG_MARGIN_SEGMENTS;
    const u = uploaders[0];
    // Every 2 s one segment is recorded; the server stores 4 in every 5 - the backlog grows by one
    // every 5 segments, and a segment is STORED at least every 2.5 s throughout.
    let stored = 0;
    for (let s = 1; b.phase === 'live' && s < 10_000; s++) {
      clock.t += LIVE_SEGMENT_MS;
      if (s % 5 !== 0) {
        u.options.onStored!({ index: stored, name: 'n', nextIndex: stored + 1 });
        stored++;
      }
      u.backlog = s - stored;
      u.options.onRetry!(stored, 1, new TransportFailureError(new TypeError('slow')));
    }
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('upload-too-slow');
    expect(b.backlog).toBe(cap + 1);
  });

  it("a 410 heard while the End drains labels the end as the server's, not the member's", async () => {
    const { b, uploaders } = await ready();
    await b.start();
    let drain!: () => void;
    uploaders[0].idle.mockImplementation(() => new Promise<void>((r) => (drain = r)));
    const ending = b.end();
    await vi.waitFor(() => expect(uploaders[0].idle).toHaveBeenCalled());
    uploaders[0].options.onStopped!(ended());
    drain();
    await ending;
    expect(b.phase).toBe('ended');
    expect(b.endCause).toBe('server');
  });

  it('a recorder whose fragments can never be sent (every one over the size limit) goes away with a reason, not a silent ON AIR', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { b, recorders, uploaders } = await ready();
    b.limits = { ...LIMITS, segmentMaxBytes: initSegment().length + 4 + 200 };
    await b.start();
    await chunk(recorders[0], initSegment());
    for (let i = 0; i < 5 && b.phase === 'live'; i++) {
      await chunk(recorders[0], fragment({ mediaBytes: 500 }));
    }
    await vi.waitFor(() => expect(b.phase).toBe('away'));
    expect(b.awayProblem).toBe('unsendable');
    expect(uploaders[0].sent).toEqual([]);
    await b.reacquire();
    expect(b.phase).toBe('live');
    expect(b.awayProblem).toBeNull();
  });

  it('a chunk the pipeline cannot read takes the screen off air (away, camera given back) instead of a silent ON AIR', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { b, recorders, cam } = await ready();
    await b.start();
    recorders[0].onChunk({ arrayBuffer: () => Promise.reject(new Error('NotReadable')) } as Blob);
    await vi.waitFor(() => expect(b.phase).toBe('away'));
    expect(recorders[0].stop).toHaveBeenCalled();
    expect(cam.control.opened[0].video.stop).toHaveBeenCalled();
    await b.reacquire();
    expect(b.phase).toBe('live');
    expect(recorders).toHaveLength(2);
  });

  it('iOS mutes a lens and unmutes it: nothing is re-recorded', async () => {
    const { b, recorders, cam } = await ready();
    await b.start();
    const lens = cam.control.opened[0].video;
    lens.dispatchEvent(new Event('mute'));
    lens.dispatchEvent(new Event('unmute'));
    await settle();
    expect(b.phase).toBe('live');
    expect(recorders).toHaveLength(1);
  });
});

describe('LiveBroadcast - background and return', () => {
  it('hidden: the recorder stops and the camera is given back; back: the SAME live on a new recorder, indexes continuing, media time shifted', async () => {
    const { b, deps, recorders, uploaders, cam, clock, setHidden } = await ready();
    await b.start();
    await chunk(recorders[0], join(initSegment(), fragment()));

    clock.t += 20_000;
    setHidden(true);
    b.appHidden();
    expect(b.phase).toBe('away');
    expect(recorders[0].stop).toHaveBeenCalled();
    expect(cam.control.opened[0].video.stop).toHaveBeenCalled();
    expect(deps.wakeLock.release).toHaveBeenCalled();

    setHidden(false);
    b.appVisible();
    await vi.waitFor(() => expect(b.phase).toBe('live'));
    expect(deps.fetchLive).toHaveBeenCalledWith(LIVE_ID);
    expect(deps.startLive).toHaveBeenCalledTimes(1);
    expect(recorders).toHaveLength(2);
    expect(recorders[1].stream).toBe(cam.control.opened[1].stream);

    await chunk(recorders[1], join(initSegment(), fragment({ videoTime: 0n })));
    expect(uploaders[0].sent.map((s) => s.index)).toEqual([0, 1]);
  });

  it("the return waits for the OLD recorder's last chunk, which goes out with the old init and no shift", async () => {
    const { b, recorders, uploaders, clock, setHidden } = await ready();
    await b.start();
    await chunk(recorders[0], join(initSegment(), fragment({ videoTime: 0n })));
    let stopped!: () => void;
    recorders[0].stop.mockImplementation(() => new Promise<void>((r) => (stopped = r)));
    clock.t += 20_000;
    setHidden(true);
    b.appHidden();
    setHidden(false);
    b.appVisible();
    await settle();
    await settle();
    expect(recorders).toHaveLength(1); // no new recorder while the old one hands over
    recorders[0].onChunk(new Blob([fragment({ videoTime: 180_000n }) as Uint8Array<ArrayBuffer>]));
    stopped();
    await vi.waitFor(() => expect(b.phase).toBe('live'));
    expect(recorders).toHaveLength(2);
    const second = uploaders[0].sent[1].sealed.slice(4 + initSegment().length);
    expect(readTimes(second).video).toBe(180_000n);
  });

  it('a return after the server ended it (410 on the read) is the end screen, and no camera is reopened', async () => {
    const { b, deps, recorders, cam, setHidden } = await ready();
    await b.start();
    setHidden(true);
    b.appHidden();
    deps.fetchLive.mockRejectedValueOnce(ended());
    setHidden(false);
    b.appVisible();
    await vi.waitFor(() => expect(b.phase).toBe('ended'));
    expect(b.endCause).toBe('server-while-away');
    expect(cam.control.opened).toHaveLength(1);
    expect(recorders).toHaveLength(1);
  });

  it("a return with no answer from the server re-acquires anyway: the uploader's verdict decides", async () => {
    const { b, deps, recorders, setHidden } = await ready();
    await b.start();
    setHidden(true);
    b.appHidden();
    deps.fetchLive.mockRejectedValueOnce(new TransportFailureError(new TypeError('x')));
    setHidden(false);
    b.appVisible();
    await vi.waitFor(() => expect(b.phase).toBe('live'));
    expect(recorders).toHaveLength(2);
  });

  it('hidden again while the return is re-acquiring: the stale re-acquisition records nothing', async () => {
    const { b, recorders, setHidden } = await ready();
    await b.start();
    setHidden(true);
    b.appHidden();
    setHidden(false);
    b.appVisible();
    setHidden(true);
    b.appHidden();
    await settle();
    await settle();
    expect(b.phase).toBe('away');
    expect(recorders).toHaveLength(1);
  });

  it('a lens taken while visible: away with a Retry, which re-acquires on the same live', async () => {
    const { b, recorders, cam } = await ready();
    await b.start();
    cam.control.opened[0].video.end();
    expect(b.phase).toBe('away');
    expect(recorders[0].stop).toHaveBeenCalled();
    await b.reacquire();
    expect(b.phase).toBe('live');
    expect(recorders).toHaveLength(2);
  });

  it('a refused camera on return stays away, with the live kept for a Retry', async () => {
    const { b, cam, recorders, setHidden } = await ready();
    await b.start();
    setHidden(true);
    b.appHidden();
    const { CameraAccessError } = await import('$lib/reels/cameraAccess');
    cam.control.nextFailure = new CameraAccessError('busy', 'busy');
    setHidden(false);
    b.appVisible();
    await vi.waitFor(() => expect(cam.session.phase).toBe('error'));
    expect(b.phase).toBe('away');
    expect(recorders).toHaveLength(1);
  });

  it('a recorder that fails on air goes away rather than ending the live', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { b, recorders } = await ready();
    await b.start();
    recorders[0].onError(new Event('error'));
    expect(b.phase).toBe('away');
  });
});

describe('LiveBroadcast - leaving the screen', () => {
  it('dispose on air stops everything and ends the live best-effort', async () => {
    const { b, deps, uploaders, cam } = await ready();
    await b.start();
    b.dispose();
    expect(uploaders[0].stop).toHaveBeenCalled();
    expect(cam.control.opened[0].video.stop).toHaveBeenCalled();
    expect(deps.endLive).toHaveBeenCalledWith(LIVE_ID);
  });

  it('dispose while the start is in flight: the live the server opens anyway is ended', async () => {
    const { b, deps } = await ready();
    let answer!: (
      v: ReturnType<typeof deps.startLive> extends Promise<infer T> ? T : never
    ) => void;
    deps.startLive.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const started = b.start();
    await vi.waitFor(() => expect(deps.startLive).toHaveBeenCalled());
    b.dispose();
    answer(liveView());
    await started;
    expect(deps.endLive).toHaveBeenCalledWith(LIVE_ID);
    expect(deps.createUploader).not.toHaveBeenCalled();
  });

  it('dispose in the preview ends nothing on the server', async () => {
    const { b, deps } = await ready();
    b.dispose();
    expect(deps.endLive).not.toHaveBeenCalled();
  });
});

describe('LiveBroadcast - a desktop live through the scenes (owner, 2026-11-14)', () => {
  /** A preview on a desktop browser: a real studio on fakes, its microphone open, the limits read. */
  async function desktop() {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const f = fakeDeps();
    const cam = fakeCamera();
    let made: ReturnType<typeof studioOn> | null = null;
    f.deps.createStudio.mockImplementation((camera) => {
      made = studioOn(camera);
      return made.studio;
    });
    const b = new LiveBroadcast(cam.session, null, f.deps);
    const s = made!;
    await cam.session.start();
    await s.studio.open();
    await b.loadLimits();
    return { ...f, cam, b, s };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('a phone has no studio and records the camera; a desktop records the studio stream', async () => {
    const phone = await ready();
    expect(phone.b.studio).toBeNull();
    await phone.b.start();
    expect(phone.recorders[0].stream).toBe(phone.cam.session.stream);

    const { b, s, recorders } = await desktop();
    expect(b.studio).toBe(s.studio);
    await b.start();
    expect(b.phase).toBe('live');
    expect(recorders[0].stream).toBe(s.studio.stream);
  });

  it('Start waits for the microphone, not for a camera: a desktop with no webcam goes live on its screen', async () => {
    const { b, s, cam } = await desktop();
    cam.session.stop();
    expect(b.canStart).toBe(true);
    s.studio.release();
    const other = await desktop();
    other.s.control.micFailure = new CameraAccessError('denied', 'no');
    await other.s.studio.reopenMicrophone();
    expect(other.b.canStart).toBe(false);
  });

  it('switching scenes ON AIR never touches the recorder', async () => {
    const { b, s, recorders, deps } = await desktop();
    await b.start();
    await s.studio.selectScene('screen');
    await s.studio.selectScene('screen-camera');
    await s.studio.selectScene('pause');
    b.toggleMic();
    b.toggleCamera();
    expect(recorders).toHaveLength(1);
    expect(recorders[0].stop).not.toHaveBeenCalled();
    expect(b.phase).toBe('live');
    expect(b.micMuted).toBe(true);
    expect(b.cameraOff).toBe(true);
    expect(deps.endLive).not.toHaveBeenCalled();
  });

  it('a share stopped from the browser while on air turns to PAUSE and the live goes on', async () => {
    const { b, s, deps, recorders } = await desktop();
    await s.studio.selectScene('screen');
    await b.start();
    s.screens[0].video.end();
    expect(s.studio.scene).toBe('pause');
    expect(b.phase).toBe('live');
    expect(recorders).toHaveLength(1);
    expect(deps.endLive).not.toHaveBeenCalled();
  });

  it('a hidden page pauses nothing: the desktop live goes on, its sources kept', async () => {
    const { b, s, setHidden, cam } = await desktop();
    await s.studio.selectScene('screen');
    await b.start();
    setHidden(true);
    b.appHidden();
    expect(b.phase).toBe('live');
    expect(cam.session.phase).toBe('live');
    expect(s.studio.screen).not.toBeNull();
    b.appVisible();
    expect(b.phase).toBe('live');
  });

  it("wakes the sound SYNCHRONOUSLY in the Start click, and a sound still not running is away, not a silent 'on air'", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { b, s, recorders } = await desktop();
    s.mixer.state = 'suspended';
    s.mixer.wakeTo = 'suspended';
    const starting = b.start();
    expect(s.mixer.wake).toHaveBeenCalled();
    await starting;
    expect(b.phase).toBe('away');
    expect(b.awayProblem).toBe('audio');
    expect(recorders).toHaveLength(0);
    // The Retry is a click: it wakes the sound, and the live goes on air on the SAME live.
    s.mixer.wakeTo = 'running';
    await b.reacquire();
    expect(b.phase).toBe('live');
    expect(recorders).toHaveLength(1);
    expect(recorders[0].stream).toBe(s.studio.stream);
  });

  it('a broken recorder output is away WITHOUT giving back the sources (the screen needs a click)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { b, s, recorders, cam } = await desktop();
    await s.studio.selectScene('screen');
    await b.start();
    recorders[0].onError(new Event('error'));
    expect(b.phase).toBe('away');
    expect(cam.session.phase).toBe('live');
    expect(s.studio.screen).not.toBeNull();
    await b.reacquire();
    expect(b.phase).toBe('live');
    expect(recorders).toHaveLength(2);
  });

  it('End gives back the studio with the camera', async () => {
    const { b, s } = await desktop();
    await s.studio.selectScene('screen');
    await b.start();
    await b.end();
    expect(b.phase).toBe('ended');
    expect(s.compositor.stop).toHaveBeenCalled();
    expect(s.mixer.close).toHaveBeenCalled();
    expect(s.screens[0].video.stop).toHaveBeenCalled();
  });

  it('a sound that STOPS on air pauses the recorder (away, not a silent on air) and the live comes back by itself when it runs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { b, s, recorders, deps } = await desktop();
    await b.start();
    expect(b.phase).toBe('live');
    s.mixer.becomes('suspended');
    expect(b.phase).toBe('away');
    expect(b.awayProblem).toBe('audio');
    expect(recorders[0].stop).toHaveBeenCalled();
    // The state is the trigger: no Retry is awaited, the engine's own `running` brings it back.
    s.mixer.becomes('running');
    await vi.waitFor(() => expect(b.phase).toBe('live'));
    expect(recorders).toHaveLength(2);
    expect(recorders[1].stream).toBe(s.studio.stream);
    expect(deps.startLive).toHaveBeenCalledTimes(1);
    expect(deps.endLive).not.toHaveBeenCalled();
  });

  it('a sound running again while away for ANOTHER reason does not put the live back on air', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { b, s, recorders } = await desktop();
    await b.start();
    recorders[0].onError(new Event('error'));
    s.mixer.becomes('suspended');
    s.mixer.becomes('running');
    await Promise.resolve();
    expect(b.phase).toBe('away');
    expect(recorders).toHaveLength(1);
  });

  it('a desktop flips its lens on air without a new recorder', async () => {
    const { b, recorders } = await desktop();
    await b.start();
    await b.switchLens();
    expect(recorders).toHaveLength(1);
    expect(b.phase).toBe('live');
  });
});

describe('LiveBroadcast - a phone switches its microphone, its camera and its lens on air (owner, 2026-11-14)', () => {
  it('mutes the microphone and the camera by DISABLING their tracks - nothing stopped, nothing ended', async () => {
    const { b, cam, recorders } = await ready();
    await b.start();
    const [s] = cam.control.opened;
    b.toggleMic();
    expect((s.audio as unknown as { enabled?: boolean }).enabled).toBe(false);
    expect(s.audio.stop).not.toHaveBeenCalled();
    b.toggleCamera();
    expect((s.video as unknown as { enabled?: boolean }).enabled).toBe(false);
    expect(b.micMuted).toBe(true);
    expect(b.cameraOff).toBe(true);
    expect(b.phase).toBe('live');
    expect(recorders).toHaveLength(1);
    b.toggleMic();
    expect((s.audio as unknown as { enabled?: boolean }).enabled).toBe(true);
  });

  it('flips the lens ON AIR with a new recorder on the SAME live, the switches carried over', async () => {
    const { b, cam, recorders, deps } = await ready();
    await b.start();
    b.toggleMic();
    await b.switchLens();
    expect(b.phase).toBe('live');
    expect(b.lensSwitching).toBe(false);
    expect(recorders).toHaveLength(2);
    expect(recorders[0].stop).toHaveBeenCalled();
    expect(deps.startLive).toHaveBeenCalledTimes(1);
    const flipped = cam.control.opened.at(-1)!;
    expect(recorders[1].stream).toBe(flipped.stream);
    expect((flipped.audio as unknown as { enabled?: boolean }).enabled).toBe(false);
  });

  it('a lens that does not open brings the one that was on air back, and goes on', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { b, cam, recorders } = await ready();
    await b.start();
    const before = cam.session.facing;
    cam.control.nextFailure = new CameraAccessError('unavailable', 'no other lens');
    await b.switchLens();
    expect(cam.session.facing).toBe(before);
    expect(b.phase).toBe('live');
    expect(recorders).toHaveLength(2);
  });

  it('a flip superseded by a hide lowers its flag: the away screen keeps its Retry and the next flip works', async () => {
    const { b, recorders, setHidden } = await ready();
    await b.start();
    const switching = b.switchLens();
    expect(b.lensSwitching).toBe(true);
    setHidden(true);
    b.appHidden();
    await switching;
    expect(b.lensSwitching).toBe(false);
    setHidden(false);
    b.appVisible();
    await vi.waitFor(() => expect(b.phase).toBe('live'));
    const before = recorders.length;
    await b.switchLens();
    expect(b.phase).toBe('live');
    expect(recorders).toHaveLength(before + 1);
  });

  it('is ignored while not on air, and in the preview it is the camera switch alone', async () => {
    const { b, cam, recorders } = await ready();
    await b.switchLens();
    expect(cam.control.opened).toHaveLength(2);
    expect(recorders).toHaveLength(0);
    expect(b.phase).toBe('preview');
  });
});

describe('LiveBroadcast - the title and the preview image (owner, 2026-11-07)', () => {
  it('sends the trimmed title with the start, and none when blank', async () => {
    const first = await ready();
    first.b.title = '  Soirée  ';
    await first.b.start();
    expect(first.deps.startLive).toHaveBeenCalledWith(KEY, undefined, undefined, 'Soirée', false);
    expect(first.b.title).toBe('Soirée');

    const second = await ready();
    second.b.title = '   ';
    await second.b.start();
    expect(second.deps.startLive).toHaveBeenCalledWith(KEY, undefined, undefined, null, false);
  });

  it('edits the title on air, keeps the old one on a refusal and says why', async () => {
    const { b, deps } = await ready();
    b.title = 'Avant';
    await b.start();
    await expect(b.saveTitle('Après')).resolves.toBe(true);
    expect(deps.setLiveTitle).toHaveBeenCalledWith(LIVE_ID, 'Après');
    expect(b.title).toBe('Après');

    deps.setLiveTitle.mockRejectedValueOnce(
      new LiveRefusalError(400, 'LIVE_TITLE_INVALID', '', 'refused', null, null, null)
    );
    await expect(b.saveTitle('x'.repeat(200))).resolves.toBe(false);
    expect(b.title).toBe('Après');
    expect(b.titleProblem).toBe('invalid');

    deps.setLiveTitle.mockRejectedValueOnce(new TransportFailureError(new TypeError('offline')));
    await expect(b.saveTitle('Encore')).resolves.toBe(false);
    expect(b.titleProblem).toBe('offline');
  });

  it('the Rediffusion switch is ON by default and travels with the start; once started it only goes OFF, on the server answer', async () => {
    const f = await ready();
    f.deps.startLive.mockResolvedValueOnce({ ...liveView(), keepsReplay: true });
    expect(f.b.replayChoice).toBe(true);
    f.b.replayOffered = true;
    await f.b.start();
    expect(f.deps.startLive).toHaveBeenCalledWith(KEY, undefined, undefined, null, true);
    expect(f.b.keepsReplay).toBe(true);

    // A refusal keeps the replay and says why; a transport failure is told apart.
    f.deps.switchLiveReplayOff.mockRejectedValueOnce(
      new TransportFailureError(new TypeError('offline'))
    );
    await expect(f.b.switchReplayOff()).resolves.toBe(false);
    expect(f.b.keepsReplay).toBe(true);
    expect(f.b.replayOffProblem).toBe('offline');

    await expect(f.b.switchReplayOff()).resolves.toBe(true);
    expect(f.deps.switchLiveReplayOff).toHaveBeenLastCalledWith(LIVE_ID);
    expect(f.b.keepsReplay).toBe(false);
    expect(f.b.replayVerdict).toBe(false);
    expect(f.b.replayOffProblem).toBeNull();
    // Nothing to switch off any more: no second call is made.
    await expect(f.b.switchReplayOff()).resolves.toBe(false);
    expect(f.deps.switchLiveReplayOff).toHaveBeenCalledTimes(2);
  });

  it('a start with the switch OFF carries false', async () => {
    const f = await ready();
    f.b.replayOffered = true;
    f.b.replayChoice = false;
    await f.b.start();
    expect(f.deps.startLive).toHaveBeenCalledWith(KEY, undefined, undefined, null, false);
  });

  it('a switch the organiser was never shown asks for NO replay, whatever its default', async () => {
    const f = await ready();
    expect(f.b.replayChoice).toBe(true);
    expect(f.b.replayOffered).toBe(false);
    await f.b.start();
    expect(f.deps.startLive).toHaveBeenCalledWith(KEY, undefined, undefined, null, false);
  });

  it('sends a preview on the SEGMENT cadence - index 0, then once per period - sealed under the POSTER key', async () => {
    const f = fakeDeps();
    f.deps.fetchLiveLimits.mockResolvedValue({
      ...LIMITS,
      previewPeriodMs: 10_000, // 5 segments of 2 s
      posterMaxBytes: 1_000,
    });
    const cam = fakeCamera();
    const b = new LiveBroadcast(cam.session, null, f.deps);
    await cam.session.start();
    await b.loadLimits();
    const frame = new Uint8Array([0xff, 0xd8, 1, 2]);
    b.setPosterCapture(async () => frame);
    await b.start();
    for (let i = 0; i < 6; i++) await chunk(f.recorders[0], join(initSegment(), fragment()));
    await vi.waitFor(() => expect(f.deps.putLivePoster).toHaveBeenCalledTimes(2));
    // Derived once from the live key, and the live key itself never seals a preview.
    expect(f.deps.derivePosterKey).toHaveBeenCalledTimes(1);
    expect(f.deps.derivePosterKey).toHaveBeenCalledWith(KEY, LIVE_ID);
    expect(f.deps.sealPoster).toHaveBeenCalledWith('pk'.repeat(32), LIVE_ID, frame);
    expect(f.deps.sealPoster).not.toHaveBeenCalledWith(KEY, LIVE_ID, frame);
    // The live ends: no preview after it.
    f.uploaders[0].options.onStopped!(ended());
    expect(b.phase).toBe('ended');
    expect(f.deps.putLivePoster).toHaveBeenCalledTimes(2);
  });

  it('a poster key that failed to derive is derived AGAIN at the next turn, not re-thrown for the live', async () => {
    const f = fakeDeps();
    f.deps.fetchLiveLimits.mockResolvedValue({
      ...LIMITS,
      previewPeriodMs: 10_000, // 5 segments of 2 s
      posterMaxBytes: 1_000,
    });
    f.deps.derivePosterKey.mockRejectedValueOnce(new DOMException('no HKDF', 'NotSupportedError'));
    const cam = fakeCamera();
    const b = new LiveBroadcast(cam.session, null, f.deps);
    await cam.session.start();
    await b.loadLimits();
    b.setPosterCapture(async () => new Uint8Array([0xff, 0xd8]));
    await b.start();
    for (let i = 0; i < 6; i++) await chunk(f.recorders[0], join(initSegment(), fragment()));
    // Segment 0's turn met the rejection and sent nothing; segment 5's derived again and sent.
    await vi.waitFor(() => expect(f.deps.putLivePoster).toHaveBeenCalledTimes(1));
    expect(f.deps.derivePosterKey).toHaveBeenCalledTimes(2);
    expect(f.deps.sealPoster).toHaveBeenCalledTimes(1);
  });

  it('captures nothing when the server serves no poster numbers (an older server)', async () => {
    const { b, deps, recorders } = await ready();
    const capture = vi.fn(async () => new Uint8Array([1]));
    b.setPosterCapture(capture);
    await b.start();
    await chunk(recorders[0], join(initSegment(), fragment()));
    expect(capture).not.toHaveBeenCalled();
    expect(deps.putLivePoster).not.toHaveBeenCalled();
  });
});
