/**
 * WHAT A VIDEO IS RE-ENCODED TO BEFORE UPLOAD - the arithmetic alone, with no codec in it, so every
 * number the phone will ask its encoder for is decided (and tested) here.
 *
 * Decision C3 (user, 2026-09-29): *the PHONE compresses, the server only stores* - target 720p at
 * ~2.5 Mb/s (never raised to fill a budget: the ceiling is a bound, not a goal; a budget that cannot hold it
 * lowers the RESOLUTION down the ladder below), about 28 MB for a 90 s CanaReel, under the upload ceiling (the platform setting `media_max_mb`, 200 MB by default, read from `GET /media/limits`). See
 * docs/wiki/frontend/video-preparation.md, the only description of the target.
 */

/** The output's SHORT side, in pixels: 720 for a 720p video whichever way the phone was held. */
export const VIDEO_MAX_SHORT_SIDE = 720;

/** The video bitrate C3 names, in bits per second. A shorter budget lowers it, never raises it. */
export const VIDEO_TARGET_BITRATE = 2_500_000;

/**
 * The lowest video bitrate a size budget may push a file down to. Below it a 720p picture is mush,
 * so a file that would need less is REFUSED as too long rather than shipped unwatchable.
 */
export const VIDEO_MIN_BITRATE = 400_000;

/**
 * The resolution ladder, as SHORT sides in pixels, sharpest first. A size budget that leaves too
 * little bitrate for a rung moves down to the next one (owner, 2026-12-14): at a fixed bitrate a
 * smaller picture is far sharper than a big one starved of bits (a 9 min 42 s clip squeezed to
 * 0.49 Mb/s at 720p came out blocky). A profile's `maxShortSide` is the top of ITS ladder, so `chat`
 * (540) walks 540, 480, 360 and `feed` walks 720, 540, 480, 360.
 */
const VIDEO_RESOLUTION_LADDER = [720, 540, 480, 360] as const;

/**
 * The fewest bits a rung may spend per pixel per frame. 0.054 is C3's own density, read off 720p
 * (1280x720 = 921 600 px at 30 fps) at 1.5 Mb/s: below it H.264 smears dark and fast scenes. As a
 * density it scales by itself with the picture: 720p needs about 1.5 Mb/s, 540p 0.84, 480p 0.66,
 * 360p 0.37 (so the 400 kb/s floor always sustains the last rung).
 */
export const VIDEO_MIN_BITS_PER_PIXEL = 0.054;

/**
 * The AAC bitrate an ENCODED audio track is asked for, in bits per second. An AAC-LC source is
 * copied instead (`chooseAudioRoute`) and costs its own measured bitrate.
 */
export const AUDIO_BITRATE = 128_000;

/**
 * The ONE frame rate every output has, constant: the Canari camera's 30 fps. Every source is
 * resampled onto its grid - a 60 fps gallery clip loses half its frames (it costs twice for no
 * reader), and a VARIABLE-rate one (a phone that dropped frames while recording, timestamps
 * irregular, holes of a quarter second) gets one frame per 1/30 s slot, the last one held across a
 * hole. A player then has nothing to interpret: frame n is presented at n/30 s, against an audio
 * track kept on the source's own timeline (docs/wiki/frontend/video-preparation.md#constant-frame-rate-and-the-audio-holes-the-decoder-closes).
 */
export const VIDEO_FRAME_RATE = 30;

/**
 * Seconds between key frames. Every fragment of the fragmented MP4 starts on one, so this is also
 * the granularity a seek lands on and the shortest piece the streaming reader can start from.
 */
export const VIDEO_KEY_FRAME_INTERVAL = 3;

/**
 * The share of a byte budget the encoder is ASKED for. The rest absorbs what a bitrate does not
 * count - the MP4 boxes of every fragment, and a variable-rate encoder's overshoot - so a file
 * planned under its ceiling lands under it. A file that still lands over is refused by its size
 * after the fact (`too-large`), never cut.
 */
export const VIDEO_BUDGET_SHARE = 0.9;

/**
 * The three numbers that differ between a feed reel and a reel sent in a conversation. The container
 * and the codecs (H.264 / AAC in a fragmented MP4) are the same for both: C3's "one format" is about
 * those, so a profile is a row of this table and never a second pipeline.
 */
export interface VideoProfile {
  /** The output's SHORT side in pixels. */
  maxShortSide: number;
  /** The video bitrate asked for, in bits per second; a shorter budget lowers it, never raises it. */
  targetBitrate: number;
  /** The AAC bitrate an encoded audio track is asked for, in bits per second. */
  audioBitrate: number;
}

/**
 * The profiles, by name. `feed` is C3 (720p, ~2.5 Mb/s: about 28 MB at 90 s) and is what every call
 * without a profile gets. `chat` is the user's D-size decision of 2026-10-09 for a reel sent in a
 * conversation: about 540p at 1.2 Mb/s, AAC 96 kb/s - about 9 MB at the 60 s chat cap
 * (docs/wiki/frontend/modules/reels-in-chat.md). The chat cap itself is the server's
 * (`reel-limits.chatMaxDurationMs`), never a constant here.
 */
export const VIDEO_PROFILES = {
  feed: {
    maxShortSide: VIDEO_MAX_SHORT_SIDE,
    targetBitrate: VIDEO_TARGET_BITRATE,
    audioBitrate: AUDIO_BITRATE,
  },
  chat: { maxShortSide: 540, targetBitrate: 1_200_000, audioBitrate: 96_000 },
} as const satisfies Record<string, VideoProfile>;

/** A profile's name. */
export type VideoProfileName = keyof typeof VIDEO_PROFILES;

/** What the encoder is asked for. */
export interface VideoEncodingPlan {
  /** Output width in pixels, even (H.264 4:2:0 needs even dimensions). */
  width: number;
  /** Output height in pixels, even. */
  height: number;
  /**
   * `true` when the budget forced a rung BELOW the profile's own resolution (720p for `feed`, or
   * the source's own size when smaller): the composer tells the member before sending.
   */
  reduced: boolean;
  /** Video bitrate in bits per second. */
  videoBitrate: number;
  /** The constant frame rate the output is resampled to: always {@link VIDEO_FRAME_RATE}. */
  frameRate: number;
}

/** Why no plan exists for this input. */
export type VideoPlanRefusal =
  /** The source reports no usable frame size. */
  | 'no-dimensions'
  /** Even at {@link VIDEO_MIN_BITRATE} the file would not fit the byte budget. */
  | 'too-long';

/** The facts about the source a plan is computed from. */
export interface VideoSourceFacts {
  /** Width as displayed, rotation applied. */
  displayWidth: number;
  /** Height as displayed, rotation applied. */
  displayHeight: number;
  /** Duration in seconds. */
  durationSeconds: number;
  /**
   * What the output's audio track costs, in bits per second, taken out of the budget: `0` with no
   * audio, {@link AUDIO_BITRATE} when it is encoded, the source's measured bitrate when it is copied.
   */
  audioBitrate: number;
}

/** Rounds down to an even number, never below 2. */
function even(n: number): number {
  return Math.max(2, Math.floor(n / 2) * 2);
}

/**
 * The output size: the source's aspect kept, the short side brought down to the profile's and never
 * scaled UP, both sides even.
 */
export function outputDimensions(
  displayWidth: number,
  displayHeight: number,
  profile: VideoProfile = VIDEO_PROFILES.feed
): { width: number; height: number } {
  const shortSide = Math.min(displayWidth, displayHeight);
  const scale = shortSide > profile.maxShortSide ? profile.maxShortSide / shortSide : 1;
  return { width: even(displayWidth * scale), height: even(displayHeight * scale) };
}

/**
 * The sharpest rung of the ladder the bitrate sustains: the output size at that rung, and whether
 * it is below what the profile (and the source) would give with no budget. The last rung is taken
 * whatever the density, since the floor bitrate already sustains it.
 */
function chooseOutputDimensions(
  displayWidth: number,
  displayHeight: number,
  videoBitrate: number,
  profile: VideoProfile = VIDEO_PROFILES.feed
): { width: number; height: number; reduced: boolean } {
  const rungs = VIDEO_RESOLUTION_LADDER.filter((rung) => rung <= profile.maxShortSide);
  const top = outputDimensions(displayWidth, displayHeight, profile);
  for (let i = 0; i < rungs.length; i++) {
    const dims = outputDimensions(displayWidth, displayHeight, {
      ...profile,
      maxShortSide: rungs[i],
    });
    const density = videoBitrate / (dims.width * dims.height * VIDEO_FRAME_RATE);
    if (density >= VIDEO_MIN_BITS_PER_PIXEL || i === rungs.length - 1) {
      const reduced = dims.width * dims.height < top.width * top.height;
      if (reduced) {
        console.debug(
          `[video-plan] ${videoBitrate} b/s cannot hold ${top.width}x${top.height}: ${dims.width}x${dims.height}`
        );
      }
      return { ...dims, reduced };
    }
  }
  return { ...top, reduced: false };
}

/**
 * The video bitrate that fits `maxBytes` over `durationSeconds`, capped at the profile's target - or
 * `null` when even the floor would not fit.
 *
 * @param audioBitrate What the output's audio costs in bits per second (`0` with none).
 * @param maxBytes The plaintext ceiling (`MediaService.uploadLimits().maxPlaintextBytes`), or
 *                 `undefined` when the server could not be asked: the target is used and the
 *                 server's own 413 stays the refusal that matters, as for every other upload.
 */
export function budgetedVideoBitrate(
  durationSeconds: number,
  audioBitrate: number,
  maxBytes: number | undefined,
  profile: VideoProfile = VIDEO_PROFILES.feed
): number | null {
  if (maxBytes === undefined || durationSeconds <= 0) return profile.targetBitrate;
  const totalBits = maxBytes * 8 * VIDEO_BUDGET_SHARE;
  const videoBits = totalBits / durationSeconds - audioBitrate;
  if (videoBits < VIDEO_MIN_BITRATE) return null;
  return Math.floor(Math.min(profile.targetBitrate, videoBits));
}

/**
 * The whole plan for one source.
 *
 * @returns The plan, or the refusal naming why none exists.
 */
export function planVideoEncoding(
  facts: VideoSourceFacts,
  maxBytes: number | undefined,
  profile: VideoProfile = VIDEO_PROFILES.feed
): VideoEncodingPlan | VideoPlanRefusal {
  if (!(facts.displayWidth > 0) || !(facts.displayHeight > 0)) return 'no-dimensions';
  const videoBitrate = budgetedVideoBitrate(
    facts.durationSeconds,
    facts.audioBitrate,
    maxBytes,
    profile
  );
  if (videoBitrate === null) return 'too-long';
  const { width, height, reduced } = chooseOutputDimensions(
    facts.displayWidth,
    facts.displayHeight,
    videoBitrate,
    profile
  );
  return { width, height, reduced, videoBitrate, frameRate: VIDEO_FRAME_RATE };
}
