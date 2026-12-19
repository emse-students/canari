/**
 * THE CLIENT'S v1 LIVE PARAMETERS - what the broadcaster asks of `MediaRecorder` and how a viewer
 * polls and buffers. Measured on the WP-L1 bench (2026-10-19, Mi 9T app WebView, iPhone 12 Safari,
 * PC Chrome, through the dev ingest): docs/wiki/frontend/modules/live.md, "WP-L1 - measured"
 * (written up by PR #2109), and "The client foundation" there for what this module holds.
 *
 * NOT HERE: every number the SERVER enforces (segment size, reconnect window, longest live, seat
 * lease, viewer cap...). Those are read from `GET /api/lives/limits` at run time (`fetchLiveLimits`),
 * because an installed build keeps whatever it was compiled with.
 */

/**
 * Capture size, the long side, in pixels: 720p, ONE tier. 480p saved only 16 % of the Android
 * uplink (3.08 -> 2.59 Mb/s: the encoder floors at ~2.6 Mb/s with 2 s keyframes) and bought no
 * latency (WP-L1 run C). The short side follows the camera's aspect.
 */
export const LIVE_CAPTURE_LONG_SIDE_PX = 1280;

/** The short side of {@link LIVE_CAPTURE_LONG_SIDE_PX}'s 16:9 frame. */
export const LIVE_CAPTURE_SHORT_SIDE_PX = 720;

/** Frames per second asked of the camera (both phones delivered 30 in WP-L1). */
export const LIVE_CAPTURE_FPS = 30;

/**
 * The bitrate ASKED of `MediaRecorder` (`videoBitsPerSecond`): 2.0 Mb/s. A 720p request under
 * 2.5 Mb/s already lands on the Android encoder's ~2.6 Mb/s floor, so asking less changes nothing
 * there while keeping the iPhone (which honours its target: 2.32 Mb/s for 2.5) lower (WP-L1).
 */
export const LIVE_REQUESTED_VIDEO_BPS = 2_000_000;

/**
 * Segment length = `MediaRecorder` timeslice, in ms: 2 s. 1 s saved about a second of latency but
 * doubled the requests and stalled twice as often; 4 s was worse on every column (WP-L1 run C).
 */
export const LIVE_SEGMENT_MS = 2_000;

/**
 * Keyframe interval (`videoKeyFrameIntervalDuration`), in ms: equal to the segment, so every
 * segment starts on a keyframe and a viewer can join at the newest one (567/567 and 657/657
 * segments keyframe-aligned in WP-L1).
 */
export const LIVE_KEYFRAME_INTERVAL_MS = LIVE_SEGMENT_MS;

/**
 * The container asked of `MediaRecorder`, the string BOTH engines produced in WP-L1 (H.264
 * baseline + AAC-LC in fragmented MP4) - and the type a viewer checks with `isTypeSupported`.
 */
export const LIVE_RECORDER_MIME = 'video/mp4;codecs=avc1.42E01F,mp4a.40.2';

/**
 * How often a viewer polls the manifest, in ms. The bench polled every 500 ms (half a poll = 0.25 s
 * of the 6-7 s glass-to-glass); 1 s - half a segment - costs ~0.25 s more and HALVES the manifest
 * load, which is social-service work per viewer (the watch rule's SQL plus the seat's Redis script)
 * on a shared 4-vCPU host. Ten polls fit in the 30 s seat lease many times over. A choice, not a
 * measurement: re-read it against social-service's CPU on the first many-viewer run.
 */
export const LIVE_MANIFEST_POLL_MS = 1_000;

/**
 * The bounds a server-told poll interval (`pollAfterMs`, `liveManifestPoll.ts`) is held to, in ms. A
 * server that tells less would be a poll storm from a mistaken value; one that tells more would
 * leave the seat lease (30 s) and the segment window (about 20 s) to lapse. Outside the bounds the
 * value is clamped, and a missing or non-numeric one is the default {@link LIVE_MANIFEST_POLL_MS}.
 */
export const LIVE_POLL_MIN_MS = 500;
export const LIVE_POLL_MAX_MS = 5_000;

/**
 * The SHORTEST wait for the next media the buffer policy assumes, in ms: one segment plus one poll.
 * A regular producer delivers a segment every {@link LIVE_SEGMENT_MS}, and the viewer learns of it up
 * to one {@link LIVE_MANIFEST_POLL_MS} later, so the wait for the next media is at most their sum - the
 * 3 s at which the WP-L1 Mi 9T viewer played 21 min with 0 stalls. The policy raises it from the
 * deliveries it sees (`liveBufferPolicy.ts`): an Android recorder that hands its fragments over in
 * pairs (L-F1, LIVE-STALL-1) waits up to two segments plus a poll, ~5 s. The player ANCHORS one poll
 * past that wait, and never under {@link LIVE_PLAYER_MARGIN_SEGMENTS} segments: 6 s at this floor.
 */
export const LIVE_PLAYER_MIN_TARGET_BUFFER_MS = LIVE_SEGMENT_MS + LIVE_MANIFEST_POLL_MS;

/**
 * How many delivery gaps the buffer policy remembers: its target is the longest of them. About a
 * minute of a live (one or two deliveries per segment), so one slow fetch does not keep a viewer
 * behind for good, and a producer's pairs - seen every 4 s - are never forgotten while they last.
 */
export const LIVE_PLAYER_CADENCE_WINDOW = 30;

/**
 * THE MARGIN A VIEWER HOLDS, in segments of media behind its newest buffered media: three, 6 s at
 * {@link LIVE_SEGMENT_MS} (owner, 2026-11-09: *"hold a few seconds of margin"*, after a viewer
 * behind a broadcaster on a bad link saw its picture stop at every late segment). The buffer
 * policy's target is never under it (`LiveBufferPolicy.targetMs`), so a late segment is absorbed
 * by the media already held, the playback rate rebuilds what a late one took
 * ({@link LIVE_PLAYER_SLOW_RATE}), and only a broadcaster later than the whole margin stalls the
 * picture. Three, not two: two segments (the 4 s anchor of before) is the floor wait plus a poll,
 * which ONE segment arriving a second late already drains; a third segment absorbs a late
 * segment of the producer's own length. More would add latency to every viewer for a lateness
 * nobody measured - the stall line (`stalled N ms ... from a margin of M ms`) is what says whether it
 * is enough. Sized by the segment length the deliveries measure, {@link LIVE_SEGMENT_MS} before any.
 */
export const LIVE_PLAYER_MARGIN_SEGMENTS = 3;

/**
 * How many of the newest segments the join appends: the margin's worth, so the first frame starts
 * {@link LIVE_PLAYER_MARGIN_SEGMENTS} segments behind the edge rather than on one segment that runs
 * dry before the second arrives.
 */
export const LIVE_PLAYER_JOIN_SEGMENTS = LIVE_PLAYER_MARGIN_SEGMENTS;

/**
 * The playback rate while the margin is short (a late segment took some of it, or a stall ended on
 * one segment): 0.9x, the audio's pitch preserved (`preservesPitch`). Each second played rebuilds a
 * tenth of a second of margin, so one 2 s segment lost is back in 20 s - slow enough that speech
 * stays natural, fast enough that the margin is whole again before the next minute. The ONLY way
 * margin is ever rebuilt: a backward seek would show the reader media already shown (the loop the
 * owner reported, 2026-11-09).
 */
export const LIVE_PLAYER_SLOW_RATE = 0.9;

/**
 * The playback rate while the viewer sits more than a poll past its margin (a large delivery after a
 * stall of the broadcaster's): 1.05x, pitch preserved. Gentler than the slow side: being late costs
 * latency only, never a stall, and a viewer past the drift slack is seeked forward anyway.
 */
export const LIVE_PLAYER_FAST_RATE = 1.05;

/**
 * Below this battery level (0..1) the pre-live screen warns, where the engine has the Battery API
 * (Android's WebView; WebKit has none). The Mi 9T broadcasting drained ~40 %/h WHILE PLUGGED into a
 * 400 mA port (WP-L1 run A), and ~59 %/h unplugged without the upload (2026-10-18) - so an hour's
 * live from 60 % is about where a phone runs out.
 */
export const LIVE_BATTERY_WARN_LEVEL = 0.6;

/**
 * How long a stopping recorder may take to hand over its last chunk. A healthy one answers within
 * one timeslice; one that never fires `stop` must not hold the camera, the screen lock or the next
 * recorder - so past this the wait is abandoned, LOGGED, and whatever it still held is lost.
 */
export const LIVE_RECORDER_STOP_BOUND_MS = LIVE_SEGMENT_MS + 1_000;

/**
 * Segments waiting for the server beyond the reconnect window's worth: the broadcaster gives up
 * there, and the CAUSE is read from the last segment the server STORED, not from the count. Silent
 * past `reconnectWindowMs` is a lost connection - the server ends a live absent that long anyway. Still
 * storing is an uplink slower than real time: the queue grows by the difference (at 80 % of real time,
 * past the cap in ~6 min), viewers fall further behind every minute, and memory grows ~23 MB a minute
 * of backlog - so the live ends saying the upload is too slow, never that the connection was lost.
 * The margin absorbs a slow link's ordinary jitter.
 */
export const LIVE_BACKLOG_MARGIN_SEGMENTS = 5;

/**
 * The planning figure for ONE viewer's egress, in bits per second: the Android broadcaster's
 * measured mean (3.08 Mb/s, the heavier of the two engines; iPhone 2.32 Mb/s). For estimates only -
 * the cap itself is the server's (`viewerCap` in `/limits`).
 */
export const LIVE_PLANNING_VIEWER_BPS = 3_100_000;

/**
 * How far PAST its target buffer the viewer may drift before it SEEKS back to the target, in ms: two
 * segments. A delivery adds up to a pair of segments at once, and a slow fetch costs ~one segment, so
 * a smaller slack would seek on ordinary jitter (WP-L1 seeked at 6 s behind a 2 s target).
 */
export const LIVE_PLAYER_DRIFT_SLACK_MS = 2 * LIVE_SEGMENT_MS;

/**
 * How long the broadcaster may go without a stored segment before the viewer says "reconnecting",
 * in ms: three segments. Read from the manifest's `serverNow - lastSegmentAt`, both the database's
 * clock - never the device's. The live itself ends on the SERVER's 60 s window, never on this.
 */
export const LIVE_BROADCASTER_QUIET_MS = 3 * LIVE_SEGMENT_MS;

/**
 * The longest the engine's own wait (a `waiting` with media buffered ahead in the playhead's range:
 * a decoder or renderer behind, nothing missing) may hold the picture before it counts as a stall,
 * in ms. Under it the viewer neither seeks nor stalls - the old forward seek skipped media for a wait
 * no seek shortens (LIVE-STALL-1, `1.5.1-alpha.8`: ~130 ms at 55.56, then 0.44 s skipped). No policy
 * constant measures a freeze, so half a second: about where a viewer reads a pause as a hitch. ONE
 * value, printed by the player and read by the rig's judge (`liverows.mjs`), which counts a longer
 * hold as a stall.
 */
export const LIVE_PLAYER_HELD_WAIT_BUDGET_MS = 500;

/** How much played media the viewer keeps behind its position, in ms, before trimming the buffer. */
export const LIVE_PLAYER_KEEP_BEHIND_MS = 10_000;

/**
 * The longest `details` a moderator may send with a cut. MIRRORS `LIVE_CUT_DETAILS_MAX` of
 * social-service (`lives/live.constants.ts`): the dialog refuses longer text itself, so the
 * `400 LIVE_CUT_DETAILS_INVALID` of the server is never how a moderator learns the limit.
 */
export const LIVE_CUT_DETAILS_MAX = 500;

/**
 * The cuts on record from which staff MAY withdraw a broadcaster's right. MIRRORS
 * `LIVE_WITHDRAWAL_FROM_CUTS` of social-service: it is only the "N of M" the standing line draws,
 * the server alone decides (`409 LIVE_WITHDRAWAL_NOT_DUE`) and says `withdrawalDue` itself.
 */
export const LIVE_WITHDRAWAL_FROM_CUTS = 3;

/** The rolling window of the strike ladder, in days. MIRRORS `LIVE_STRIKE_WINDOW_MS` (90 days). */
export const LIVE_STRIKE_WINDOW_DAYS = 90;

/**
 * THE SHORTEST LIVE THAT BECOMES A REPLAY, in ms (owner, 2026-11-09): the server's
 * `LIVE_REPLAY_MIN_MS` (`apps/social-service/src/lives/live.constants.ts`), which decides; this copy
 * only lets the broadcaster's end screen say whether a replay follows. `liveReplayConstantsAgree.test.ts`
 * fails the day one of them drifts.
 */
export const LIVE_REPLAY_MIN_MS = 30_000;

/**
 * THE MOST POSTER FETCHES OUT AT ONCE (S14, 2026-11-20). MIRRORS the server's
 * `LIVE_POSTER_MAX_CONCURRENT` (`apps/social-service/src/lives/live.constants.ts`), which sits one
 * under nginx's `limit_conn lives_posters_conn`; `replayAvailability.test.ts` and
 * `live-segments-route.test.mjs` fail the day one of the three drifts.
 */
export const LIVE_POSTER_MAX_CONCURRENT = 3;
