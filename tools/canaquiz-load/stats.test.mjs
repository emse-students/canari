import { describe, expect, it } from 'bun:test';
import { failedCall, firstLimit, limitsHit, percentile, summarize } from './stats.mjs';

const held = (players) => ({
  players,
  joined: players,
  joinFailures: [],
  answers: { n: players, p50: 40, p95: 120, max: 300 },
  answerFailures: 0,
  fanout: { n: players, p50: 30, p95: 90, max: 200 },
  sockets: players,
});

describe('percentile', () => {
  it('uses the nearest rank and is null on nothing', () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([7], 1)).toBe(7);
  });

  it('summarizes n, p50, p95 and max', () => {
    expect(summarize([10, 20, 30, 40])).toEqual({ n: 4, p50: 20, p95: 40, max: 40 });
    expect(summarize([])).toEqual({ n: 0, p50: null, p95: null, max: null });
  });
});

describe('the verdict of a step', () => {
  it('holds when everyone joined, answered fast and heard the frame', () => {
    expect(limitsHit(held(100))).toEqual([]);
  });

  it('names a bound that refused joins', () => {
    const step = {
      ...held(500),
      joined: 300,
      joinFailures: ['CANAQUIZ_GUEST_JOIN_LIMITED'],
      sockets: 300,
    };
    expect(limitsHit(step)[0]).toContain('only 300 of 500 joined (CANAQUIZ_GUEST_JOIN_LIMITED)');
  });

  it('names a slow tail, failing answers and guests that heard nothing', () => {
    const step = {
      ...held(100),
      answers: { n: 90, p50: 400, p95: 3500, max: 5000 },
      answerFailures: 10,
      sockets: 80,
      fanout: { n: 80, p50: 100, p95: 2600, max: 4000 },
    };
    expect(limitsHit(step).join('|')).toMatch(
      /10 of 100 answers failed.*answer p95 3500.*20 of 100 guests heard no frame.*fan-out p95 2600/
    );
  });

  it('tells a socket that never opened from one that closed early and one that stayed silent', () => {
    const step = { ...held(100), sockets: 90, socketsOpened: 97, socketsLive: 95 };
    expect(limitsHit(step)).toEqual([
      '3 of 100 guest sockets never opened',
      "2 guest sockets closed before the host's next",
      '5 open guest sockets heard no frame',
    ]);
  });

  it('reports the FIRST step that hit a limit', () => {
    const steps = [held(50), held(100), { ...held(250), joined: 200, sockets: 200 }, held(500)];
    expect(firstLimit(steps)?.players).toBe(250);
    expect(firstLimit([held(50)])).toBeNull();
  });
});

describe('failedCall', () => {
  it('is a status-0 failure that carries a typed code, so a dropped request is counted, not thrown', () => {
    const r = failedCall(12);
    expect(r.ok).toBe(false);
    expect(r.status).toBe(0);
    expect(r.body.code).toBe('TRANSPORT_FAILURE');
  });
});

describe('the state read every screen makes on a frame', () => {
  it('is a limit when it is slow or fails, and absent from an older step', () => {
    const step = {
      ...held(100),
      state: { n: 98, p50: 900, p95: 3400, max: 4000 },
      stateFailures: 2,
    };
    expect(limitsHit(step)).toEqual(['2 state reads failed', 'state p95 3400 ms over 2000 ms']);
    expect(limitsHit(held(100))).toEqual([]);
  });
});
