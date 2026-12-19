/** Whisper reads 16 kHz mono. */
export const WHISPER_SAMPLE_RATE = 16_000;

/** Whisper's window is 30 s; a chunk is cut earlier than that so the cut can fall in a quiet spot. */
export const CHUNK_MAX_SECONDS = 28;

/** The cut is searched in the last stretch of a chunk, not anywhere: a chunk stays near its maximum. */
const CUT_SEARCH_SECONDS = 6;

/** One cut-search frame. */
const FRAME_SECONDS = 0.1;

/** One slice of the recording, as sample offsets `[start, end)`. */
export interface AudioChunk {
  start: number;
  end: number;
}

/**
 * Splits a recording into windows Whisper can read, cutting each in the QUIETEST 100 ms frame of the
 * last {@link CUT_SEARCH_SECONDS} seconds rather than mid-word.
 *
 * Decided here, not by the model's own long-form mode, for three reasons: progress is one step per
 * chunk (a long note shows how far it is), a cancel is checked between chunks, and the plan is a pure
 * function of the samples - the same note always cuts the same way. A recording that fits in one
 * window is one chunk.
 */
export function planChunks(
  samples: Float32Array,
  sampleRate: number = WHISPER_SAMPLE_RATE
): AudioChunk[] {
  const max = Math.floor(CHUNK_MAX_SECONDS * sampleRate);
  if (samples.length <= max) return samples.length > 0 ? [{ start: 0, end: samples.length }] : [];
  const frame = Math.floor(FRAME_SECONDS * sampleRate);
  const search = Math.floor(CUT_SEARCH_SECONDS * sampleRate);
  const chunks: AudioChunk[] = [];
  let start = 0;
  while (start < samples.length) {
    if (samples.length - start <= max) {
      chunks.push({ start, end: samples.length });
      break;
    }
    const windowEnd = start + max;
    let bestStart = windowEnd - frame;
    let bestEnergy = Infinity;
    for (let at = windowEnd - search; at + frame <= windowEnd; at += frame) {
      let energy = 0;
      for (let i = at; i < at + frame; i++) energy += samples[i] * samples[i];
      if (energy < bestEnergy) {
        bestEnergy = energy;
        bestStart = at;
      }
    }
    const cut = bestStart + Math.floor(frame / 2);
    chunks.push({ start, end: cut });
    start = cut;
  }
  return chunks;
}
