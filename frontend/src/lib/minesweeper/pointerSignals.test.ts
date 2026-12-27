import { describe, expect, it } from 'vitest';
import {
  createPointerRecorder,
  median,
  notePointer,
  pointerSignals,
  type PointerRecorder,
  type PointerSample,
} from './pointerSignals';

const base = { pointerType: 'mouse', pressure: 0, coalescedT: [] as number[], unscaled: true };

function move(rec: PointerRecorder, t: number, x: number, y: number, coalescedT: number[] = []) {
  const s: PointerSample = { ...base, type: 'pointermove', t, x, y, coalescedT };
  notePointer(rec, s);
}
function press(rec: PointerRecorder, t: number, pressure: number, holdMs: number) {
  notePointer(rec, { ...base, type: 'pointerdown', t, x: 0, y: 0, pressure });
  notePointer(rec, { ...base, type: 'pointerup', t: t + holdMs, x: 0, y: 0 });
}

/** A ruler: constant speed, one sample per event, whole coordinates, an instant click without pressure. */
function scriptGame() {
  const rec = createPointerRecorder();
  for (let k = 0; k < 20; k++) {
    for (let i = 0; i <= 25; i++) move(rec, 1000 * k + i * 16, 10 + i * 8, 10 + i * 8);
    press(rec, 1000 * k + 500, 0, 0);
  }
  return rec;
}

/** A hand: a curve, a bell-shaped speed, several samples per event, a held press of pressure 0.5. */
function handGame() {
  const rec = createPointerRecorder();
  for (let k = 0; k < 20; k++) {
    const n = 30;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const p = 10 * u ** 3 - 15 * u ** 4 + 6 * u ** 5; // minimum jerk
      const t = 1000 * k + i * 16;
      const x = 10 + p * 300;
      const y = 10 + p * 200 + Math.sin(u * Math.PI) * 40;
      move(rec, t, x + 0.4, y + 0.3, [t - 12, t - 8, t - 4, t]);
    }
    press(rec, 1000 * k + 700, 0.5, 80);
  }
  return rec;
}

describe('pointerSignals', () => {
  it('is null when no mouse press was read', () => {
    const rec = createPointerRecorder();
    notePointer(rec, { ...base, pointerType: 'touch', type: 'pointerdown', t: 1, x: 0, y: 0 });
    expect(pointerSignals(rec)).toBeNull();
  });

  it('reads a ruler and an instant, pressureless click as a script would leave them', () => {
    const s = pointerSignals(scriptGame())!;
    expect(s.presses).toBe(20);
    expect(s.instantHolds).toBe(20);
    expect(s.pressureHalf).toBe(0);
    expect(s.straightMedian100).toBe(100);
    expect(s.maxAvgMedian10).toBeLessThanOrEqual(11);
    expect(s.samplesPerEvent100).toBe(100);
  });

  it('reads a hand: curved path, sharp speed peak, merged samples, held press at 0.5', () => {
    const s = pointerSignals(handGame())!;
    expect(s.holdMedianMs).toBe(80);
    expect(s.instantHolds).toBe(0);
    expect(s.pressureHalf).toBe(20);
    expect(s.straightMedian100).toBeLessThan(98);
    expect(s.maxAvgMedian10).toBeGreaterThan(15);
    expect(s.samplesPerEvent100).toBe(400);
    expect(s.mouseHz).toBe(250);
    expect(s.eventHz).toBe(63);
  });

  it('keeps every field a bounded integer', () => {
    const s = pointerSignals(handGame())!;
    for (const v of Object.values(s)) expect(Number.isInteger(v)).toBe(true);
  });

  it('reports no fraction share on a scaled page', () => {
    const rec = createPointerRecorder();
    notePointer(rec, { ...base, type: 'pointermove', t: 1, x: 1.5, y: 2, unscaled: false });
    notePointer(rec, { ...base, type: 'pointerdown', t: 2, x: 0, y: 0, pressure: 0.5 });
    expect(pointerSignals(rec)!.fractionalPct).toBe(-1);
  });

  it('median of nothing is 0', () => {
    expect(median([])).toBe(0);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });
});
