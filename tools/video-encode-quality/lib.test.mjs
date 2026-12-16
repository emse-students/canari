import { describe, expect, test } from "bun:test";
import { keyFrameStats, percentile, scoreAtBytes, vmafSummary } from "./lib.mjs";

describe("percentile", () => {
  test("interpolates between ranks", () => {
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
    expect(percentile([0, 10], 5)).toBeCloseTo(0.5);
    expect(percentile([7], 5)).toBe(7);
  });
});

describe("vmafSummary", () => {
  test("mean, 5th percentile and min of the per-frame scores", () => {
    const log = { frames: [100, 90, 80, 70, 60].map((vmaf) => ({ metrics: { vmaf } })) };
    const s = vmafSummary(log);
    expect(s.mean).toBe(80);
    expect(s.min).toBe(60);
    expect(s.p5).toBeCloseTo(62);
  });
  test("refuses an empty log instead of scoring it", () => {
    expect(() => vmafSummary({ frames: [] })).toThrow();
  });
});

describe("scoreAtBytes", () => {
  const points = [
    { bytes: 100, score: 60 },
    { bytes: 400, score: 80 },
  ];
  test("interpolates on the log of the size", () => {
    expect(scoreAtBytes(points, 200)).toBeCloseTo(70);
  });
  test("does not extrapolate", () => {
    expect(scoreAtBytes(points, 50)).toBeNull();
    expect(scoreAtBytes(points, 500)).toBeNull();
  });
});

describe("keyFrameStats", () => {
  test("counts key packets and the longest gap", () => {
    const packets = [0, 1, 2, 3, 4, 5, 6].map((t) => ({
      pts_time: String(t),
      flags: t % 3 === 0 ? "K__" : "___",
    }));
    const s = keyFrameStats(packets);
    expect(s.count).toBe(3);
    expect(s.longestGapS).toBe(3);
  });
});
