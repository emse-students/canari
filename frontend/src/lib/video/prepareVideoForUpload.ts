/**
 * THE ONE SEAM A VIDEO GOES THROUGH BEFORE IT IS UPLOADED (CanaReels R2, decision C3).
 *
 * Whatever the source - Android's `MediaRecorder` WebM (VP8/VP9 + Opus), iOS's MP4/MOV (H.264 or
 * HEVC + AAC), or a gallery file of either - what leaves the phone is ONE format:
 *
 * - **fragmented MP4** (`fastStart: 'fragmented'`), so the streaming reader can append it to MSE
 *   segment by segment (`segmentedMediaStream.ts`) and an old client still plays it whole;
 * - **H.264 + AAC**, the one pair both WebViews decode AND both encode in hardware (measured on the
 *   Mi 9T's WebView 152 and the iPhone 12's WKWebView, 2026-10-01). The video is always re-encoded;
 *   an AAC-LC audio track is COPIED when it costs no more than the encode would or the engine has
 *   no AAC encoder (`chooseAudioRoute`); every other track is encoded;
 * - **720p on its short side, ~2.5 Mb/s, a CONSTANT 30 fps** (a variable-rate source is resampled
 *   onto the grid), rotation baked into the frames - the numbers live in `videoEncodingPlan.ts`;
 * - and a `File` whose `type` NAMES ITS CODECS (`video/mp4; codecs="avc1...,mp4a.40.2"`), which is
 *   the fact `chooseSegmentedPlayback` reads to decide that a ref may stream.
 *
 * The work is WebCodecs (decode and encode, hardware where the engine has it) driven by mediabunny,
 * which demuxes every source container and muxes the output. NOTHING is done on the server: C3 says
 * the server stores, and a server transcoder is exactly what it refused.
 *
 * NO SECOND PATH. An engine that cannot decode the source or encode H.264/AAC is REFUSED with a
 * typed `unsupported` fault; uploading the original instead would be a second format the readers
 * then have to carry for ever. See docs/wiki/frontend/video-preparation.md for the contract and the
 * device readings.
 */

import type { Conversion, DiscardedTrack } from 'mediabunny';
import {
  AUDIO_BITRATE,
  VIDEO_PROFILES,
  planVideoEncoding,
  type VideoEncodingPlan,
  type VideoProfileName,
} from './videoEncodingPlan';
import {
  audioHoleMap,
  packetHoles,
  pairedPackets,
  restoreAudioTimestamp,
  type AudioHoleMap,
  type AudioHoleStep,
  type DecodedChunk,
} from './audioTimeline';
import { declareMp4Duration } from '$lib/utils/mp4Duration';
import { customSourceOptions, type PickedMediaSource } from '$lib/utils/pickedMediaSource';
import { metadataLeftIn, neutraliseTrackUserData, strippedOutputTags } from './mp4Metadata';
import { reencodedMediaName } from '$lib/utils/reencodedMediaName';
import { LoudnessMeter, type MediaLoudness } from './loudnessMeter';
import { videoConversionOptions } from './videoEncoderTuning';
import { isAppActive, isAppInForeground, watchViewLoss } from '$lib/utils/appForeground';

/**
 * How far past `maxSeconds` a source may run and still be accepted. A recorder told to stop at 90 s
 * writes a container whose duration ends on its last frame's END, a few hundredths later; half a
 * second keeps that from refusing the very clip the camera was asked to make, and is far below
 * anything a viewer would call "longer".
 */
export const VIDEO_DURATION_GRACE_SECONDS = 0.5;

/** Why a video could not be prepared. One code per cause, so no caller ever reads the message. */
export type VideoPrepareFault =
  /** The caller's `signal` aborted it. Not a failure: nothing is shown and nothing is logged at error. */
  | 'aborted'
  /** The bytes are no container this client can read, or have no frame size. */
  | 'unreadable'
  /** A readable container with no video track in it. */
  | 'no-video-track'
  /** Longer than `maxSeconds`, or too long to fit the byte ceiling even at the lowest bitrate. */
  | 'too-long'
  /** This engine cannot decode the source's codec or encode H.264/AAC - a fact of the engine. */
  | 'unsupported'
  /** The encoder or the muxer failed while working, the app in view throughout. */
  | 'encode'
  /**
   * The encoder stopped while the app was OUT OF VIEW (it left the screen, resigned active, or its
   * page went hidden during the conversion): the system tears a hardware encoder down then (iPhone
   * 12, 1.8.1-alpha.1: Home pressed 1 s after "Publier"). Not a fact of the video - the same take
   * prepares in view - so a caller keeps it and prepares it again once the app is back in view.
   */
  | 'interrupted'
  /** The output came out over the byte ceiling despite the plan. */
  | 'too-large'
  /**
   * The output still describes where, on what or when the source was filmed after the muxer was
   * told to write nothing and its track names were blanked (`mp4Metadata.ts`): a fact of this
   * muxer and this source, so preparing it again is refused the same way - never a retry.
   */
  | 'metadata';

/**
 * A video that could not be prepared, classified where it was found to be so.
 *
 * The UI maps {@link VideoPrepareError.fault} to a Paraglide sentence (`videoPrepareFailureMessage`);
 * the `message` is for the console only.
 */
export class VideoPrepareError extends Error {
  constructor(
    readonly fault: VideoPrepareFault,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'VideoPrepareError';
  }
}

/** True when a rejection is a {@link VideoPrepareError}. */
export function isVideoPrepareError(err: unknown): err is VideoPrepareError {
  return err instanceof VideoPrepareError;
}

/** What a caller may bound and observe. */
export interface PrepareVideoOptions {
  /**
   * The longest source accepted, in seconds (90 for a CanaReel, decision C4). Omitted, only the byte
   * budget bounds the length.
   */
  maxSeconds?: number;
  /**
   * The plaintext ceiling the output must fit - `MediaService.uploadLimits().maxPlaintextBytes`.
   * Omitted (the server could not be asked), the C3 target bitrate is used and the server's 413
   * remains the refusal, as for every other upload.
   */
  maxBytes?: number;
  /**
   * Leaves the audio track OUT of the output (the member removed the sound, CanaReels editor). It is
   * the conversion that drops it, so the published file has no audio track at all - a muted player
   * would still ship the sound. The size budget is planned without the audio's share.
   */
  removeAudio?: boolean;
  /**
   * Cuts the output to the VIDEO track's own span, its first frame to its last frame's end. A reel
   * loops, and audio before the first frame or past the last one is time the player holds a still
   * picture on every pass (Mi 9T, 2026-10-16: a camera take's video started 67 ms after its audio and
   * ended 71 ms before it). Left off for an attachment, whose sound past the picture is content.
   */
  trimToVideo?: boolean;
  /**
   * The span the member chose to KEEP (the post composer's trim, `videoTrim.ts`), in seconds from the
   * start of the video. It becomes the conversion's own `trim`, so the clip is cut and encoded in ONE
   * pass and the size budget is planned on the KEPT length (a trimmed clip may keep a sharper picture).
   * It wins over `trimToVideo`.
   */
  range?: { startSeconds: number; endSeconds: number };
  /**
   * The encoding profile ({@link VIDEO_PROFILES}): `feed` (720p, ~2.5 Mb/s, the default) or `chat`
   * (about 540p at 1.2 Mb/s, for a reel sent in a conversation). Same container and codecs.
   */
  profile?: VideoProfileName;
  /** Called with the share done, from 0 to 1, as frames are encoded. */
  onProgress?: (fraction: number) => void;
  /** Aborting it stops the encoder and rejects with the `aborted` fault. */
  signal?: AbortSignal;
}

/** The prepared video. */
export interface PreparedVideo {
  /** The fragmented MP4, its `type` naming its codecs. Hand it to `MediaService.encryptAndUpload`. */
  file: File;
  /** Its frame size, rotation baked in - the post's `width`/`height`. */
  width: number;
  height: number;
  /** Its duration in seconds. */
  durationSeconds: number;
  /** The plan's `reduced`: the output got a lower resolution than the profile or the source would give. */
  reduced: boolean;
  /** The source's size and the output's, for the log line and the caller's own. */
  sourceBytes: number;
  outputBytes: number;
  /**
   * The sound's integrated loudness and sample peak, measured on the decoded source over the kept
   * window (`loudnessMeter.ts`) - what a reader's player normalises to (`MediaRef.loudness`).
   * `null` with no audio track, with the sound removed, for silence, or when the measure could not
   * run (said in the console; never a refusal of the video).
   */
  loudness?: MediaLoudness | null;
}

/** One readable line per discarded track, for the refusal and the console. */
function describeDiscarded(discarded: DiscardedTrack[]): string {
  return discarded.map((d) => `${d.track.type} track ${d.track.id}: ${d.reason}`).join('; ');
}

/**
 * Prepares `source` for upload: reads it, re-encodes it to the one format, and returns the result.
 *
 * @param source A picked `File`, a recorder's `Blob`, a gallery video, or a native pick read by
 *               ranges (`PickedMediaSource`) - any container the engine's demuxers know (MP4, MOV,
 *               WebM, Matroska...). It is read by RANGES and never whole, so a source of any size
 *               costs the page the slices the demuxer asks for.
 * @throws {VideoPrepareError} for every way it can fail, each with its {@link VideoPrepareFault}.
 */
export async function prepareVideoForUpload(
  source: PickedMediaSource,
  options: PrepareVideoOptions = {}
): Promise<PreparedVideo> {
  const {
    maxSeconds,
    maxBytes,
    onProgress,
    signal,
    removeAudio = false,
    trimToVideo = false,
    range,
    profile: profileName = 'feed',
  } = options;
  const profile = VIDEO_PROFILES[profileName];
  console.debug(
    `[video-prep] start: ${source.type || 'unknown'}, ${source.size} bytes` +
      (removeAudio ? ', audio removed' : '') +
      (trimToVideo ? ', trim to video' : '') +
      (range ? `, range ${range.startSeconds.toFixed(2)}-${range.endSeconds.toFixed(2)} s` : '') +
      (maxSeconds !== undefined ? `, max ${maxSeconds} s` : '') +
      `, profile ${profileName}` +
      (maxBytes !== undefined ? `, max ${maxBytes} bytes` : '')
  );
  if (signal?.aborted) throw new VideoPrepareError('aborted', 'video preparation aborted');

  // Loaded on demand: the demuxers and muxers are only paid for by a member who picks a video.
  const mb = await import('mediabunny');
  const input = new mb.Input({
    source: new mb.CustomSource(customSourceOptions(source)),
    formats: mb.ALL_FORMATS,
  });
  let conversion: Conversion | null = null;
  const onAbort = () => {
    console.debug('[video-prep] abort requested');
    void conversion?.cancel();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const started = performance.now();
  try {
    let videoTrack;
    let audioTrack;
    let durationSeconds: number;
    try {
      videoTrack = await input.getPrimaryVideoTrack();
      audioTrack = await input.getPrimaryAudioTrack();
      durationSeconds = await input.computeDuration();
    } catch (e) {
      if (e instanceof mb.UnsupportedInputFormatError) {
        console.warn(`[video-prep] refused: ${source.type || 'unknown'} is no readable container`);
        throw new VideoPrepareError('unreadable', 'video: not a container this client reads', {
          cause: e,
        });
      }
      throw e;
    }
    if (!videoTrack) {
      console.warn('[video-prep] refused: no video track');
      throw new VideoPrepareError('no-video-track', 'video: the file has no video track');
    }
    const trim = range
      ? rangeTrim(range, await videoTrack.getFirstTimestamp(), durationSeconds)
      : trimToVideo
        ? videoSpanTrim(
            await videoTrack.getFirstTimestamp(),
            await videoTrack.computeDuration(),
            durationSeconds
          )
        : null;
    if (trim && range) {
      console.debug(
        `[video-prep] trimmed to the chosen range: ${trim.start.toFixed(3)}-${trim.end.toFixed(3)} s` +
          ` of ${durationSeconds.toFixed(3)} s`
      );
      durationSeconds = trim.end - trim.start;
    } else if (trim) {
      console.debug(
        `[video-prep] trimmed to the video: ${trim.start.toFixed(3)}-${trim.end.toFixed(3)} s` +
          ` of ${durationSeconds.toFixed(3)} s`
      );
      durationSeconds = trim.end - trim.start;
    } else if (trimToVideo) {
      console.debug(
        `[video-prep] trim to video asked, nothing to cut: the video spans the whole` +
          ` ${durationSeconds.toFixed(3)} s`
      );
    }
    if (maxSeconds !== undefined && durationSeconds > maxSeconds + VIDEO_DURATION_GRACE_SECONDS) {
      console.warn(`[video-prep] refused: ${durationSeconds.toFixed(2)} s over ${maxSeconds} s`);
      throw new VideoPrepareError(
        'too-long',
        `video: ${durationSeconds.toFixed(2)} s is longer than ${maxSeconds} s`
      );
    }

    // An AAC-LC source is measured, and the engine asked whether it could encode AAC at the plan's
    // settings: the two facts chooseAudioRoute decides a copy on.
    const codecString =
      audioTrack && !removeAudio ? await audioTrack.getCodecParameterString() : null;
    const isAacLc = codecString?.toLowerCase() === AAC_LC_CODEC_STRING;
    const sourceAudioBitrate =
      isAacLc && audioTrack ? (await audioTrack.computePacketStats()).averageBitrate : null;
    const canEncodeAac =
      isAacLc && audioTrack
        ? await mb.canEncodeAudio('aac', {
            numberOfChannels: await audioTrack.getNumberOfChannels(),
            sampleRate: await audioTrack.getSampleRate(),
            quality: new mb.Quality({ bitrate: profile.audioBitrate }),
          })
        : null;
    // The window the conversion reads (mediabunny's own rule: the trim, or from the earliest
    // timestamp of the converted tracks, never below 0, to their end). Every sample it hands the
    // audio hook is relative to its start.
    const keptAudio = audioTrack && !removeAudio ? audioTrack : null;
    const windowStart =
      trim?.start ??
      Math.max(
        0,
        await input.getFirstTimestamp(keptAudio ? [videoTrack, keptAudio] : [videoTrack])
      );
    const windowEnd = trim?.end ?? Infinity;

    // Whether the source's audio has holes is read from its PACKETS, never from this engine's
    // decoder: Chrome's closes them (audioTimeline.ts), another may not, and the route must not
    // depend on which one did the uploading.
    const packetTimes = keptAudio ? await readPacketTimes(mb, keptAudio, signal) : [];
    const holes = packetHoles(packetTimes);
    const routeFacts = {
      codecString,
      removeAudio,
      sourceBitrate: sourceAudioBitrate,
      canEncodeAac,
      audioBitrate: profile.audioBitrate,
    };
    let audioRoute = chooseAudioRoute({ ...routeFacts, hasHoles: holes.holes > 0 });
    let audioHoles: AudioHoleStep[] = [];
    if (holes.holes > 0 && keptAudio) {
      console.warn(
        `[video-prep] the source's audio has ${holes.holes} hole(s) in its packets,` +
          ` ${Math.round(holes.holeSeconds * 1000)} ms in all`
      );
      if (audioRoute === 'encode') {
        const placed = await placeAudioHoles(mb, keptAudio, packetTimes, {
          start: windowStart,
          signal,
        });
        if (placed.kind === 'map') {
          audioHoles = placed.steps;
          console.debug(
            `[video-prep] audio holes placed on the decoder's timeline: ${placed.holes} step(s),` +
              ` ${Math.round(placed.holeSeconds * 1000)} ms, ${placed.overlaps} overlap(s)`
          );
        } else {
          // The restore cannot run: the route the source would have had without its holes is kept,
          // and the loss is named below with its consequence.
          audioRoute = chooseAudioRoute({ ...routeFacts, hasHoles: false });
          const why =
            placed.kind === 'unpaired'
              ? `the decoder emitted ${placed.decoded} chunk(s) for ${placed.packets} packet(s)`
              : placed.kind === 'unanchored'
                ? `the first chunk at ${placed.firstChunk.toFixed(3)} s matches no packet`
                : `the decoder failed: ${placed.error}`;
          const line =
            `[video-prep] audio holes NOT restored (${why}): ` + holeConsequence(audioRoute);
          // A pairing that does not hold is a decoder this code does not understand; a throw is not.
          if (placed.kind === 'failed') console.warn(line);
          else console.error(line);
        }
      } else {
        // No AAC encoder on this engine (Firefox, an iOS before 26): the holes go into the file.
        console.warn(
          `[video-prep] audio holes NOT restored (no AAC encoder): ` + holeConsequence(audioRoute)
        );
      }
    }
    // A copied track costs what it carries, measured over every packet; an encoded one, the plan's.
    const audioBitrate =
      audioRoute === 'copy'
        ? (sourceAudioBitrate ?? 0)
        : audioRoute === 'encode'
          ? profile.audioBitrate
          : 0;
    // The copy of a dear track on an engine with no AAC encoder is a route chosen on facts, not a
    // fallback: the line below carries the two facts that chose it (route, measured bitrate, encoder).
    console.debug(
      `[video-prep] audio: ${audioRoute}, ${Math.round(audioBitrate / 1000)} kb/s` +
        (canEncodeAac !== null ? `, AAC encoder ${canEncodeAac ? 'present' : 'absent'}` : '')
    );

    const plan = planVideoEncoding(
      {
        displayWidth: await videoTrack.getDisplayWidth(),
        displayHeight: await videoTrack.getDisplayHeight(),
        durationSeconds,
        audioBitrate,
      },
      maxBytes,
      profile
    );
    if (plan === 'no-dimensions') {
      console.warn('[video-prep] refused: the video track reports no frame size');
      throw new VideoPrepareError('unreadable', 'video: the track has no frame size');
    }
    if (plan === 'too-long') {
      console.warn(
        `[video-prep] refused: ${durationSeconds.toFixed(1)} s cannot fit ${maxBytes} bytes`
      );
      throw new VideoPrepareError(
        'too-long',
        `video: ${durationSeconds.toFixed(1)} s cannot fit ${maxBytes} bytes at the lowest bitrate`
      );
    }
    // The source's own rate, for the log only: the output is resampled to the plan's whatever it is.
    const sourceRate = (await videoTrack.computePacketStats(120)).averagePacketRate;
    console.debug(
      `[video-prep] plan: ${describePlan(plan)}, ${durationSeconds.toFixed(2)} s,` +
        ` source ${sourceRate.toFixed(2)} fps`
    );

    const output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: 'fragmented' }),
      target: new mb.BufferTarget(),
    });
    conversion = await mb.Conversion.init({
      input,
      output,
      tracks: 'primary',
      showWarnings: false,
      video: videoConversionOptions(mb, plan),
      audio: audioConversionOptions(mb, audioRoute, profile.audioBitrate, {
        holes: audioHoles,
        start: windowStart,
        end: windowEnd,
      }),
      ...(trim ? { trim } : {}),
      // NO POSITION, DEVICE OR DATE LEAVES WITH THE VIDEO (owner, 2026-11-29; principle 1): left to
      // its default the muxer copies the source's tags - a camera's GPS atom included - and stamps
      // the headers with the encode's time (`mp4Metadata.ts`).
      tags: strippedOutputTags,
    });
    // A dropped track is a refusal, never a quieter video: an engine that cannot decode the source
    // or encode the target says so here, as a FACT read before a frame is touched. The ONE track
    // allowed to be missing is the audio the member asked to remove, which is not a refusal.
    const refused = conversion.discardedTracks.filter(
      (d) => !(removeAudio && d.track.type === 'audio' && d.reason === 'discarded_by_user')
    );
    if (!conversion.isValid || refused.length > 0) {
      const why = describeDiscarded(refused);
      console.warn(`[video-prep] refused: this engine cannot convert it - ${why}`);
      throw new VideoPrepareError('unsupported', `video: cannot convert on this engine - ${why}`);
    }
    if (signal?.aborted) throw new VideoPrepareError('aborted', 'video preparation aborted');

    if (onProgress) conversion.onProgress = (fraction) => onProgress(fraction);
    // THE LOUDNESS IS MEASURED WHILE THE CONVERSION RUNS (owner, 2026-11-11): one decode of the
    // audio alone, in parallel with the video encode, so it costs the send next to nothing; it never
    // rejects (a failure is `null`, said), so it can be awaited after the conversion as it ended.
    const measuring = keptAudio
      ? measureLoudness(mb, keptAudio, { start: windowStart, end: windowEnd, signal })
      : Promise.resolve(null);
    // WHETHER THE APP LEFT THE VIEW WHILE IT ENCODED, latched from the lifecycle edges: the fact that
    // tells the system stopping the encoder from the encoder failing - never the error's text.
    const viewLoss = watchViewLoss();
    try {
      await conversion.execute();
    } catch (e) {
      await measuring;
      if (e instanceof mb.ConversionCanceledError || signal?.aborted) {
        throw new VideoPrepareError('aborted', 'video preparation aborted', { cause: e });
      }
      if (viewLoss.lost) {
        console.info(
          '[video-prep] the encoder stopped while the app was out of view: interrupted, not failed',
          e
        );
        throw new VideoPrepareError('interrupted', 'video: the encoder stopped out of view', {
          cause: e,
        });
      }
      // THE VIEW FACTS AS THEY STAND, so a missed ordering - the rejection landing before the edge
      // that would have made it `interrupted` - is named on the reading, not guessed.
      console.error(
        `[video-prep] the encoder failed, the app in view throughout (foreground=${isAppInForeground()} active=${isAppActive()} visibility=${typeof document === 'undefined' ? 'none' : document.visibilityState})`,
        e
      );
      throw new VideoPrepareError('encode', 'video: the encoder failed', { cause: e });
    } finally {
      viewLoss.stop();
    }
    // Awaited before any later refusal, so the input is never disposed under a decode still reading.
    const loudness = await measuring;

    const buffer = output.target.buffer;
    if (!buffer) {
      console.error('[video-prep] the muxer finished with no bytes');
      throw new VideoPrepareError('encode', 'video: the muxer produced no bytes');
    }
    if (maxBytes !== undefined && buffer.byteLength > maxBytes) {
      console.warn(`[video-prep] refused: ${buffer.byteLength} bytes over ${maxBytes}`);
      throw new VideoPrepareError(
        'too-large',
        `video: ${buffer.byteLength} bytes is over the ${maxBytes}-byte ceiling`
      );
    }
    // THE MOVIE SAYS HOW LONG IT LASTS (owner, 2026-11-10): the muxer wrote the `moov` before the
    // first fragment, with duration 0, so every player read 0/Infinity and could not seek. The
    // samples' own length goes into `mvhd`, in place (`mp4Duration.ts`).
    const declared = declareMp4Duration(new Uint8Array(buffer));
    if (declared.kind === 'written') {
      console.debug(`[video-prep] movie duration declared: ${declared.seconds.toFixed(3)} s`);
    } else if (declared.kind === 'not-fragmented') {
      console.warn(
        '[video-prep] the muxer output has no fragments to measure - duration left as is'
      );
    }
    // A TRACK'S NAME IS WRITTEN WHATEVER THE TAGS SAY (mediabunny copies the source track's name
    // into `trak/udta/name`): blanked in place, same size, before the read-back.
    const blanked = neutraliseTrackUserData(new Uint8Array(buffer));
    if (blanked > 0) console.debug(`[video-prep] ${blanked} track user-data box(es) blanked`);
    // READ BACK, NEVER ASSUMED: a container still describing where, on what or when it was filmed is
    // refused, so a muxer that ever writes a tag of its own cannot send one on quietly.
    const leftover = metadataLeftIn(new Uint8Array(buffer));
    if (leftover.length > 0) {
      console.error(`[video-prep] refused: the muxer left metadata in the output - ${leftover}`);
      throw new VideoPrepareError(
        'metadata',
        `video: the output still carries metadata (${leftover.join(', ')})`
      );
    }
    console.debug('[video-prep] output read back: no metadata box, no header time');
    const mimeType = await output.getMimeType();
    // Keeps the source's name stem, the extension follows the new type (owner, 2026-12-05).
    const file = new File([buffer], reencodedMediaName(source.name ?? '', mimeType), {
      type: mimeType,
    });
    console.debug(
      `[video-prep] done in ${Math.round(performance.now() - started)} ms: ${source.size} -> ` +
        `${buffer.byteLength} bytes, ${file.type}`
    );
    return {
      file,
      width: plan.width,
      height: plan.height,
      durationSeconds,
      reduced: plan.reduced,
      sourceBytes: source.size,
      outputBytes: buffer.byteLength,
      loudness,
    };
  } catch (e) {
    if (isVideoPrepareError(e)) {
      if (e.fault === 'aborted') console.debug('[video-prep] aborted');
      throw e;
    }
    console.error('[video-prep] failed reading the source', e);
    throw new VideoPrepareError('unreadable', 'video: the source could not be read', { cause: e });
  } finally {
    signal?.removeEventListener('abort', onAbort);
    input.dispose();
  }
}

/**
 * The conversion's trim for a span the member chose, which is counted from the first frame: shifted
 * by the track's first timestamp and cut off at the container's end. A span that no longer lies
 * inside the video (the file is not the one the member trimmed) is refused, never widened.
 */
function rangeTrim(
  range: { startSeconds: number; endSeconds: number },
  firstTimestamp: number,
  containerDuration: number
): { start: number; end: number } {
  const origin = Math.max(0, firstTimestamp);
  const start = origin + Math.max(0, range.startSeconds);
  const end = Math.min(origin + range.endSeconds, containerDuration);
  if (!(end > start)) {
    console.warn(
      `[video-prep] refused: the range ${range.startSeconds}-${range.endSeconds} s is outside the video`
    );
    throw new VideoPrepareError('unreadable', 'video: the chosen range is outside the video');
  }
  return { start, end };
}

/**
 * The trim that keeps only the video's span of a container, or null when the container already
 * starts and ends with its video (nothing to cut, so no `trim` reaches the conversion).
 *
 * @param videoStart The video track's first timestamp, in seconds (a negative one is presented from 0).
 * @param videoEnd The end of the video track's last frame, in seconds.
 * @param containerDuration The whole container's duration, every track included.
 */
export function videoSpanTrim(
  videoStart: number,
  videoEnd: number,
  containerDuration: number
): { start: number; end: number } | null {
  const start = Math.max(0, videoStart);
  const end = Math.min(videoEnd, containerDuration);
  if (end <= start) return null;
  if (start === 0 && end >= containerDuration) return null;
  return { start, end };
}

/** What a holed track that could not be restored becomes, said where the loss is logged. */
function holeConsequence(route: 'none' | 'copy' | 'encode'): string {
  return route === 'copy'
    ? 'copied with its holes: the sound after each hole plays early on Chrome'
    : 'encoded without its holes: the sound after each hole plays early';
}

/** Every audio packet's timestamp, metadata only (no packet data is read). */
async function readPacketTimes(
  mb: typeof import('mediabunny'),
  track: import('mediabunny').InputAudioTrack,
  signal: AbortSignal | undefined
): Promise<number[]> {
  const times: number[] = [];
  for await (const p of new mb.EncodedPacketSink(track).packets(undefined, undefined, {
    metadataOnly: true,
  })) {
    if (signal?.aborted) throw new VideoPrepareError('aborted', 'video preparation aborted');
    times.push(p.timestamp);
  }
  return times;
}

/**
 * Where a holed track's holes land on this engine's decoder: the track decoded once from the
 * conversion's start - where the conversion's decoder starts too - to its END, each chunk paired
 * with its packet. Not to the window's end: the conversion cuts there on the decoder's collapsed
 * timeline, the packets on the real one, so a hole inside a trimmed window would leave more chunks
 * than packets (the audio hook does the cut instead). Only called for a track with holes that is
 * re-encoded. A decoder that throws is an answer (`failed`), never a refusal of the upload; a first
 * chunk no packet starts at (a hole inside the span the decoder pre-rolls) is `unanchored`, and a
 * decoder that yields nothing is `failed`.
 */
async function placeAudioHoles(
  mb: typeof import('mediabunny'),
  track: import('mediabunny').InputAudioTrack,
  packetTimes: number[],
  window: { start: number; signal: AbortSignal | undefined }
): Promise<
  AudioHoleMap | { kind: 'failed'; error: string } | { kind: 'unanchored'; firstChunk: number }
> {
  const decoded: DecodedChunk[] = [];
  try {
    for await (const s of new mb.AudioSampleSink(track).samples(window.start)) {
      decoded.push({ timestamp: s.timestamp, duration: s.duration });
      s.close();
      if (window.signal?.aborted) {
        throw new VideoPrepareError('aborted', 'video preparation aborted');
      }
    }
  } catch (e) {
    if (isVideoPrepareError(e)) throw e;
    return { kind: 'failed', error: String(e) };
  }
  if (decoded.length === 0) return { kind: 'failed', error: 'the decoder emitted no chunk' };
  const paired = pairedPackets(packetTimes, decoded);
  if (!paired) return { kind: 'unanchored', firstChunk: decoded[0].timestamp };
  return audioHoleMap(paired, decoded);
}

/** The engine's missing audio decoder has been said this session (see {@link measureLoudness}). */
let loudnessDecoderAbsenceSaid = false;

/**
 * The integrated loudness of `track` over the conversion's window, from ONE decode of the audio
 * alone (`AudioSampleSink`), each chunk copied to planar floats and fed to {@link LoudnessMeter}.
 * Runs beside the conversion; never throws: a decoder failure, a stream whose format changes
 * mid-way or a cancel is `null`, said at the level its cause deserves.
 */
async function measureLoudness(
  mb: typeof import('mediabunny'),
  track: import('mediabunny').InputAudioTrack,
  window: { start: number; end: number; signal: AbortSignal | undefined }
): Promise<MediaLoudness | null> {
  // Asked of the engine BEFORE decoding: one that has no decoder for this track says so once per
  // session, not once per send, and the video is sent unmeasured.
  if (!(await track.canDecode())) {
    if (!loudnessDecoderAbsenceSaid) {
      loudnessDecoderAbsenceSaid = true;
      console.warn(
        `[video-prep] loudness NOT measured: this engine cannot decode ${await track.getCodecParameterString()} (said once per session)`
      );
    }
    return null;
  }
  const started = performance.now();
  let meter: LoudnessMeter | null = null;
  let planes: Float32Array[] = [];
  let frames = 0;
  try {
    const end = Number.isFinite(window.end) ? window.end : undefined;
    for await (const s of new mb.AudioSampleSink(track).samples(window.start, end)) {
      try {
        if (window.signal?.aborted) return null;
        meter ??= new LoudnessMeter(s.sampleRate, s.numberOfChannels);
        if (s.sampleRate !== meter.sampleRate || s.numberOfChannels !== meter.channelCount) {
          console.warn(
            `[video-prep] loudness NOT measured: the audio changed format mid-stream` +
              ` (${meter.sampleRate} Hz x${meter.channelCount} -> ${s.sampleRate} Hz x${s.numberOfChannels})`
          );
          return null;
        }
        if (planes.length === 0 || planes[0].length < s.numberOfFrames) {
          planes = Array.from(
            { length: meter.channelCount },
            () => new Float32Array(s.numberOfFrames)
          );
        }
        for (let c = 0; c < meter.channelCount; c++) {
          s.copyTo(planes[c], { planeIndex: c, format: 'f32-planar' });
        }
        meter.push(planes, s.numberOfFrames);
        frames += s.numberOfFrames;
      } finally {
        s.close();
      }
    }
  } catch (e) {
    console.warn('[video-prep] loudness NOT measured: the audio decoder failed', e);
    return null;
  }
  const result = meter?.result() ?? null;
  const seconds = meter ? frames / meter.sampleRate : 0;
  console.debug(
    `[video-prep] loudness: ` +
      (result
        ? `${result.integratedLufs.toFixed(1)} LUFS, sample peak ${result.samplePeakDbfs.toFixed(1)} dBFS`
        : 'none (silence, or under one 400 ms block)') +
      `, ${seconds.toFixed(1)} s measured in ${Math.round(performance.now() - started)} ms`
  );
  return result;
}

/** The codec string of AAC-LC, the one audio format the output carries. */
export const AAC_LC_CODEC_STRING = 'mp4a.40.2';

/** The facts the audio route is chosen on, all read from the source and the engine. */
export interface AudioRouteFacts {
  /** The source track's codec parameter string (`mp4a.40.2`, `opus`...), `null` with no track. */
  codecString: string | null;
  /** The member removed the sound. */
  removeAudio: boolean;
  /** An AAC-LC track's measured average bitrate in bits per second; `null` for any other track. */
  sourceBitrate: number | null;
  /** Whether this engine can encode AAC at the plan's settings; `null` when it was not asked. */
  canEncodeAac: boolean | null;
  /** The profile's AAC bitrate: the most a copied track may cost; defaults to {@link AUDIO_BITRATE}. */
  audioBitrate?: number;
  /**
   * The source's audio PACKETS leave holes (`packetHoles` - never this engine's decoder, which may
   * hide them). A copy would keep them as long samples in the output, which Chrome's decoder closes
   * again on playback: the sound after each one plays early. Only an encode fills them with silence.
   */
  hasHoles?: boolean;
}

/**
 * What happens to the source's audio track - a choice made on CAPABILITY and COST, never on the
 * browser's name, and not a fallback: both routes are primary paths, each where its facts hold.
 *
 * - `none` - there is none, or the member removed the sound;
 * - `copy` - it is ALREADY AAC-LC, the output's own audio format, AND either it costs no more than
 *   the {@link AUDIO_BITRATE} an encode would ask for, or this engine has no AAC encoder at all
 *   (Firefox's WebCodecs has none). Its packets go into the MP4 as they are, no generation lost;
 * - `encode` - any other codec (the Android recorder's Opus, HE-AAC, PCM...), or an AAC-LC track
 *   dearer than {@link AUDIO_BITRATE} on an engine that CAN encode AAC: re-encoding it gives the
 *   video the budget a 320 kb/s track would otherwise take from a long clip.
 */
export function chooseAudioRoute(facts: AudioRouteFacts): 'none' | 'copy' | 'encode' {
  const { codecString, removeAudio, sourceBitrate, canEncodeAac } = facts;
  const audioBitrate = facts.audioBitrate ?? AUDIO_BITRATE;
  if (codecString === null || removeAudio) return 'none';
  if (codecString.toLowerCase() !== AAC_LC_CODEC_STRING) return 'encode';
  if (facts.hasHoles && canEncodeAac === true) return 'encode';
  if (sourceBitrate !== null && sourceBitrate <= audioBitrate) return 'copy';
  return canEncodeAac === true ? 'encode' : 'copy';
}

/**
 * The conversion's audio options for a route: `discard` (the output carries no audio track), the
 * codec ALONE for a copy - a bitrate, a sample rate, a channel count or `forceTranscode` would each
 * make mediabunny re-encode a track the output can carry as is - or AAC at the plan's bitrate.
 */
export function audioConversionOptions(
  mb: typeof import('mediabunny'),
  route: 'none' | 'copy' | 'encode',
  audioBitrate: number = AUDIO_BITRATE,
  timeline: { holes: AudioHoleStep[]; start: number; end: number } = {
    holes: [],
    start: 0,
    end: Infinity,
  }
) {
  if (route === 'none') return { discard: true as const };
  if (route === 'copy') return { codec: 'aac' as const };
  const { holes, start, end } = timeline;
  // The conversion cut its window on the decoder's timeline, where a chunk sits EARLIER than it
  // belongs: a restored chunk can land past the window's end, and is cut there.
  const limit = end - start;
  return {
    codec: 'aac' as const,
    quality: new mb.Quality({ bitrate: audioBitrate }),
    forceTranscode: true,
    // Each decoded chunk moved back to where its packet says it belongs; the encoder fills the gap
    // this leaves with silence (mediabunny pads any gap of 64 samples or more).
    ...(holes.length > 0
      ? {
          process: (sample: import('mediabunny').AudioSample) => {
            const at = restoreAudioTimestamp(holes, sample.timestamp + start) - start;
            if (at >= limit) return null;
            const frames = Math.min(
              sample.numberOfFrames,
              Math.round((limit - at) * sample.sampleRate)
            );
            // Less than half a frame before the end: nothing left to encode (an empty AudioData is a
            // TypeError in WebCodecs).
            if (frames <= 0) return null;
            const moved = frames < sample.numberOfFrames ? sample.trim(0, frames) : sample.clone();
            moved.setTimestamp(at);
            return moved;
          },
        }
      : {}),
  };
}

/** The plan, as the log line prints it. */
function describePlan(plan: VideoEncodingPlan): string {
  return (
    `${plan.width}x${plan.height}, ${Math.round(plan.videoBitrate / 1000)} kb/s, ` +
    `${plan.frameRate} fps constant`
  );
}
