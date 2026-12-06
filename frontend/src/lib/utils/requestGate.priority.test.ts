import { describe, expect, it, vi } from 'vitest';
import { compareWaiters, mediaRequestGate, RequestGate, type LoadHint } from './requestGate';

/**
 * THE ORDER IN WHICH A FREE SLOT IS HANDED ON (owner, 2026-12-06: scrolling back up a conversation,
 * "the media load one after the other, videos slow it all down").
 *
 * Everything here is driven by hand-resolved promises: there is no clock, so the order is the only
 * thing under test and the same on every run.
 */
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

/** Lets queued microtasks (a handed-over slot resuming its waiter) run. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** Starts a task that records when it starts and ends only when `done` resolves. */
function job(
  gate: RequestGate,
  name: string,
  started: string[],
  hint?: LoadHint,
  signal?: AbortSignal
) {
  const done = deferred();
  const run = gate
    .run(
      async () => {
        started.push(name);
        await done.promise;
      },
      signal,
      'foreground',
      hint
    )
    .catch(() => {});
  return { done, run };
}

describe('compareWaiters', () => {
  const at = (d: number, extra: LoadHint = {}): { hint: LoadHint; seq: number } => ({
    hint: { distance: () => d, ...extra },
    seq: 0,
  });

  it('serves a visible row before a near one, whatever their size', () => {
    expect(compareWaiters(at(0, { large: true, bytes: 9e9 }), at(1, { bytes: 1 }))).toBeLessThan(0);
  });

  it('serves a small body before a large one at the same visibility', () => {
    expect(compareWaiters(at(0, { bytes: 10 }), at(0, { large: true, bytes: 1 }))).toBeLessThan(0);
    expect(compareWaiters(at(500, { bytes: 10 }), at(100, { large: true, bytes: 1 }))).toBeLessThan(
      0
    );
  });

  it('serves the nearest of two near rows first, then the smallest, then the first asked', () => {
    expect(compareWaiters(at(100), at(900))).toBeLessThan(0);
    expect(compareWaiters(at(100, { bytes: 5 }), at(100, { bytes: 50 }))).toBeLessThan(0);
    expect(compareWaiters({ seq: 1 }, { seq: 2 })).toBeLessThan(0);
  });

  it('reads a row that cannot say where it is as far away, and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = {
      hint: {
        distance: () => {
          throw new Error('detached');
        },
      },
      seq: 0,
    };
    expect(compareWaiters(at(5000), broken)).toBeLessThan(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('RequestGate order', () => {
  it('a visible image is not blocked behind an off-screen video, whichever asked first', async () => {
    const gate = new RequestGate(2, 1);
    const started: string[] = [];
    // A clip is on the wire: the large class is full, one small slot is free.
    const playing = job(gate, 'clip-on-the-wire', started, { large: true });
    await settle();
    // Another clip asks FIRST and cannot start; the visible image asks after it.
    const video = job(gate, 'video-offscreen', started, { large: true, distance: () => 900 });
    const image = job(gate, 'image-visible', started, { distance: () => 0 });
    await settle();
    expect(started).toEqual(['clip-on-the-wire', 'image-visible']);

    playing.done.resolve();
    await settle();
    expect(started).toContain('video-offscreen');
    video.done.resolve();
    image.done.resolve();
  });

  it('serves a visible image before a near video when the one slot frees', async () => {
    const gate = new RequestGate(1);
    const started: string[] = [];
    const first = job(gate, 'first', started);
    await settle();
    const video = job(gate, 'video-near', started, { large: true, distance: () => 300 });
    const image = job(gate, 'image-visible', started, { distance: () => 0 });
    first.done.resolve();
    await settle();
    expect(started).toEqual(['first', 'image-visible']);
    image.done.resolve();
    video.done.resolve();
  });

  it('keeps the large class within its bound and the total within the limit', async () => {
    const gate = new RequestGate(4, 1);
    const started: string[] = [];
    let peak = 0;
    let peakLarge = 0;
    const jobs = Array.from({ length: 14 }, (_, i) => {
      const large = i % 3 === 0;
      const done = deferred();
      const run = gate.run(
        async () => {
          started.push(`${large ? 'L' : 's'}${i}`);
          peak = Math.max(peak, gate.inFlight);
          peakLarge = Math.max(peakLarge, gate.inFlightLarge);
          await done.promise;
        },
        undefined,
        'foreground',
        { large }
      );
      return { done, run };
    });
    // Finish them one at a time so that every handover is observed.
    for (let guard = 0; guard < 50 && started.length < jobs.length; guard++) {
      await settle();
      expect(gate.inFlight).toBeLessThanOrEqual(4);
      expect(gate.inFlightLarge).toBeLessThanOrEqual(1);
      jobs[started.length - 1].done.resolve();
    }
    jobs.forEach((j) => j.done.resolve());
    await Promise.all(jobs.map((j) => j.run));
    expect(started).toHaveLength(14);
    expect(peak).toBeLessThanOrEqual(4);
    expect(peakLarge).toBe(1);
    expect(gate.inFlight).toBe(0);
    expect(gate.inFlightLarge).toBe(0);
  });

  it('small bodies never starve a large one: the classes do not share slots', async () => {
    const gate = new RequestGate(4, 1);
    const started: string[] = [];
    // Three smalls fill the small class; a large asks and a fourth small queues behind them.
    for (let i = 0; i < 3; i++) job(gate, `s${i}`, started);
    const large = job(gate, 'large', started, { large: true });
    await settle();
    expect(started).toContain('large');
    large.done.resolve();
  });

  it('reads the distance when a slot frees, so a row scrolled to jumps the queue', async () => {
    const gate = new RequestGate(1);
    const started: string[] = [];
    const first = job(gate, 'first', started);
    await settle();
    const dist = { a: 0, b: 800 };
    // `a` is visible when queued and `b` far; the reader then scrolls so that `b` is the visible one.
    const a = job(gate, 'a', started, { distance: () => dist.a });
    const b = job(gate, 'b', started, { distance: () => dist.b });
    dist.a = 3000;
    dist.b = 0;
    first.done.resolve();
    await settle();
    expect(started).toEqual(['first', 'b']);
    b.done.resolve();
    a.done.resolve();
    await settle();
    expect(started).toEqual(['first', 'b', 'a']);
  });

  it('an item scrolled away while still queued is dropped and never starts', async () => {
    const gate = new RequestGate(1);
    const started: string[] = [];
    const first = job(gate, 'first', started);
    await settle();
    const gone = new AbortController();
    const away = job(gate, 'scrolled-away', started, { distance: () => 0 }, gone.signal);
    const stay = job(gate, 'stays', started, { distance: () => 100 });
    gone.abort();
    first.done.resolve();
    await settle();
    expect(started).toEqual(['first', 'stays']);
    expect(gate.queued).toBe(0);
    stay.done.resolve();
    await Promise.all([away.run, stay.run]);
  });

  it('keeps first-come order for requests that carry no hint', async () => {
    const gate = new RequestGate(1);
    const started: string[] = [];
    const first = job(gate, 'first', started);
    const rest = ['x', 'y', 'z'].map((n) => job(gate, n, started));
    await settle();
    first.done.resolve();
    for (const r of rest) {
      await settle();
      r.done.resolve();
    }
    await settle();
    expect(started).toEqual(['first', 'x', 'y', 'z']);
  });

  it('admits a LARGE task of the background lane: a class of one has no slot to leave free', async () => {
    // reelAhead prefetches in the background: a picture of 2 MiB or more is a large body.
    const gate = new RequestGate(4, 1);
    const started: string[] = [];
    const prefetch = new Promise<void>((resolve) => {
      void gate
        .run(async () => void started.push('prefetch'), undefined, 'background', { large: true })
        .then(resolve);
    });
    await settle();
    expect(started).toEqual(['prefetch']);
    await prefetch;
    expect(gate.inFlightLarge).toBe(0);
  });

  it('still leaves one slot free to the foreground in a class of several', async () => {
    const gate = new RequestGate(4, 1);
    const started: string[] = [];
    // The small class has three slots: background tasks may take two of them, never the last.
    const bg = [0, 1, 2].map((i) => {
      const done = deferred();
      void gate.run(
        async () => {
          started.push('b' + i);
          await done.promise;
        },
        undefined,
        'background'
      );
      return done;
    });
    await settle();
    expect(started).toEqual(['b0', 'b1']);
    const front = job(gate, 'foreground', started);
    await settle();
    expect(started).toEqual(['b0', 'b1', 'foreground']);
    front.done.resolve();
    bg.forEach((d) => d.resolve());
    await settle();
  });

  it('does not hold a background small task behind a foreground large waiter that waits for its class', async () => {
    const gate = new RequestGate(4, 1);
    const started: string[] = [];
    const playing = job(gate, 'large-running', started, { large: true });
    await settle();
    const waitingLarge = job(gate, 'large-waiting', started, { large: true }); // foreground, class full
    const prefetch = new Promise<void>((resolve) => {
      void gate
        .run(async () => void started.push('small-prefetch'), undefined, 'background')
        .then(resolve);
    });
    await settle();
    expect(started).toEqual(['large-running', 'small-prefetch']);
    await prefetch;
    playing.done.resolve();
    waitingLarge.done.resolve();
    await settle();
  });

  it('reads the distance of each queued row once per hand-over, not once per comparison', async () => {
    const gate = new RequestGate(1);
    const started: string[] = [];
    const first = job(gate, 'first', started);
    await settle();
    const reads = { n: 0 };
    const rows = Array.from({ length: 8 }, (_, i) =>
      job(gate, 'row' + i, started, {
        distance: () => {
          reads.n++;
          return i * 100;
        },
      })
    );
    reads.n = 0;
    first.done.resolve();
    await settle();
    // One pick over eight waiters: eight reads (the limit of one slot makes this the only pick).
    expect(reads.n).toBe(8);
    for (const r of rows) {
      r.done.resolve();
      await settle();
    }
  });

  it('the app-wide media gate has a large class of one', () => {
    // The photos around a clip must never queue behind it, so the clip gets exactly one lane.
    const probe = deferred();
    const a = mediaRequestGate.run(() => probe.promise, undefined, 'foreground', { large: true });
    const b = mediaRequestGate.run(() => probe.promise, undefined, 'foreground', { large: true });
    expect(mediaRequestGate.inFlightLarge).toBe(1);
    probe.resolve();
    return Promise.all([a, b]);
  });
});
