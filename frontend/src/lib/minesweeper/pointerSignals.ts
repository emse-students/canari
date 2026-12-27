/**
 * HOW A POINTER MOVED, MEASURED ON THE CLIENT AND JUDGED ON THE SERVER (owner, 2026-12-27, after
 * sylvestre.dev/blog/human-mouse-movement). The move log says WHERE and WHEN a cell was touched; a script driving a
 * browser can fake those, but rarely the hand behind them: a hand curves, speeds up and brakes, holds a button for
 * tens of milliseconds, presses with a pressure of 0.5 and reaches the page through coalesced samples.
 *
 * This file only MEASURES, from trusted mouse events, into a small summary of integers sent with a ranked win. The
 * judgement is the server's (`apps/social-service/src/minesweeper/pointer-signals.ts`) and is OBSERVE-ONLY: like
 * `playContext.ts` it is evidence for a moderator's log, never a reason to refuse a win, until its thresholds have
 * been measured against the population. Touch and pen are never measured: a finger has no hover, no path to read.
 * docs/wiki/frontend/modules/minesweeper.md, "How the pointer moved".
 */

/** A segment (the moves between two presses) is read only when it travelled at least this far (px) in a straight line. */
export const SEGMENT_MIN_CHORD_PX = 80;
/** ... and was sampled at least this many times: fewer points say nothing of a speed profile. */
export const SEGMENT_MIN_POINTS = 8;
/** A gap between two samples at or over this (ms) is a pause, not the mouse's rate. */
export const PAUSE_GAP_MS = 50;
/** A press shorter than this (ms) is an instant one: a hand cannot press and release in under 5 ms. */
export const INSTANT_HOLD_MS = 5;
const MAX_POINTS = 600;
const MAX_SAMPLES = 400;

/** What the server receives. Every field is a bounded integer, so the wire stays tiny and the DTO strict. */
export interface PointerSignals {
  /** Trusted mouse presses read. */
  presses: number;
  /** Trusted mouse move events read (`pointermove`). */
  moves: number;
  /** Median ms between a press and its release. */
  holdMedianMs: number;
  /** Presses released in under {@link INSTANT_HOLD_MS}. */
  instantHolds: number;
  /** Presses that reported a pressure of exactly 0.5, what a pressed mouse reports (Pointer Events). */
  pressureHalf: number;
  /** Percentage (0-100) of positions with a fractional coordinate; -1 when the page is zoomed or scaled (where fractions are normal). */
  fractionalPct: number;
  /** Mean positions per `pointermove` x 100 (the browser merges the ones of one frame; a script sends one). */
  samplesPerEvent100: number;
  /** Median mouse rate in Hz (from the coalesced samples), 0 when unknown. */
  mouseHz: number;
  /** Median rate of `pointermove` events in Hz, 0 when unknown. */
  eventHz: number;
  /** Segments read (a move of 80 px or more between two presses). */
  segments: number;
  /** Median straightness x 100 (chord over path: 100 is a ruler). */
  straightMedian100: number;
  /** Median position of the speed peak, in % of the segment's duration. */
  peakMedianPct: number;
  /** Median of the peak speed over the mean speed x 10 (10 is a constant speed). */
  maxAvgMedian10: number;
}

/** One position with its time. */
interface Point {
  t: number;
  x: number;
  y: number;
}

/** What the recorder needs of a pointer event, so the rules stay pure and a test needs no DOM. */
export interface PointerSample {
  type: string;
  pointerType: string;
  t: number;
  x: number;
  y: number;
  pressure: number;
  /** The timestamps of the positions merged into this event (`getCoalescedEvents`), the event's own last. */
  coalescedT: number[];
  /** Whether the page is at a plain 1:1 scale, so a fractional coordinate means something. */
  unscaled: boolean;
}

export interface PointerRecorder {
  presses: number;
  moves: number;
  pressureHalf: number;
  holds: number[];
  downAt: number | null;
  points: Point[];
  positions: number;
  fractional: number;
  unscaledPositions: number;
  coalescedTotal: number;
  sampleGaps: number[];
  eventGaps: number[];
  lastEventT: number | null;
  lastSampleT: number | null;
  straight: number[];
  peaks: number[];
  maxAvg: number[];
}

export function createPointerRecorder(): PointerRecorder {
  return {
    presses: 0,
    moves: 0,
    pressureHalf: 0,
    holds: [],
    downAt: null,
    points: [],
    positions: 0,
    fractional: 0,
    unscaledPositions: 0,
    coalescedTotal: 0,
    sampleGaps: [],
    eventGaps: [],
    lastEventT: null,
    lastSampleT: null,
    straight: [],
    peaks: [],
    maxAvg: [],
  };
}

/** The median of a list, 0 for none. */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Reads one finished segment: how straight it was, where its speed peaked and how much faster the peak was than the
 * average. A segment too short or too thinly sampled to mean anything is dropped.
 */
export function readSegment(rec: PointerRecorder, pts: readonly Point[]): void {
  if (pts.length < SEGMENT_MIN_POINTS) return;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const chord = Math.hypot(last.x - first.x, last.y - first.y);
  if (chord < SEGMENT_MIN_CHORD_PX) return;
  let path = 0;
  const speeds: Array<{ at: number; v: number }> = [];
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    const dt = pts[i].t - pts[i - 1].t;
    path += d;
    if (dt > 0 && dt < PAUSE_GAP_MS) speeds.push({ at: pts[i].t - first.t, v: d / dt });
  }
  const duration = last.t - first.t;
  if (path <= 0 || duration <= 0 || speeds.length < 3) return;
  const mean = speeds.reduce((a, s) => a + s.v, 0) / speeds.length;
  const peak = speeds.reduce((a, s) => (s.v > a.v ? s : a), speeds[0]);
  if (mean <= 0) return;
  rec.straight.push(Math.min(1, chord / path));
  rec.peaks.push(Math.min(100, (peak.at / duration) * 100));
  rec.maxAvg.push(peak.v / mean);
}

/** Feeds one TRUSTED mouse event; anything else (a script's event, a finger, a pen) is ignored by the caller. */
export function notePointer(rec: PointerRecorder, s: PointerSample): void {
  if (s.pointerType !== 'mouse') return;
  const positions = s.coalescedT.length > 0 ? s.coalescedT.length : 1;
  if (s.type === 'pointermove') {
    rec.moves++;
    rec.coalescedTotal += positions;
    if (rec.lastEventT !== null) {
      const g = s.t - rec.lastEventT;
      if (g > 0 && g < PAUSE_GAP_MS && rec.eventGaps.length < MAX_SAMPLES) rec.eventGaps.push(g);
    }
    rec.lastEventT = s.t;
    const stamps = s.coalescedT.length > 0 ? s.coalescedT : [s.t];
    for (const ts of stamps) {
      if (rec.lastSampleT !== null) {
        const g = ts - rec.lastSampleT;
        if (g > 0 && g < PAUSE_GAP_MS && rec.sampleGaps.length < MAX_SAMPLES)
          rec.sampleGaps.push(g);
      }
      rec.lastSampleT = ts;
    }
    rec.positions++;
    if (s.unscaled) {
      rec.unscaledPositions++;
      if (!Number.isInteger(s.x) || !Number.isInteger(s.y)) rec.fractional++;
    }
    if (rec.points.length < MAX_POINTS) rec.points.push({ t: s.t, x: s.x, y: s.y });
  } else if (s.type === 'pointerdown') {
    rec.presses++;
    if (s.pressure === 0.5) rec.pressureHalf++;
    rec.downAt = s.t;
    readSegment(rec, rec.points);
    rec.points = [];
    rec.lastEventT = null;
    rec.lastSampleT = null;
  } else if (s.type === 'pointerup' && rec.downAt !== null) {
    if (rec.holds.length < MAX_SAMPLES) rec.holds.push(Math.max(0, s.t - rec.downAt));
    rec.downAt = null;
  }
}

const clampInt = (n: number, max: number) => Math.max(0, Math.min(max, Math.round(n)));

/** The summary sent with a win, or null when no mouse press was read (a phone, a keyboard, a build that did not watch). */
export function pointerSignals(rec: PointerRecorder): PointerSignals | null {
  if (rec.presses === 0) return null;
  const hz = (gaps: number[]) => {
    const m = median(gaps);
    return m > 0 ? clampInt(1000 / m, 20000) : 0;
  };
  return {
    presses: clampInt(rec.presses, 100000),
    moves: clampInt(rec.moves, 1000000),
    holdMedianMs: clampInt(median(rec.holds), 60000),
    instantHolds: clampInt(rec.holds.filter((h) => h < INSTANT_HOLD_MS).length, 100000),
    pressureHalf: clampInt(rec.pressureHalf, 100000),
    fractionalPct:
      rec.unscaledPositions === 0 || rec.unscaledPositions < rec.positions
        ? -1
        : clampInt((rec.fractional / rec.unscaledPositions) * 100, 100),
    samplesPerEvent100:
      rec.moves === 0 ? 0 : clampInt((rec.coalescedTotal / rec.moves) * 100, 100000),
    mouseHz: hz(rec.sampleGaps),
    eventHz: hz(rec.eventGaps),
    segments: clampInt(rec.straight.length, 100000),
    straightMedian100: clampInt(median(rec.straight) * 100, 100),
    peakMedianPct: clampInt(median(rec.peaks), 100),
    maxAvgMedian10: clampInt(median(rec.maxAvg) * 10, 1000),
  };
}

/** Presses (or positions) needed before an incoherent pointer springs the trap: a lone press says nothing. */
export const INCOHERENT_MIN_PRESSES = 8;
export const INCOHERENT_MIN_POSITIONS = 50;
/** The share of a game's presses (or positions) that must be impossible for a hand. */
const INCOHERENT_SHARE = 0.9;

/**
 * WHEN THE POINTER CONTRADICTS ITSELF, THE GAME IS A SCRIPT'S (owner, 2026-12-27). Unlike the server's tells, which
 * only count, these three are things a mouse cannot do, and they spring the trap (`trap.ts`) like a pace does:
 * - `pressure`: a pressed mouse reports a pressure of 0.5 (Pointer Events); a driver that says 0 is not a mouse.
 * - `instant_hold`: a button pressed and released in under {@link INSTANT_HOLD_MS}, press after press.
 * - `fractions`: a whole-pixel mouse reporting fractional coordinates, on a page that is not zoomed or scaled.
 * A cheater who patches the client passes; the server logs the same evidence (`pointer-signals.ts`). Returns the name
 * of the contradiction, or null.
 */
export function incoherentPointer(
  rec: PointerRecorder
): 'pressure' | 'instant_hold' | 'fractions' | null {
  if (rec.presses >= INCOHERENT_MIN_PRESSES) {
    if (rec.presses - rec.pressureHalf >= INCOHERENT_SHARE * rec.presses) return 'pressure';
    if (
      rec.holds.length >= INCOHERENT_MIN_PRESSES &&
      rec.holds.filter((h) => h < INSTANT_HOLD_MS).length >= INCOHERENT_SHARE * rec.holds.length
    )
      return 'instant_hold';
  }
  if (
    rec.unscaledPositions >= INCOHERENT_MIN_POSITIONS &&
    rec.unscaledPositions === rec.positions &&
    rec.fractional >= INCOHERENT_SHARE * rec.unscaledPositions
  )
    return 'fractions';
  return null;
}

/** The shape of a trusted pointer event as the recorder reads it, or null for any other event. */
export function pointerSampleOf(e: Event): PointerSample | null {
  if (e.type !== 'pointermove' && e.type !== 'pointerdown' && e.type !== 'pointerup') return null;
  const p = e as PointerEvent;
  const coalesced =
    e.type === 'pointermove' && typeof p.getCoalescedEvents === 'function'
      ? p.getCoalescedEvents().map((c) => c.timeStamp)
      : [];
  const unscaled = typeof window !== 'undefined' && window.devicePixelRatio === 1;
  return {
    type: e.type,
    pointerType: p.pointerType,
    t: e.timeStamp,
    x: p.clientX,
    y: p.clientY,
    pressure: p.pressure,
    coalescedT: coalesced,
    unscaled,
  };
}
