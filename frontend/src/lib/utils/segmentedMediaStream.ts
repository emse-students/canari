/**
 * PLAY WHILE DOWNLOADING: a segmented video fed to the `<video>` element segment by segment through
 * Media Source Extensions, each segment decrypted and verified just before it is appended.
 *
 * # When this path is taken, and why the decision is a FACT and never a try
 *
 * MSE only accepts a container it can append in pieces - WebM, or FRAGMENTED MP4 - and only with its
 * codecs named. An ordinary MP4 straight out of a phone's camera is neither fragmented nor described
 * by its `file.type` (`video/mp4`, no codecs), and appending one fails half-way. Learning that by
 * appending would be learning by failing what a fact could have told us. So the stream is chosen
 * only when ALL of these are already known before a byte is fetched ({@link chooseSegmentedPlayback}):
 *
 * - the ref is segmented (`encoding: 'segmented-v1'`) - a single-block blob cannot be played early
 *   whatever the player;
 * - its `mimeType` NAMES ITS CODECS (`video/webm;codecs=vp9,opus`, `video/mp4;codecs=avc1...`). Only a
 *   recorder writes that - `MediaRecorder.mimeType`, which R3's capture will put in the ref - and a
 *   recorder's output is appendable by construction. A picked file never carries it;
 * - the engine has `MediaSource` (Chrome, Firefox, desktop Safari, the Android WebView) or
 *   `ManagedMediaSource` (Safari 17.1+, the only one an iPhone has), and it says it can play that
 *   exact type.
 *
 * Anything else takes the whole-blob path (`mediaBlobCache`), which reads a segmented blob too - it
 * just cannot start before the end. Neither is a fallback of the other: each is the primary path for
 * the refs it is chosen for, and the choice is logged.
 *
 * # A PACED stream fetches what its element is about to play, and no more
 *
 * A feed card used to fetch EVERY segment of every reel it came near, kept them, and never stopped
 * when the card left the screen: ten reels of 28-35 MB scrolled past were ~300 MB of mobile data
 * (reels audit, 2026-10-11). A paced stream ({@link StreamPacing}) fetches the HEAD - the first
 * segments, which is what a first frame needs (2 of 20 on both phones, 2026-10-01) - and then only
 * while its attached element ({@link SegmentedStreamHandle.attach}) is PLAYING and holds less than
 * `aheadSeconds` past its playhead. A paused element - off screen (`playWhileVisible`), a viewer open
 * over it, an autoplay refused - asks for nothing. The demand is read from the element's own state
 * (`paused`, `buffered`, `currentTime`), the fact that says what it will play next, never from a
 * clock. Leaving the viewport band is the owner's to act on: it closes the stream, which aborts the
 * segment in flight (`PostMedia`, `deferred`).
 *
 * The full-screen viewer is a FORK of the card's stream ({@link SegmentedStreamHandle.fork}): its
 * own MediaSource and element, the same segment feed, paced by {@link VIEWER_STREAM_PACING}. It
 * plays as soon as its head is appended and never waits for the whole file; a segment is fetched
 * once however many elements read it. An UNPACED stream (the live viewer's replay, a gallery
 * cell) fetches the whole file as fast as it comes, and {@link SegmentedStreamHandle.fetchAll}
 * turns a paced one into it.
 *
 * # A link slower than the media stops ONCE, not once per segment
 *
 * Appending each segment as it lands lets the engine resume on it, play its few seconds and starve
 * again - 29 stalls on the owner's link (slow-link chantier, gap 6). So when the measured link is
 * slower than the media ({@link linkIsSlow}, with hysteresis) and the element has fired `waiting`,
 * the stream keeps fetching but holds the segments back until the rest can play through
 * ({@link holdTargetSeconds}), then appends them in one go. Nothing of it is shown (owner,
 * 2026-11-11): the element just waits, as it would for any slow byte. The link is measured in `httpRangeSource`, after the request
 * gate granted the slot. Mechanism and numbers: `docs/wiki/frontend/modules/video-player.md`.
 *
 * # Seeking, and what is NOT here yet
 *
 * - A SEEK AHEAD of the download of a fragmented MP4 is served from the fragment holding its target
 *   (the file's `mfra`, read once from its last segments: `readMp4SeekIndex`): the fetch loop jumps
 *   there, the parser is reset (`SourceBuffer.abort()`) and the segment is appended from the
 *   fragment's `moof`. The segments skipped are a GAP: a seek back into it jumps again, and only the
 *   whole copy (`fetchAll`) pays for it. A WebM, or an MP4 with no readable index, has none: a seek
 *   ahead there still waits for the download.
 * - A closed stream re-fetches its head when it is opened again: the segments it had are not kept
 *   anywhere but the element it fed, which closing released - unless the reel viewer's look-ahead
 *   still holds that head (`mediaHeadStore.ts`), which the feed then joins.
 * - A range the ENGINE EVICTS from the buffer is not fetched again: segments go in once, in order. A
 *   `ManagedMediaSource` (iPhone) may evict under memory pressure and stall there - the pacing
 *   honours its `streaming` flag, and an evicted range is re-fetched only by a seek INTO it, through the
 *   index above (an indexed stream has no floor, {@link streamSeekFloor}). Without an index a seek
 *   before the cut is CLAMPED to what is still buffered (`VideoPlayer.seekTo`) rather than left to
 *   stall. Not observed on a device.
 * - Nothing is trimmed BEHIND the playhead: a feed video LOOPS from its own buffer, which trimming
 *   would break (the loop would need a re-fetch), so the engine's own buffer quota and eviction
 *   bound it.
 */

import { SEGMENTED_MEDIA_ENCODING, SEGMENTED_MEDIA_SEGMENT_BYTES } from '$lib/mediaSegmented';
import type { MediaRef } from '$lib/media';
import { httpRangeSource, openSegmentedMedia } from './segmentedMediaReader';
import {
  isMp4Type,
  readMp4SeekIndex,
  readMp4TailDuration,
  seekOffsetFor,
  writeMvhdDuration,
  type Mp4SeekIndex,
} from './mp4Duration';
import { LinkRateMeter, sessionLinkRate } from './linkRate';
import { headedRangeSource, joinMediaHead } from './mediaHeadStore';
import { GateRank } from './requestGate';

/** The constructor MSE offers on this engine: the standard one, or Safari's managed one. */
export type MediaSourceConstructor = {
  new (): MediaSource;
  isTypeSupported(type: string): boolean;
};

/** How a ref will be played, and the reason - logged, so a choice is never invisible. */
export type SegmentedPlayback =
  | { kind: 'stream'; MediaSourceCtor: MediaSourceConstructor; managed: boolean }
  | {
      kind: 'blob';
      reason: 'single-block' | 'not-av' | 'no-codecs' | 'no-media-source' | 'type-unsupported';
    };

/** The globals this choice reads - injected by the tests. */
export interface PlaybackEnvironment {
  MediaSource?: MediaSourceConstructor;
  ManagedMediaSource?: MediaSourceConstructor;
}

/**
 * Decides, from facts alone, whether `ref` streams through MSE or is read whole.
 *
 * @param ref The media to play.
 * @param env The engine's globals (defaults to `globalThis`).
 */
export function chooseSegmentedPlayback(
  ref: Pick<MediaRef, 'encoding' | 'type' | 'mimeType'>,
  env: PlaybackEnvironment = globalThis as unknown as PlaybackEnvironment
): SegmentedPlayback {
  if (ref.encoding !== SEGMENTED_MEDIA_ENCODING) return { kind: 'blob', reason: 'single-block' };
  if (ref.type !== 'video' && ref.type !== 'audio') return { kind: 'blob', reason: 'not-av' };
  if (!/;\s*codecs\s*=/i.test(ref.mimeType)) return { kind: 'blob', reason: 'no-codecs' };
  const managed = !env.MediaSource && !!env.ManagedMediaSource;
  const ctor = env.MediaSource ?? env.ManagedMediaSource;
  if (!ctor) return { kind: 'blob', reason: 'no-media-source' };
  if (!ctor.isTypeSupported(ref.mimeType)) return { kind: 'blob', reason: 'type-unsupported' };
  return { kind: 'stream', MediaSourceCtor: ctor, managed };
}

/** How far a PACED stream runs ahead of its element - see the file's header. */
export interface StreamPacing {
  /** Segments fetched whatever the element does: what a first frame needs. */
  headSegments: number;
  /** While the element plays, segments are fetched until this much is buffered past its playhead. */
  aheadSeconds: number;
  /**
   * Read an undeclared clip's length from its LAST segment(s) once `aheadSeconds` are buffered past
   * the playhead, in the gate's background lane, and give it to the source
   * ({@link readMp4TailDuration}) - for a consumer that draws a seek line (the viewer). Costs one or
   * two segments fetched out of order, which the in-order fetch then takes from the feed: a feed
   * card, which draws no line, does not pay it.
   */
  readsLength?: boolean;
}

/**
 * A feed card's pacing: two segments (2 MiB) of head - the first frame came with 2 of 20 on both
 * phones (2026-10-01) - and 10 s ahead while it plays, ~3 MB at the reel's 2.5 Mb/s.
 */
export const FEED_STREAM_PACING: StreamPacing = { headSegments: 2, aheadSeconds: 10 };

/**
 * THE LINK IS CALLED SLOW below this share of the media's rate: `link / media < 1` - it delivers
 * less than a second of media per second played, so playing as bytes land can only stall.
 */
export const SLOW_LINK_BELOW = 1;

/**
 * ...and FAST AGAIN only once `link / media` reaches this: the HYSTERESIS that keeps a rate
 * hovering around 1 from flipping the stream between holding and not holding on every sample.
 */
export const FAST_LINK_FROM = 1.15;

/** Margin on the hold's target: a measured rate is an average, and the link wobbles around it. */
export const HOLD_SAFETY = 1.1;

/** The most a slow link's stream holds ahead of its playhead, in seconds - the viewer's own bound. */
export const SLOW_AHEAD_MAX_SECONDS = 30;

/**
 * The same bound in bytes of media. A hold appends all of it in one go, so it is kept small; the
 * engine's own quota is NOT measured here - an append it refuses goes through
 * `appendSegmentEvicting`, which trims what was played and tries once more.
 */
export const SLOW_AHEAD_MAX_BYTES = 6 * 1024 * 1024;

/**
 * Whether the link is slow now, from `link / media` and what it was called before
 * ({@link SLOW_LINK_BELOW}, {@link FAST_LINK_FROM}). An unknown ratio keeps the last answer.
 */
export function linkIsSlow(ratio: number | null, wasSlow: boolean): boolean {
  if (ratio === null) return wasSlow;
  return wasSlow ? ratio < FAST_LINK_FROM : ratio < SLOW_LINK_BELOW;
}

/**
 * How far ahead a slow link's stream fetches and holds: the smaller of
 * {@link SLOW_AHEAD_MAX_SECONDS} and {@link SLOW_AHEAD_MAX_BYTES} of media, never below the
 * pacing's own `baseSeconds`.
 */
export function slowAheadCapSeconds(baseSeconds: number, mediaBytesPerSecond: number): number {
  return Math.max(
    baseSeconds,
    Math.min(SLOW_AHEAD_MAX_SECONDS, SLOW_AHEAD_MAX_BYTES / mediaBytesPerSecond)
  );
}

/**
 * HOW MUCH MUST BE BUFFERED BEFORE A STARVED ELEMENT IS GIVEN ITS BYTES BACK, so it then plays to
 * the end without stopping again (slow-link chantier, gap 6: a reel at ~318 KB/s on a ~262 KB/s link
 * stopped 29 times).
 *
 * With `B` seconds buffered, `U` bytes still to fetch, a link at `l` and a media at `m` bytes per
 * second, the buffer never runs dry iff `B >= (U / m) x (m / l - 1)`. Written with the remaining
 * playing time `R = B + U / m` it is the chantier's rule, `B >= R x (1 - l / m)`: the same bound,
 * read without the element's `duration`. A link at or above the media's rate needs nothing. Taken
 * with {@link HOLD_SAFETY}, and never above `capSeconds` - a long video on a very slow link holds
 * again later rather than buffering past the engine's quota.
 */
export function holdTargetSeconds(input: {
  unfetchedBytes: number;
  linkBytesPerSecond: number;
  mediaBytesPerSecond: number;
  capSeconds: number;
}): number {
  const { unfetchedBytes: u, linkBytesPerSecond: l, mediaBytesPerSecond: m, capSeconds } = input;
  if (l >= m || u <= 0) return 0;
  return Math.min(capSeconds, (u / m) * (m / l - 1) * HOLD_SAFETY);
}

/** What a paced stream reads of its element - an `HTMLMediaElement`, or a test's stand-in. */
export type PacingElement = Pick<
  HTMLMediaElement,
  'paused' | 'currentTime' | 'buffered' | 'addEventListener' | 'removeEventListener'
>;

/** The element events after which its demand may have changed. */
const DEMAND_EVENTS = [
  'play',
  'playing',
  'pause',
  'waiting',
  'timeupdate',
  'seeking',
  'progress',
] as const;

/** A stream attached to one element. */
export interface SegmentedStreamHandle {
  /** The `src` for ONE media element - an MSE URL cannot be shared between two. */
  url: string;
  /**
   * The whole plaintext once every segment has been appended, so the lightbox and the download
   * reuse what was already decrypted instead of fetching it a second time. Rejects with the
   * reader's typed error (`SegmentedMediaError`, `MediaPurgedError`, `MediaRangeUnsupportedError`,
   * `MediaUnreachableError`). THE CONSUMER LOGS THAT REJECTION, by cause (`logMediaFailure`): the
   * stream says nothing of its own, so one failure is one line. A paced stream resolves it only once its element has asked for the last segment, or
   * {@link fetchAll} was called - a card scrolled past never does, and never builds the copy.
   */
  done: Promise<Blob>;
  /**
   * Names the element a PACED stream reads its demand from. Returns the detach. An unpaced stream
   * ignores it.
   */
  attach(element: PacingElement): () => void;
  /** Lifts the pacing: every remaining segment is fetched. Idempotent. */
  fetchAll(): void;
  /**
   * A second stream over the SAME segments, for a second element (the full-screen viewer): its own
   * URL, paced by {@link VIEWER_STREAM_PACING}. A segment the first stream already fetched is
   * taken from the shared feed, and one the fork fetches is the first stream's too - the file is
   * never downloaded twice, and the viewer starts as soon as ITS head is appended. Closing the fork
   * stops only the fork; closing the original stops both. A fork is not forked again.
   */
  fork(): SegmentedStreamHandle;
  /** Stops fetching - the segment in flight included - and releases the URL. Safe to call twice. */
  close(): void;
}

/**
 * How far one stream has got: what the in-app log's one line per reel view reads when the view ends
 * (`reels/reelViewOutcome.ts`), so a reel that never showed a frame names where its bytes stopped.
 * Mutated in place by the stream, never by a reader.
 */
export interface StreamProgress {
  /** The segment count the file's header announced - `null` until that header has been read. */
  segmentCount: number | null;
  /** Segments verified and appended to the element's buffer. */
  appended: number;
  /** Plaintext bytes appended. */
  bytes: number;
  /**
   * Where the stream CUT its own buffer to take a segment (`appendSegmentEvicting`), in seconds -
   * `0` while nothing was cut. Segments go in once and in order, so nothing before this point will
   * ever be buffered again: a seek there would wait for ever ({@link streamSeekFloor}).
   */
  trimmedBefore: number;
  /**
   * The stream can read any fragment of the file by its time (the `mfra` index was read): a seek is
   * served from the fragment holding it, so no time is out of reach ({@link streamSeekFloor}).
   */
  indexedSeek: boolean;
}

/**
 * THE EARLIEST TIME A STREAMED ELEMENT CAN STILL BE SOUGHT TO. A declared duration makes the
 * engine's `seekable` range the whole clip, but a stream appends each segment once and never goes
 * back: what its own trim removed ({@link StreamProgress.trimmedBefore}) or the engine evicted
 * (Safari's `ManagedMediaSource` under pressure, Chromium's quota) is gone, and a seek before it
 * stalls with no byte coming. The floor is the later of the stream's cut and the start of what the
 * element still buffers.
 *
 * @param progress The stream's progress ({@link streamProgressOf}); `undefined` for a whole file.
 * @param buffered The element's `buffered` ranges.
 */
export function streamSeekFloor(
  progress: Pick<StreamProgress, 'trimmedBefore' | 'indexedSeek'> | undefined,
  buffered: Pick<TimeRanges, 'length' | 'start'>
): number {
  // An indexed stream fetches the fragment of any time it is asked for: nothing is out of reach.
  if (progress?.indexedSeek) return 0;
  const cut = progress?.trimmedBefore ?? 0;
  const head = buffered.length > 0 ? buffered.start(0) : 0;
  return Math.max(cut, head);
}

/** Every open stream's progress, by its MSE URL - the one name the element and its owner share. */
const progressByUrl = new Map<string, StreamProgress>();

/**
 * The live progress of the open stream whose URL is `url`, or `undefined` when no stream owns that
 * URL (a whole blob, or a stream already closed). The object is the stream's own: a caller that
 * keeps it reads the last state reached even after the stream closes.
 */
export function streamProgressOf(url: string): StreamProgress | undefined {
  return progressByUrl.get(url);
}

/** Resolves on the buffer's next `updateend`, rejects on its `error`. */
function appendSegment(buffer: SourceBuffer, bytes: ArrayBuffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const onEnd = () => {
      buffer.removeEventListener('error', onError);
      resolve();
    };
    const onError = () => {
      buffer.removeEventListener('updateend', onEnd);
      reject(new Error('SourceBuffer refused an appended segment'));
    };
    buffer.addEventListener('updateend', onEnd, { once: true });
    buffer.addEventListener('error', onError, { once: true });
    buffer.appendBuffer(bytes);
  });
}

/** Seconds kept behind the playhead when a full buffer is trimmed to take the next segment. */
const QUOTA_KEEP_BEHIND_SECONDS = 10;

/** Waits for a `SourceBuffer` to finish what it is doing (`remove` is asynchronous). */
function settled(buffer: SourceBuffer): Promise<void> {
  if (!buffer.updating) return Promise.resolve();
  return new Promise((resolve) =>
    buffer.addEventListener('updateend', () => resolve(), { once: true })
  );
}

/**
 * Appends a segment; when the engine's buffer is full (`QuotaExceededError`: nothing evicts behind
 * the playhead on a long video, and the card and the viewer each hold a buffer) the already-played
 * part is removed and the append retried ONCE. The whole file is built from the segment Blobs, never
 * from this buffer, so trimming costs only a seek back into the removed part - which beats a
 * `decode` error that ends the video.
 */
async function appendSegmentEvicting(
  buffer: SourceBuffer,
  bytes: ArrayBuffer,
  element: () => PacingElement | null,
  mediaId: string,
  progress: StreamProgress
): Promise<void> {
  try {
    await appendSegment(buffer, bytes);
  } catch (err) {
    const el = element();
    const isQuota = err instanceof DOMException && err.name === 'QuotaExceededError';
    const cut = (el?.currentTime ?? 0) - QUOTA_KEEP_BEHIND_SECONDS;
    if (!isQuota || !el || cut <= 0) throw err;
    console.warn(`[media-seg] stream ${mediaId}: buffer full, trimming before ${cut.toFixed(1)} s`);
    // Said BEFORE the removal: a seek decided meanwhile must already see the floor.
    progress.trimmedBefore = Math.max(progress.trimmedBefore, cut);
    await settled(buffer);
    buffer.remove(0, cut);
    await settled(buffer);
    await appendSegment(buffer, bytes);
  }
}

/**
 * Whether `seconds` lies in what the element buffers. A stream appends each segment once, so a time
 * outside every range is either ahead (fetched in order, at the cost of every segment before it) or
 * behind a cut (never again) - a hand-over seek is only free inside one.
 */
export function isTimeBuffered(
  buffered: Pick<TimeRanges, 'length' | 'start' | 'end'>,
  seconds: number
): boolean {
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= seconds && seconds <= buffered.end(i)) return true;
  }
  return false;
}

/** Seconds buffered past the element's playhead - 0 when the playhead is in no buffered range. */
export function bufferedAhead(element: Pick<PacingElement, 'currentTime' | 'buffered'>): number {
  const t = element.currentTime;
  const ranges = element.buffered;
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= t && t <= ranges.end(i)) return ranges.end(i) - t;
  }
  return 0;
}

/**
 * The viewer's pacing: the head, then 30 s ahead while it plays. Longer than a feed card's - the
 * reader chose this video and watches it full screen - yet still bounded, so a 33 MB video left
 * after ten seconds is not fetched whole.
 */
export const VIEWER_STREAM_PACING: StreamPacing = {
  headSegments: 2,
  aheadSeconds: 30,
  readsLength: true,
};

/**
 * The segments of ONE media, fetched at most once whoever asks. Every consumer of the stream - the
 * inline element, a viewer forked from it - reads through this, so a second element never means a
 * second download: a segment already in is a `Blob` in the engine's store (which spills to disk),
 * and the next consumer simply takes it.
 */
interface SegmentFeed {
  /** How many segments the media has - opens the reader on first use. */
  count(): Promise<number>;
  /**
   * Segment `index`, fetched and verified the first time it is asked for.
   *
   * @param behind Asked OUT OF ORDER, behind what plays (a stream's tail): fetched in the gate's
   *   `background` lane, and cancelled on the wire when `behind.signal` aborts while nobody else
   *   holds it. An in-order ask of the same segment raises it to the foreground and holds it for
   *   good, so a viewer closing never cancels bytes the card's own loop waits for.
   */
  segment(index: number, behind?: { signal: AbortSignal }): Promise<Blob>;
  /**
   * What this media's ranged reads achieved, bytes per second, smoothed over the last ones - `null`
   * before one has been measured. Measured inside the read, after the request gate granted its slot
   * (`httpRangeSource`), so neither the queue nor a segment a second consumer finds already in the
   * feed counts as the link.
   */
  linkBytesPerSecond(): number | null;
}

/**
 * A feed over `ref`; every read is aborted with `signal` (the root stream's close).
 *
 * A HEAD FETCHED AHEAD IS JOINED, NEVER FETCHED AGAIN (owner, 2026-11-11): when the reel viewer's
 * look-ahead holds this media's first bytes (`mediaHeadStore.ts`), the feed takes its own hold on
 * them and its reads inside them are answered from memory - the bytes in flight included - so the
 * stream's first segments cost no second request. The hold is given back with the root's close.
 */
function createSegmentFeed(
  ref: MediaRef,
  baseUrl: string,
  signal: AbortSignal,
  clock: () => number
): SegmentFeed {
  const meter = new LinkRateMeter();
  const observe = (bytes: number, seconds: number) => {
    meter.observe(bytes, seconds);
    sessionLinkRate.observe(bytes, seconds);
  };
  const network = httpRangeSource(baseUrl, ref.mediaId, observe, clock);
  const head = joinMediaHead(ref.mediaId);
  if (head) {
    console.debug(`[media-seg] stream ${ref.mediaId}: joins the head fetched ahead`);
    signal.addEventListener('abort', () => head.release(), { once: true });
  }
  const source = head ? headedRangeSource(head, network) : network;
  let reader: ReturnType<typeof openSegmentedMedia> | null = null;
  // A FAILURE IS NOT MEMOISED: a transient range error on the card's read must not be handed to the
  // viewer forever - the next consumer asks again (a closed root rejects them all anyway).
  const open = () => {
    if (!reader) {
      const opening = openSegmentedMedia(source, ref.key, ref.iv, signal);
      reader = opening;
      opening.catch(() => {
        if (reader === opening) reader = null;
      });
    }
    return reader;
  };
  /**
   * One segment's fetch. `background` while only out-of-order askers wait for it (their count in
   * `holders`, its cancel in `abort`); `held` once an in-order ask joined, which nothing cancels but
   * the root's close.
   */
  interface Entry {
    blob: Promise<Blob>;
    abort: AbortController;
    rank: GateRank | null;
    held: boolean;
    holders: number;
    settled: boolean;
  }
  const segments = new Map<number, Entry>();

  /** Starts segment `index`'s fetch; `rank` is the background rank of an out-of-order ask. */
  function start(index: number, rank: GateRank | null): Entry {
    const abort = new AbortController();
    const stop = () => abort.abort(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    // Each segment is kept as a BLOB, never as the `ArrayBuffer` it was decrypted into: the buffer
    // is dropped once read, and what the final file needs sits in the engine's blob store instead
    // of the JS heap, beside the MSE buffer.
    const blob = open().then(
      async (r) => new Blob([await r.readSegment(index, abort.signal, rank ?? undefined)])
    );
    const entry: Entry = { blob, abort, rank, held: !rank, holders: 0, settled: false };
    segments.set(index, entry);
    const settle = () => {
      entry.settled = true;
      signal.removeEventListener('abort', stop);
    };
    blob.then(settle, () => {
      settle();
      if (segments.get(index) === entry) segments.delete(index);
    });
    return entry;
  }

  return {
    count: async () => (await open()).segmentCount,
    segment(index, behind) {
      let entry = segments.get(index);
      if (!behind) {
        if (!entry) return start(index, null).blob;
        if (!entry.held) {
          entry.held = true;
          entry.rank?.promote();
        }
        return entry.blob;
      }
      entry ??= start(index, new GateRank('background'));
      if (entry.held || entry.settled) return entry.blob;
      const asked = entry;
      asked.holders += 1;
      behind.signal.addEventListener(
        'abort',
        () => {
          asked.holders -= 1;
          if (asked.holders > 0 || asked.held || asked.settled) return;
          console.debug(
            `[media-seg] stream ${ref.mediaId}: segment ${index} read behind playback - cancelled`
          );
          asked.abort.abort(new DOMException('read behind playback cancelled', 'AbortError'));
        },
        { once: true }
      );
      return asked.blob;
    },
    linkBytesPerSecond: () => meter.bytesPerSecond,
  };
}

/**
 * Opens `ref` as a stream: the URL is usable at once, and segments are fetched, verified and
 * appended in order while it plays.
 *
 * @param ref      A ref {@link chooseSegmentedPlayback} chose `stream` for.
 * @param baseUrl  The media service's base URL.
 * @param playback That choice, carrying the constructor to use.
 * @param pacing   Fetch only what the attached element is about to play ({@link StreamPacing});
 *   absent, the whole file is fetched as fast as it comes.
 * @param clock    Milliseconds, for measuring the link; a test's stand-in drives it.
 */
export function openSegmentedStream(
  ref: MediaRef,
  baseUrl: string,
  playback: Extract<SegmentedPlayback, { kind: 'stream' }>,
  pacing?: StreamPacing,
  clock: () => number = () => performance.now()
): SegmentedStreamHandle {
  const rootAbort = new AbortController();
  const feed = createSegmentFeed(ref, baseUrl, rootAbort.signal, clock);
  return openConsumer(ref, feed, playback, pacing, rootAbort, 'stream');
}

/**
 * THE STREAM KNOWS HOW LONG IT LASTS BEFORE ITS FIRST BYTE (owner, 2026-11-10: "on ne peut plus
 * avancer dans les videos"). A file written before its writer declared its length (`mp4Duration.ts`)
 * gives the MSE parser an init segment with no duration, so the element reads `Infinity` until the
 * LAST segment is appended - which a paced stream never does - and its `seekable` range ends at what
 * is buffered: the scrubber has nothing to map onto, a resume is clamped to the buffered head. The
 * sender's DECLARED length (`MediaRef.durationMs`: a conversation's video, a reel's post) is set on
 * the source as soon as it opens, before any buffer exists - the one moment the spec allows it with
 * nothing to truncate. Undeclared, the file's own header answers (every upload since the fix).
 */
function declareStreamDuration(
  source: MediaSource,
  ref: MediaRef,
  label: string,
  closed: boolean
): void {
  const ms = ref.durationMs;
  if (!ms || ms <= 0) return;
  // A stream closed before its source opened (a card scrolled past at once) has nothing to declare:
  // the ordinary close, not a refusal worth a warning.
  if (closed || source.readyState !== 'open') return;
  try {
    source.duration = ms / 1000;
    console.debug(`[media-seg] ${label} ${ref.mediaId}: declared duration ${ms} ms`);
  } catch (e) {
    // Only an engine that broke the spec (an open source with no buffer) lands here: said, loudly.
    console.warn(`[media-seg] ${label} ${ref.mediaId}: the declared duration was refused`, e);
  }
}

/**
 * The whole file the segments make, its movie duration declared when it was not (`mp4Duration.ts`).
 * ONLY THE HEAD IS COPIED: the segments stay the engine's `Blob`s (spilled to disk), and the first
 * one - the `moov` is in it - is read, patched in a copy and put in front. Reading every segment
 * back into one `Uint8Array` held 2-3x a 35 MB reel in the JS heap on the Mi 9T (review of #3311).
 *
 * @param seconds How long the stream played to its end: the source's `duration` after
 *   `endOfStream`, or the sender's declared length.
 */
async function wholeFile(ref: MediaRef, parts: Blob[], seconds: number): Promise<Blob> {
  if (ref.type !== 'video' || !isMp4Type(ref.mimeType) || parts.length === 0) {
    return new Blob(parts, { type: ref.mimeType });
  }
  const patched = writeMvhdDuration(new Uint8Array(await parts[0].arrayBuffer()), seconds);
  if (!patched) return new Blob(parts, { type: ref.mimeType });
  console.info(
    `[media-seg] ${ref.mediaId}: undeclared movie duration - ${seconds.toFixed(2)} s written into its head`
  );
  return new Blob([patched, ...parts.slice(1)], { type: ref.mimeType });
}

/** How many segments, at most, the length is read from at the end of a file (`readTail`). */
const TAIL_SEGMENTS_MAX = 3;

/**
 * A seek jumps to its fragment only when that skips at least this many segments: reading the index
 * costs up to {@link TAIL_SEGMENTS_MAX} segments once, so a target nearer than that is reached in
 * order for no more.
 */
const JUMP_MIN_SKIP_SEGMENTS = TAIL_SEGMENTS_MAX;

/** What a fetch races a jump against: the jump won. */
const JUMPED = Symbol('jumped');

/** What a parser of a file's head and tail answers ({@link readTail}). */
type TailParse<T> = (
  head: Uint8Array,
  tail: Uint8Array,
  tailStart: number,
  fileBytes: number
) =>
  | { kind: 'found'; value: T }
  | { kind: 'earlier'; from: number }
  | { kind: 'unreadable'; why: string };

/**
 * READS WHAT A FILE KEEPS AT ITS END, FROM ITS HEAD AND ITS LAST SEGMENTS: the segments come through
 * the feed, so the in-order fetch later takes them from memory - nothing is downloaded twice. Reaches
 * back one segment at a time while the parser says its box starts earlier, up to
 * {@link TAIL_SEGMENTS_MAX}. A read BEHIND PLAYBACK (`behind`) goes through the gate's background
 * lane and is cancelled when `signal` aborts; a read the reader is waiting for (a seek's index) does
 * not.
 *
 * @returns What `parse` found and the segment size, or why nothing could be read.
 */
async function readTail<T>(
  feed: SegmentFeed,
  count: number,
  signal: AbortSignal,
  behind: boolean,
  parse: TailParse<T>
): Promise<{ value: T; segmentBytes: number } | { why: string }> {
  // Segment 0 is the head, already appended by the in-order loop: taken from the feed.
  const head = new Uint8Array(await (await feed.segment(0)).arrayBuffer());
  // Every segment but the last holds exactly the first one's size (`mediaSegmented.ts`).
  const segmentBytes = head.byteLength;
  const parts: Blob[] = [];
  let fileBytes = 0;
  for (let first = count - 1; first >= Math.max(1, count - TAIL_SEGMENTS_MAX); first--) {
    parts.unshift(await feed.segment(first, behind ? { signal } : undefined));
    if (first === count - 1) fileBytes = first * segmentBytes + parts[0].size;
    const tail = new Uint8Array(await new Blob(parts).arrayBuffer());
    const reading = parse(head, tail, first * segmentBytes, fileBytes);
    if (reading.kind === 'found') return { value: reading.value, segmentBytes };
    if (reading.kind === 'unreadable') return { why: reading.why };
  }
  return { why: `the last fragment starts more than ${TAIL_SEGMENTS_MAX} segments from the end` };
}

/**
 * THE LENGTH OF AN UNDECLARED CLIP, READ FROM ITS HEAD AND ITS LAST SEGMENTS (owner, 2026-11-11: a
 * CanaReel streamed by segments drew no seek line - its engine read `Infinity` until the last
 * segment, which a paced viewer may never fetch). Every tail segment is read BEHIND PLAYBACK.
 *
 * @returns The seconds, or why they could not be read.
 */
async function readTailSeconds(
  feed: SegmentFeed,
  count: number,
  signal: AbortSignal
): Promise<{ seconds: number } | { why: string }> {
  const read = await readTail(feed, count, signal, true, (head, tail, from, fileBytes) => {
    const reading = readMp4TailDuration(head, tail, from, fileBytes);
    return reading.kind === 'seconds' ? { kind: 'found', value: reading.seconds } : reading;
  });
  return 'why' in read ? read : { seconds: read.value };
}

/**
 * THE TIME-TO-BYTE INDEX OF A STREAMED MP4 (its `mfra`), read from the file's last segments for a
 * seek ahead of the download. Read in the foreground: the reader is waiting for it.
 */
async function readSeekIndex(
  feed: SegmentFeed,
  count: number,
  signal: AbortSignal
): Promise<{ index: Mp4SeekIndex; segmentBytes: number } | { why: string }> {
  const read = await readTail(feed, count, signal, false, (head, tail, from) => {
    const reading = readMp4SeekIndex(head, tail, from);
    return reading.kind === 'index' ? { kind: 'found', value: reading.index } : reading;
  });
  return 'why' in read ? read : { index: read.value, segmentBytes: read.segmentBytes };
}

/** How long a finished stream lasts: what the engine measured, else what the sender declared. */
function playedSeconds(source: MediaSource, ref: MediaRef): number {
  if (Number.isFinite(source.duration) && source.duration > 0) return source.duration;
  return ref.durationMs && ref.durationMs > 0 ? ref.durationMs / 1000 : 0;
}

/**
 * One MSE consumer of a feed: its own `MediaSource`, URL and pacing. The root consumer owns the
 * feed's abort; a fork's close stops only itself.
 */
function openConsumer(
  ref: MediaRef,
  feed: SegmentFeed,
  playback: Extract<SegmentedPlayback, { kind: 'stream' }>,
  pacing: StreamPacing | undefined,
  rootAbort: AbortController,
  label: 'stream' | 'viewer'
): SegmentedStreamHandle {
  console.debug(
    `[media-seg] ${label} ${ref.mediaId} (${ref.mimeType}) through ${playback.managed ? 'ManagedMediaSource' : 'MediaSource'}${pacing ? `, paced (${pacing.headSegments} head, ${pacing.aheadSeconds} s ahead)` : ''}`
  );
  // The root's close reaches every consumer; a fork's close stops only itself.
  const abort = label === 'stream' ? rootAbort : new AbortController();
  if (label === 'viewer') {
    rootAbort.signal.addEventListener('abort', () => abort.abort(), { once: true });
  }
  const source = new playback.MediaSourceCtor();
  const url = URL.createObjectURL(source);
  const progress: StreamProgress = {
    segmentCount: null,
    appended: 0,
    bytes: 0,
    trimmedBefore: 0,
    indexedSeek: false,
  };
  progressByUrl.set(url, progress);
  let closed = false;
  let paced = !!pacing;
  let element: PacingElement | null = null;
  /** The element fired `waiting` and has not played since: it stalls, and a slow link holds it. */
  let starved = false;
  /** The link's last verdict ({@link linkIsSlow}), kept for the hysteresis. */
  let slow = false;
  /** Every segment is fetched: nothing a hold could still wait for (set after the fetch loop). */
  let fetchedAll = false;
  /** A hold is on: said once in the log when it starts, once when it ends. */
  let holding = false;
  /**
   * Segments fetched and not appended yet, in order: what a hold keeps from a starved element so it
   * plays once, to the end, instead of a second at a time.
   */
  const held: Blob[] = [];
  /** The segment index of each held blob, so a jump that drops them can un-count them. */
  const heldIndex: number[] = [];
  let heldBytes = 0;
  /** Every append, in order, whoever releases it - the fetch loop or an element's event. */
  let appendChain: Promise<void> = Promise.resolve();
  let buffer: SourceBuffer | null = null;
  /** The next segment the fetch loop takes: moved by a seek ahead of the download. */
  let cursor = 0;
  /** Bumped by every jump: a fetch that started before one belongs to a stale position. */
  let epoch = 0;
  /** A jump decided and not yet applied: the segment to read from, and the bytes of it to skip. */
  let jump: { index: number; skip: number } | null = null;
  /** The jump's first segment is appended from this byte: where the target fragment's `moof` is. */
  let skipAt: { index: number; bytes: number } | null = null;
  /** Segments the loop took from the feed: those missing are a gap a jump left behind. */
  const fetched = new Set<number>();
  /** A jump happened: bytes appended no longer say how much of the file is behind the playhead. */
  let jumped = false;
  /**
   * A seek may jump to its fragment: a paced MP4 video, whose `mfra` is read once on the first seek
   * out of the buffer. Turned off when that index cannot be read (said once).
   */
  let jumpable = !!pacing && ref.type === 'video' && isMp4Type(ref.mimeType);
  let seekIndexRead: Promise<{ index: Mp4SeekIndex; segmentBytes: number } | null> | null = null;
  /** The latest `seeking` event's number: an older one gives way to it. */
  let seekSeq = 0;
  /**
   * A seek out of the buffer is being planned (the index is read, the target segment chosen): the
   * in-order fetch waits, so no segment is started that the jump is about to make useless.
   */
  let planning = false;
  /** Wakes a loop waiting on a segment, so a jump does not wait for that fetch. */
  const jumpWaiters = new Set<() => void>();
  /** Wakes a fetch loop waiting for demand; replaced on every wait. */
  let wake: (() => void) | null = null;
  const poke = () => wake?.();
  // A close wakes a waiting loop, which then sees the abort and stops.
  abort.signal.addEventListener('abort', poke, { once: true });
  if (playback.managed) {
    source.addEventListener('startstreaming', poke);
    source.addEventListener('endstreaming', poke);
  }

  /**
   * Safari's `ManagedMediaSource` says itself when it wants bytes: `streaming` is false between its
   * `endstreaming` and `startstreaming` events (memory pressure, a hidden page), and a paced stream
   * honours it on top of its element's demand. A standard `MediaSource` has no such property.
   */
  const managedSource = source as MediaSource & { streaming?: boolean };

  /** Whether segment `index` may be fetched now. */
  function wanted(index: number): boolean {
    if (!paced || !pacing || index < pacing.headSegments) return true;
    if (playback.managed && managedSource.streaming === false) return false;
    if (!element) return false;
    if (planning) return false;
    // A seek past what is buffered on a PAUSED element is a demand too: without it the picture
    // stays black until the reader presses play (`seeking` is true until the data is in).
    if (element.paused && !(element as { seeking?: boolean }).seeking) return false;
    // A SLOW LINK FETCHES WITHOUT A PAUSE up to its cap: holding at the pacing's lookahead would
    // leave the link idle while the buffer drains faster than it fills.
    const rates = linkRates();
    if (rates && slow) {
      return (
        aheadWithHeld(element, rates.media) < slowAheadCapSeconds(pacing.aheadSeconds, rates.media)
      );
    }
    return bufferedAhead(element) < pacing.aheadSeconds;
  }

  /**
   * Bytes of media per second played: the file's size over its declared length, else what the
   * stream has appended over what the element buffers (only while nothing was cut from its start).
   */
  function mediaBytesPerSecond(): number | null {
    if (ref.durationMs && ref.durationMs > 0 && ref.size > 0) {
      return ref.size / (ref.durationMs / 1000);
    }
    const ranges = element?.buffered;
    if (
      !ranges ||
      ranges.length === 0 ||
      progress.trimmedBefore > 0 ||
      jumped ||
      progress.bytes <= 0
    ) {
      return null;
    }
    const seconds = ranges.end(ranges.length - 1) - ranges.start(0);
    return seconds > 0 ? progress.bytes / seconds : null;
  }

  /**
   * The measured link and media rates, `null` while either is unknown - and the link's verdict
   * ({@link linkIsSlow}) brought up to date, said once when it changes.
   */
  function linkRates(): { link: number; media: number } | null {
    const link = feed.linkBytesPerSecond();
    const media = mediaBytesPerSecond();
    if (!link || !media) return null;
    const next = linkIsSlow(link / media, slow);
    if (next !== slow) {
      slow = next;
      console.debug(
        `[media-seg] ${label} ${ref.mediaId}: link ${Math.round(link / 1024)} KiB/s, media ${Math.round(media / 1024)} KiB/s - ${slow ? 'slower than the media: a stall is held until the rest can play through' : 'keeps up again'}`
      );
    }
    return { link, media };
  }

  /** Seconds ahead of the element's playhead, counting what a hold keeps from it. */
  function aheadWithHeld(el: PacingElement, media: number): number {
    return bufferedAhead(el) + heldBytes / media;
  }

  /**
   * What a starved element still lacks before it may play on: the seconds it has (buffered plus
   * held) and the {@link holdTargetSeconds} it needs - `null` when no hold applies: the element is
   * not stalling, the link keeps up, or enough is in for it to play to the end. A hold starts only
   * on a `waiting` and ends at its target - or earlier, on purpose, when the link is called fast
   * again (from 1.15x), when the element is paused, played or detached, or when every segment is
   * fetched. NOTHING OF IT IS SHOWN (owner, 2026-11-11): the element is simply waiting, and the
   * player draws what it draws for any wait.
   */
  function holdShortfall(): { ahead: number; target: number } | null {
    // A FACT, NOT ARITHMETIC: once every segment is in, nothing is left to wait for, whatever a
    // wrong or absent `ref.size` makes `unfetchedBytes` say.
    if (fetchedAll) return null;
    if (!pacing || !element || element.paused || !starved) return null;
    const rates = linkRates();
    if (!rates || !slow) return null;
    const total =
      ref.size > 0 ? ref.size : (progress.segmentCount ?? 0) * SEGMENTED_MEDIA_SEGMENT_BYTES;
    const target = holdTargetSeconds({
      unfetchedBytes: Math.max(
        0,
        total - (jumped ? cursor * SEGMENTED_MEDIA_SEGMENT_BYTES : progress.bytes + heldBytes)
      ),
      linkBytesPerSecond: rates.link,
      mediaBytesPerSecond: rates.media,
      capSeconds: slowAheadCapSeconds(pacing.aheadSeconds, rates.media),
    });
    const ahead = aheadWithHeld(element, rates.media);
    return ahead >= target ? null : { ahead, target };
  }

  /** Logs a hold's start (with its target) and its end - the only trace a hold leaves. */
  function noteHold(shortfall: { ahead: number; target: number } | null): void {
    if ((shortfall !== null) === holding) return;
    holding = shortfall !== null;
    if (shortfall) {
      console.debug(
        `[media-seg] ${label} ${ref.mediaId}: holding a stall, ${shortfall.ahead.toFixed(1)} s of ${shortfall.target.toFixed(1)} s in`
      );
    } else {
      console.debug(
        `[media-seg] ${label} ${ref.mediaId}: hold released, ${held.length} held segment(s) appended`
      );
    }
  }

  /** Adds one step to the append chain, the only writer of the source: steps never overlap. */
  function chain(step: () => void | Promise<void>): void {
    appendChain = appendChain.then(step);
    // The fetch loop awaits the chain: a failed step rejects `done` there, said by its consumer.
    appendChain.catch(() => {});
  }

  /**
   * Appends what is held unless a hold applies ({@link holdShortfall}). Called after every fetch and
   * on every element event; the appends themselves go through ONE chain, so they stay in order.
   */
  function release(): void {
    const shortfall = holdShortfall();
    noteHold(shortfall);
    if (shortfall !== null || held.length === 0 || !buffer) return;
    chain(drain);
  }

  /**
   * Appends every held segment, in order. ONCE STARTED, A DRAIN APPENDS EVERYTHING HELD: those bytes
   * are already here, and stopping a burst half-way would only turn one release into two stalls. A
   * new `waiting` cannot arise mid-burst (the burst is what the element was waiting for).
   */
  async function drain(): Promise<void> {
    while (held.length > 0 && buffer) {
      if (closed) throw new DOMException('stream closed', 'AbortError');
      const segment = held[0];
      const part = await segment.arrayBuffer();
      if (closed) throw new DOMException('stream closed', 'AbortError');
      await appendSegmentEvicting(buffer, part, () => element, ref.mediaId, progress);
      held.shift();
      heldIndex.shift();
      heldBytes -= segment.size;
      progress.appended += 1;
      progress.bytes += part.byteLength;
    }
  }

  /** An element event: its stall state first, then what it releases and what it asks for. */
  function onElementEvent(event: Event): void {
    if (event.type === 'waiting') starved = true;
    else if (event.type === 'playing' || event.type === 'pause') starved = false;
    else if (event.type === 'seeking') onSeeking();
    release();
    poke();
    maybeLearnLength();
  }

  /** Resolves once segment `index` is wanted; rejects when the stream is closed meanwhile. */
  async function demand(index: number, startEpoch: number): Promise<void> {
    if (wanted(index) || epoch !== startEpoch) return;
    console.debug(`[media-seg] stream ${ref.mediaId}: holding at segment ${index} (paced)`);
    while (!wanted(index) && epoch === startEpoch) {
      if (abort.signal.aborted) throw new DOMException('stream closed', 'AbortError');
      await new Promise<void>((resolve) => (wake = resolve));
      wake = null;
    }
    if (abort.signal.aborted) throw new DOMException('stream closed', 'AbortError');
    if (epoch !== startEpoch) return;
    console.debug(`[media-seg] stream ${ref.mediaId}: resuming at segment ${index}`);
  }

  /** Resolves with {@link JUMPED} as soon as a jump is requested, else with what `p` resolves to. */
  function raceJump<T>(p: Promise<T>): Promise<T | typeof JUMPED> {
    let wakeUp!: () => void;
    const jumpedFirst = new Promise<typeof JUMPED>((resolve) => {
      wakeUp = () => resolve(JUMPED);
      jumpWaiters.add(wakeUp);
    });
    return Promise.race([p, jumpedFirst]).finally(() => jumpWaiters.delete(wakeUp));
  }

  /**
   * The time-to-byte index, read once from the file's tail (the first seek out of the buffer asks
   * for it). `null` when it cannot be read: seeking then stays in order, and the warning says why
   * - once, since the answer will not change. A read that failed on the NETWORK is asked again by
   * the next seek.
   */
  function ensureSeekIndex(): Promise<{ index: Mp4SeekIndex; segmentBytes: number } | null> {
    if (seekIndexRead) return seekIndexRead;
    const count = progress.segmentCount ?? 0;
    const reading = (async () => {
      console.debug(`[media-seg] ${label} ${ref.mediaId}: reading the seek index from its tail`);
      try {
        const found = await readSeekIndex(feed, count, abort.signal);
        if ('why' in found) {
          // A FALLBACK, SO IT ACCUSES: a seek ahead now downloads every segment before its target.
          console.warn(
            `[media-seg] ${label} ${ref.mediaId}: no seek index (${found.why}) - a seek ahead reads in order`
          );
          jumpable = false;
          return null;
        }
        progress.indexedSeek = true;
        console.info(
          `[media-seg] ${label} ${ref.mediaId}: seek index read - ${found.index.tracks.map((t) => t.fragments.length).join('+')} fragment(s)`
        );
        return found;
      } catch (e) {
        if (!closed) {
          console.warn(`[media-seg] ${label} ${ref.mediaId}: the seek index did not arrive`, e);
        }
        seekIndexRead = null;
        return null;
      }
    })();
    seekIndexRead = reading;
    return reading;
  }

  /**
   * A seek out of the buffer: serve it from the fragment that holds the target instead of every
   * segment before it. Decided from facts - the element's own `buffered`, the index, the fetch
   * cursor - never from a clock.
   */
  function onSeeking(): void {
    if (!jumpable || closed || !paced || !element || progress.segmentCount === null) return;
    const el = element as PacingElement & { seeking?: boolean };
    if (!el.seeking || isTimeBuffered(el.buffered, el.currentTime)) return;
    const seq = ++seekSeq;
    planning = true;
    planJump(seq)
      .catch((e: unknown) => {
        console.warn(`[media-seg] ${label} ${ref.mediaId}: a seek could not be planned`, e);
      })
      .finally(() => {
        // A newer seek keeps the plan open: the last one to finish lets the in-order fetch go on.
        if (seq !== seekSeq) return;
        planning = false;
        poke();
      });
  }

  async function planJump(seq: number): Promise<void> {
    const found = await ensureSeekIndex();
    const el = element as (PacingElement & { seeking?: boolean }) | null;
    if (!found || closed || !paced || !el || seq !== seekSeq) return;
    // The seek may have landed meanwhile (the in-order fetch reached it): nothing to jump to.
    if (isTimeBuffered(el.buffered, el.currentTime)) return;
    const target = el.currentTime;
    // Before the first indexed fragment the target is in the HEAD: segment 0, whose init segment
    // the parser reads again after an `abort()`. It is served in order while nothing was appended
    // behind the cursor, and by a jump once the head left the buffer (an evicted
    // `ManagedMediaSource` head, a quota trim).
    const offset = seekOffsetFor(found.index, target) ?? 0;
    const count = progress.segmentCount ?? 0;
    const index = Math.floor(offset / found.segmentBytes);
    if (
      !Number.isFinite(offset) ||
      offset < 0 ||
      index >= count ||
      (ref.size > 0 && offset >= ref.size)
    ) {
      // A FALLBACK, SO IT ACCUSES: an index naming bytes the file does not have is corrupt.
      console.warn(
        `[media-seg] ${label} ${ref.mediaId}: the seek index names byte ${offset} of a ${ref.size}-byte, ${count}-segment file for ${target.toFixed(1)} s - a seek reads in order`
      );
      return;
    }
    // Segments held (fetched, not appended) and the next few are about to be appended anyway: the
    // index read costs about as much as skipping fewer than JUMP_MIN_SKIP_SEGMENTS segments.
    if (index >= cursor - held.length && index < cursor + JUMP_MIN_SKIP_SEGMENTS) {
      console.debug(
        `[media-seg] ${label} ${ref.mediaId}: seek to ${target.toFixed(1)} s is in segment ${index}, at the cursor (${cursor}) - in order`
      );
      return;
    }
    requestJump({ index, skip: offset - index * found.segmentBytes }, target);
  }

  /** The bytes of segment `index` to skip: the jump's offset into it, once - 0 for any other. */
  function takeSkip(index: number): number {
    const at = skipAt;
    if (!at || at.index !== index) return 0;
    skipAt = null;
    return at.bytes;
  }

  /** Moves the fetch loop to a fragment, in the append chain (no append is cut in half). */
  function requestJump(to: { index: number; skip: number }, target: number): void {
    epoch += 1;
    jump = to;
    jumped = true;
    console.info(
      `[media-seg] ${label} ${ref.mediaId}: seek to ${target.toFixed(1)} s - reads from segment ${to.index} (cursor ${cursor}), byte ${to.skip} of it`
    );
    chain(applyJump);
    poke();
    for (const wakeUp of jumpWaiters) wakeUp();
  }

  /**
   * Drops what was fetched for the old position and starts the new one: segments are byte ranges,
   * so the parser may stand in the middle of a fragment - `abort()` resets it, and the next append
   * starts at a `moof`. An ENDED source has appended its last byte and is at a box boundary, and the
   * spec refuses `abort()` on it: the append alone reopens it.
   */
  async function applyJump(): Promise<void> {
    const to = jump;
    jump = null;
    if (!to || closed) return;
    // Dropped, never appended: they are no longer FETCHED for the element's sake, so the gap check
    // sees them and the loop stays alive to serve a seek into them.
    for (const index of heldIndex) fetched.delete(index);
    heldIndex.length = 0;
    held.length = 0;
    heldBytes = 0;
    fetchedAll = false;
    if (buffer) {
      await settled(buffer);
      if (source.readyState === 'open') buffer.abort();
      await settled(buffer);
    }
    cursor = to.index;
    skipAt = { index: to.index, bytes: to.skip };
  }

  /**
   * Whether this consumer reads the clip's length from its tail: it draws a seek line
   * (`readsLength`), the clip is an MP4 video whose sender declared no length, and the head does
   * not already reach the end - a file fetched whole by its head ends with an `endOfStream`, which
   * measures it.
   */
  function learnsLength(segmentCount: number): boolean {
    return (
      !!pacing?.readsLength &&
      !(ref.durationMs && ref.durationMs > 0) &&
      ref.type === 'video' &&
      isMp4Type(ref.mimeType) &&
      segmentCount > pacing.headSegments
    );
  }

  /**
   * Reads the length from the tail and hands it to the source, IN THE APPEND CHAIN: the spec
   * refuses a `duration` while a buffer is updating, and the chain is the one thing that knows none
   * is. Never rejects - the chain is the stream's, and a length it could not learn must not break it.
   */
  /** The segment count of a clip whose length is to be read from its tail; `null` when it is not. */
  let lengthOf: number | null = null;
  /** The tail read was started - once per consumer. */
  let lengthAsked = false;

  /**
   * STARTS THE TAIL READ ONCE THE BUFFER CAN SPARE IT - a fact of the element, never a clock: the
   * in-order loop has the head in and holds at least the pacing's `aheadSeconds` past the playhead,
   * so the out-of-order bytes never compete with what is about to play. A clip that ends before
   * that is fetched to its end, and its `endOfStream` measures it instead.
   */
  function maybeLearnLength(): void {
    if (lengthOf === null || lengthAsked || closed || fetchedAll || !element || !pacing) return;
    if (progress.appended < Math.min(pacing.headSegments, lengthOf)) return;
    if (bufferedAhead(element) < pacing.aheadSeconds) return;
    lengthAsked = true;
    console.debug(
      `[media-seg] ${label} ${ref.mediaId}: ${pacing.aheadSeconds} s buffered ahead - reading its length from its tail`
    );
    void learnLength(lengthOf);
  }

  async function learnLength(segmentCount: number): Promise<void> {
    let found: { seconds: number } | { why: string };
    try {
      found = await readTailSeconds(feed, segmentCount, abort.signal);
    } catch (e) {
      if (closed) {
        console.debug(`[media-seg] ${label} ${ref.mediaId}: closed while its tail was read`);
        return;
      }
      found = { why: `its last segments did not arrive (${String(e)})` };
    }
    if (closed) {
      console.debug(`[media-seg] ${label} ${ref.mediaId}: closed before its length was set`);
      return;
    }
    if ('why' in found) {
      // A FALLBACK, SO IT ACCUSES: the player's line stays at an UNKNOWN length (no played part, no
      // seek: `barLength`) for the rest of this view, and this is the line that says why.
      console.warn(
        `[media-seg] ${label} ${ref.mediaId}: no declared length, and none read from its tail - ${found.why}`
      );
      return;
    }
    const seconds = found.seconds;
    chain(() => setLearnedDuration(seconds));
  }

  /** Sets a length read from the tail on the source, unless the engine already knows one. */
  function setLearnedDuration(seconds: number): void {
    if (closed || source.readyState !== 'open') {
      console.debug(
        `[media-seg] ${label} ${ref.mediaId}: ${seconds.toFixed(2)} s from the tail not set - ${closed ? 'closed' : `source ${source.readyState}`}`
      );
      return;
    }
    if (Number.isFinite(source.duration) && source.duration > 0) {
      console.debug(
        `[media-seg] ${label} ${ref.mediaId}: the engine already knows ${source.duration} s - ${seconds.toFixed(2)} s from the tail not set`
      );
      return;
    }
    // Never below what is buffered: the spec refuses a duration that would cut appended media.
    const ranges = buffer?.buffered;
    const buffered = ranges && ranges.length > 0 ? ranges.end(ranges.length - 1) : 0;
    try {
      source.duration = Math.max(seconds, buffered);
      console.info(
        `[media-seg] ${label} ${ref.mediaId}: undeclared length - ${seconds.toFixed(2)} s read from its last fragments`
      );
    } catch (e) {
      console.warn(
        `[media-seg] ${label} ${ref.mediaId}: the length read from its tail was refused`,
        e
      );
    }
  }

  let resolveDone!: (blob: Blob) => void;
  let rejectDone!: (error: unknown) => void;
  /** Every segment has been taken once and `done` settled: what is left is serving seeks. */
  let finished = false;
  const done = new Promise<Blob>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  /** Nothing is left to fetch: what is held goes in (`fetchedAll`), the source ends, the copy is built. */
  async function finish(segmentCount: number): Promise<Blob> {
    console.debug(`[media-seg] ${label} ${ref.mediaId}: ${segmentCount} segment(s) appended`);
    // The whole file, from the feed's blobs: every one is in it by now, a seek's gap included.
    const parts = await Promise.all(
      Array.from({ length: segmentCount }, (_, i) => feed.segment(i))
    );
    return wholeFile(ref, parts, playedSeconds(source, ref));
  }

  const run = (async () => {
    await new Promise<void>((resolve) =>
      source.addEventListener('sourceopen', () => resolve(), { once: true })
    );
    declareStreamDuration(source, ref, label, closed);
    buffer = source.addSourceBuffer(ref.mimeType);
    const segmentCount = await feed.count();
    progress.segmentCount = segmentCount;
    // An undeclared clip's length is read from its tail once the buffer can spare it.
    if (learnsLength(segmentCount)) lengthOf = segmentCount;
    // A seek past the buffer needs the index: the file must be long enough for it to pay.
    if (segmentCount <= JUMP_MIN_SKIP_SEGMENTS) jumpable = false;
    for (;;) {
      // A jump decided meanwhile is applied here, in the chain, before the next segment is chosen.
      await appendChain;
      if (closed) throw new DOMException('stream closed', 'AbortError');
      if (cursor >= segmentCount) {
        // The sweep reached the end: what is held goes in whatever the arithmetic says, and the
        // element is let to finish what it has.
        fetchedAll = true;
        release();
        await appendChain;
        if (source.readyState === 'open') source.endOfStream();
        if (fetched.size < segmentCount && !paced) {
          // A jump left a GAP, and only the whole copy (`fetchAll`) pays for it.
          console.debug(
            `[media-seg] ${label} ${ref.mediaId}: ${segmentCount - fetched.size} segment(s) skipped by a seek are fetched for the whole copy`
          );
          for (let i = 0; i < segmentCount; i++) {
            if (fetched.has(i)) continue;
            await feed.segment(i);
            fetched.add(i);
          }
        }
        if (fetched.size >= segmentCount && !finished) {
          finished = true;
          resolveDone(await finish(segmentCount));
        }
        // An indexed, paced stream stays to serve a seek into what the engine evicted or a gap.
        if (fetched.size >= segmentCount && !(jumpable && paced)) break;
        await new Promise<void>((resolve) => (wake = resolve));
        wake = null;
        continue;
      }
      const startEpoch = epoch;
      const i = cursor;
      await demand(i, startEpoch);
      if (epoch !== startEpoch) continue;
      const got = await raceJump(feed.segment(i));
      if (got === JUMPED || epoch !== startEpoch) continue;
      if (closed) throw new DOMException('stream closed', 'AbortError');
      fetched.add(i);
      cursor = i + 1;
      // The first segment after a jump starts at the target fragment's `moof`.
      const skip = takeSkip(i);
      const segment = skip > 0 ? got.slice(skip) : got;
      held.push(segment);
      heldIndex.push(i);
      heldBytes += segment.size;
      // Appended at once - unless a starved element on a slow link is being held, in which case
      // the loop fetches on and the segment waits with the others (`holdShortfall`).
      release();
      await appendChain;
      maybeLearnLength();
    }
  })();
  run.catch((e: unknown) => {
    // The loop is gone: nothing would serve a jump any more, so no later seek may ask for one.
    jumpable = false;
    rejectDone(e);
    // After `done` settled the consumer no longer listens: a failure serving a seek is said here.
    if (finished && !closed) {
      console.warn(`[media-seg] ${label} ${ref.mediaId}: serving a seek failed`, e);
    }
    if (closed) return;
    // Tells the element the stream is broken rather than leaving it waiting for bytes for ever.
    if (source.readyState === 'open') source.endOfStream('decode');
  });

  // NOT LOGGED HERE: `done` is handed to the consumer, which logs the failure by its cause - a range
  // that got no answer is the expected state of an absent link, not an error. Logging here too
  // printed every failure twice, once at `error` whatever its cause (production 1.5.1).
  done.catch(() => {});

  return {
    url,
    done,
    attach(next) {
      if (!pacing) return () => {};
      element = next;
      starved = false;
      for (const type of DEMAND_EVENTS) next.addEventListener(type, onElementEvent);
      poke();
      return () => {
        for (const type of DEMAND_EVENTS) next.removeEventListener(type, onElementEvent);
        if (element === next) {
          element = null;
          starved = false;
          // A detached element is held by nobody: what was kept from it goes in.
          release();
        }
      };
    },
    fetchAll() {
      if (!paced) return;
      console.debug(`[media-seg] stream ${ref.mediaId}: pacing lifted, fetching the rest`);
      paced = false;
      poke();
    },
    fork() {
      if (label === 'viewer') throw new Error('a viewer stream is not forked again');
      return openConsumer(ref, feed, playback, VIEWER_STREAM_PACING, rootAbort, 'viewer');
    },
    close() {
      if (closed) return;
      closed = true;
      abort.abort();
      progressByUrl.delete(url);
      URL.revokeObjectURL(url);
    },
  };
}
