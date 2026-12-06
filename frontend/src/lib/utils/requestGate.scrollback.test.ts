/**
 * THE MEASURED BEFORE AND AFTER of scrolling back up a conversation (owner, 2026-12-06), on a
 * SYNTHETIC link: virtual time, no clock, the same on every run.
 *
 * The model: a 4 MB/s link shared equally by every body in transfer, a 50 ms response head, the
 * rows of one scroll-back in the order the reader reaches them (newest, at the bottom, first). The
 * first six rows are on screen. "Before" is the old gate (three slots, FIFO, released at the head,
 * so every body then streams at once); "after" is the scheduler (visible first, small before large,
 * one large lane, slot held to the last byte). The numbers are printed, and the test pins only the
 * direction and the bound: the model is a model, not a phone (the real link, the server buffering a
 * whole object before its head, and HTTP/2 are not in it).
 */
import { describe, expect, it } from 'vitest';
import { RequestGate, type LoadHint } from './requestGate';

const MB = 1024 * 1024;
const LINK = 4 * MB;
const HEAD_S = 0.05;

interface Row {
  name: string;
  bytes: number;
  large: boolean;
  /** On screen at the start. */
  visible: boolean;
  /** Distance in px from the screen when not visible. */
  far: number;
}

/** One scroll-back, nearest the reader first: a clip, photos, a clip, photos, a clip, photos. */
function history(): Row[] {
  const rows: Row[] = [];
  const add = (name: string, mb: number, large: boolean, i: number) =>
    rows.push({ name, bytes: mb * MB, large, visible: i < 6, far: Math.max(0, i - 5) * 400 });
  let i = 0;
  add('clip1', 30, true, i++);
  for (let k = 0; k < 5; k++) add(`photo${i}`, 0.4, false, i++);
  add('clip2', 20, true, i++);
  for (let k = 0; k < 5; k++) add(`photo${i}`, 0.4, false, i++);
  add('clip3', 12, true, i++);
  for (let k = 0; k < 4; k++) add(`photo${i}`, 0.4, false, i++);
  return rows;
}

/** Virtual time: bodies share the link, heads are fixed delays. Drives the gate to completion. */
async function simulate(
  rows: Row[],
  gate: RequestGate,
  opts: { hints: boolean; bodyInSlot: boolean; skip?: (r: Row) => boolean },
  peaks = { total: 0, large: 0 }
): Promise<Map<string, number>> {
  let now = 0;
  const done = new Map<string, number>();
  const timers: { at: number; fn: () => void }[] = [];
  const bodies: { left: number; fn: () => void }[] = [];
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  const body = (r: Row) =>
    new Promise<void>((resolve) => bodies.push({ left: r.bytes, fn: resolve }));
  const head = () => new Promise<void>((resolve) => timers.push({ at: now + HEAD_S, fn: resolve }));
  const jobs: Promise<void>[] = [];
  for (const r of rows) {
    if (opts.skip?.(r)) continue;
    const hint: LoadHint | undefined = opts.hints
      ? { large: r.large, bytes: r.bytes, distance: () => (r.visible ? 0 : r.far) }
      : undefined;
    jobs.push(
      gate
        .run(
          async () => {
            peaks.total = Math.max(peaks.total, gate.inFlight);
            peaks.large = Math.max(peaks.large, gate.inFlightLarge);
            await head();
            if (opts.bodyInSlot) await body(r);
            else
              void body(r).then(() => {
                done.set(r.name, now);
              });
          },
          undefined,
          'foreground',
          hint
        )
        .then(() => {
          if (opts.bodyInSlot) done.set(r.name, now);
        })
    );
  }
  for (let guard = 0; guard < 10000; guard++) {
    await settle();
    if (done.size === rows.filter((r) => !opts.skip?.(r)).length) break;
    const nextHead = timers.length ? Math.min(...timers.map((t) => t.at)) : Infinity;
    const share = bodies.length ? LINK / bodies.length : 0;
    const nextBody = bodies.length
      ? now + Math.min(...bodies.map((b) => b.left)) / share
      : Infinity;
    const next = Math.min(nextHead, nextBody);
    if (next === Infinity) break;
    for (const b of bodies) b.left -= (next - now) * share;
    now = next;
    for (const t of timers.filter((x) => x.at <= now)) {
      timers.splice(timers.indexOf(t), 1);
      t.fn();
    }
    for (const b of bodies.filter((x) => x.left <= 1e-6)) {
      bodies.splice(bodies.indexOf(b), 1);
      b.fn();
    }
  }
  await Promise.all(jobs);
  return done;
}

const photosOnScreen = (rows: Row[]) =>
  rows.filter((r) => r.visible && !r.large).map((r) => r.name);
const lastOf = (done: Map<string, number>, names: string[]) =>
  Math.max(...names.map((n) => done.get(n)!));

describe('scrolling back through a history with three clips', () => {
  it('shows the photos on screen sooner than the old gate, and never exceeds its bounds', async () => {
    const rows = history();
    const visible = photosOnScreen(rows);

    const before = await simulate(rows, new RequestGate(3), { hints: false, bodyInSlot: false });
    const gate = new RequestGate(4, 1);
    const peaks = { total: 0, large: 0 };
    const after = await simulate(rows, gate, { hints: true, bodyInSlot: true }, peaks);
    const afterTap = await simulate(rows, new RequestGate(4, 1), {
      hints: true,
      bodyInSlot: true,
      skip: (r) => r.large && r.bytes > 6 * MB,
    });

    const row = (label: string, d: Map<string, number>) =>
      `${label.padEnd(34)} photos on screen: ${lastOf(d, visible).toFixed(2)} s   all media: ${Math.max(...d.values()).toFixed(2)} s`;
    // stderr, not a console method: the suite's console guard would fail a test that logs.
    process.stderr.write(
      [
        '[scrollback] synthetic link 4 MB/s shared, 3 clips (30, 20, 12 MB) + 14 photos of 0.4 MB',
        row('before: FIFO x3, slot to the head', before),
        row('after:  scheduler, 4 slots, 1 large', after),
        row('after + big clips wait for a tap', afterTap),
      ].join('\n') + '\n'
    );

    expect(lastOf(after, visible)).toBeLessThan(lastOf(before, visible));
    expect(lastOf(afterTap, visible)).toBeLessThanOrEqual(lastOf(after, visible));
    expect(peaks.large).toBeLessThanOrEqual(1);
    expect(peaks.total).toBeLessThanOrEqual(4);
    // Nothing is lost: every row is delivered either way.
    expect(after.size).toBe(rows.length);
  });
});
