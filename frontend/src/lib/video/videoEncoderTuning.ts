import { VIDEO_KEY_FRAME_INTERVAL, type VideoEncodingPlan } from './videoEncodingPlan';

/**
 * The knobs WebCodecs and mediabunny expose on the H.264 encoder, beside the plan's size and
 * bitrate. One object so the app's conversion and the benchmark (`tools/video-encode-quality`)
 * build the SAME options: a variant measured there is a value of this type, and the winner is the
 * default below.
 */
export interface VideoEncoderTuning {
  /** Seconds between forced key frames (mediabunny forces one at each multiple). */
  keyFrameInterval: number;
  /** `variable` lets a hard scene borrow bits from an easy one; `constant` holds every second. */
  bitrateMode: 'constant' | 'variable';
  /** `quality` (the WebCodecs default) lets the encoder think longer; `realtime` may drop frames. */
  latencyMode?: 'quality' | 'realtime';
  /** A hint only; `no-preference` (the default) lets the engine pick hardware or software. */
  hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
  /** WebCodecs `contentHint`: `detail` or `motion`. */
  contentHint?: string;
  /** A full codec string (`avc1.640028`: High, level 4.0) in place of mediabunny's own pick. */
  fullCodecString?: string;
}

/** What every upload is encoded with unless a benchmark names another. */
export const VIDEO_ENCODER_TUNING: VideoEncoderTuning = {
  keyFrameInterval: VIDEO_KEY_FRAME_INTERVAL,
  bitrateMode: 'variable',
};

/**
 * The conversion's video options for a plan: size, rate, the constant 30 fps grid, the baked
 * rotation, and the encoder's tuning. Only the keys a tuning names are set, so an engine is never
 * handed an option the app did not choose.
 */
export function videoConversionOptions(
  mb: typeof import('mediabunny'),
  plan: VideoEncodingPlan,
  tuning: VideoEncoderTuning = VIDEO_ENCODER_TUNING
) {
  return {
    codec: 'avc' as const,
    width: plan.width,
    height: plan.height,
    fit: 'contain' as const,
    quality: new mb.Quality({ bitrate: plan.videoBitrate, bitrateMode: tuning.bitrateMode }),
    // CONSTANT, whatever the source: every frame lands on the 1/30 s grid, a hole in a
    // variable-rate source is filled by holding the frame before it, and the track's timescale
    // is the rate itself. The audio keeps the source's own timeline (holes restored by the caller).
    frameRate: plan.frameRate,
    keyFrameInterval: tuning.keyFrameInterval,
    // Baked into the frames: a rotation left in the track header is one more thing every
    // player, MSE included, has to honour for the video to stand up.
    allowTransformationMetadata: false,
    forceTranscode: true,
    ...(tuning.latencyMode ? { latencyMode: tuning.latencyMode } : {}),
    ...(tuning.hardwareAcceleration ? { hardwareAcceleration: tuning.hardwareAcceleration } : {}),
    ...(tuning.contentHint ? { contentHint: tuning.contentHint } : {}),
    ...(tuning.fullCodecString ? { fullCodecString: tuning.fullCodecString } : {}),
  };
}
