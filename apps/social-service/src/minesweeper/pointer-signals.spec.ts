import { pointerTells, type PointerSignals } from './pointer-signals';

/** A summary a real hand left: held buttons, pressure 0.5, merged samples, curved paths with a sharp speed peak. */
const HAND: PointerSignals = {
  presses: 200,
  moves: 3000,
  holdMedianMs: 85,
  instantHolds: 0,
  pressureHalf: 200,
  fractionalPct: 0,
  samplesPerEvent100: 386,
  mouseHz: 500,
  eventHz: 144,
  segments: 150,
  straightMedian100: 93,
  peakMedianPct: 28,
  maxAvgMedian10: 42,
};

/** What a driver that clicks at once and moves in steps of one sample leaves. */
const SCRIPT: PointerSignals = {
  presses: 200,
  moves: 3000,
  holdMedianMs: 0,
  instantHolds: 200,
  pressureHalf: 0,
  fractionalPct: 80,
  samplesPerEvent100: 100,
  mouseHz: 60,
  eventHz: 60,
  segments: 150,
  straightMedian100: 100,
  peakMedianPct: 50,
  maxAvgMedian10: 10,
};

describe('pointerTells', () => {
  it('reads a hand as silent', () => {
    expect(pointerTells(HAND)).toEqual([]);
  });

  it('names every tell of a script', () => {
    expect(pointerTells(SCRIPT).sort()).toEqual(
      [
        'flat_speed',
        'instant_press',
        'locked_rates',
        'no_pressure',
        'one_sample_per_event',
        'ruler_paths',
        'whole_screen_fractions',
      ].sort()
    );
  });

  it('says nothing without a summary (a finger, a keyboard, an older build)', () => {
    expect(pointerTells(null)).toEqual([]);
    expect(pointerTells(undefined)).toEqual([]);
  });

  it('judges nothing it has too little of to read', () => {
    expect(pointerTells({ ...SCRIPT, presses: 5, moves: 50, segments: 3 })).toEqual([]);
  });

  it('does not read fractions on a zoomed page', () => {
    expect(pointerTells({ ...HAND, fractionalPct: -1 })).toEqual([]);
  });

  it('keeps a lone quirk to a single tell', () => {
    expect(pointerTells({ ...HAND, pressureHalf: 0 })).toEqual(['no_pressure']);
    expect(pointerTells({ ...HAND, straightMedian100: 99 })).toEqual(['ruler_paths']);
  });
});
