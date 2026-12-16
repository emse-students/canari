/**
 * The arithmetic of the video encode-quality benchmark, kept apart from the browser, ffmpeg and
 * the disk so `bun test` pins it (lib.test.mjs).
 */

/** The p-th percentile (0..100) of `values`, by linear interpolation between ranks. */
export function percentile(values, p) {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

/**
 * Reads ffmpeg's libvmaf JSON log into one score per frame, then the mean and the 5th percentile:
 * the mean says how good the picture is, the 5th percentile how bad its worst moments are - a
 * smeared panning shot hides in a mean.
 *
 * @param {{ frames: Array<{ metrics: { vmaf: number } }> }} log
 */
export function vmafSummary(log) {
  const scores = log.frames.map((f) => f.metrics.vmaf);
  if (scores.length === 0) throw new Error("the VMAF log holds no frame");
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  return { frames: scores.length, mean, p5: percentile(scores, 5), min: Math.min(...scores) };
}

/**
 * The score a variant reaches at `bytes`, read off its rate-distortion points by linear
 * interpolation on the LOG of the size (quality grows with the log of the bits). This is what makes
 * two variants comparable at EQUAL size when an option changes the size it lands on. Outside the
 * measured range it returns `null` rather than extrapolating.
 *
 * @param {Array<{ bytes: number, score: number }>} points
 */
export function scoreAtBytes(points, bytes) {
  const sorted = [...points].sort((a, b) => a.bytes - b.bytes);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    if (bytes >= a.bytes && bytes <= b.bytes) {
      const t = (Math.log(bytes) - Math.log(a.bytes)) / (Math.log(b.bytes) - Math.log(a.bytes));
      return a.score + (b.score - a.score) * t;
    }
  }
  return null;
}

/**
 * Counts the key frames of an ffprobe packet listing (`flags` field, `K` marks a key packet) and
 * the longest gap between two, in seconds.
 *
 * @param {Array<{ pts_time: string, flags: string }>} packets
 */
export function keyFrameStats(packets) {
  const keys = packets.filter((p) => p.flags.includes("K")).map((p) => Number(p.pts_time));
  let longest = 0;
  for (let i = 1; i < keys.length; i++) longest = Math.max(longest, keys[i] - keys[i - 1]);
  const span = packets.length > 0 ? Number(packets[packets.length - 1].pts_time) : 0;
  return {
    count: keys.length,
    longestGapS: longest,
    meanGapS: keys.length > 1 ? span / keys.length : span,
  };
}
