import { Logger } from '@nestjs/common';
import { LIVE_REPLAY_SEGMENT_MS } from './live.constants';

const logger = new Logger('LiveReplayDuration');

/**
 * THE LENGTH A REPLAY'S CARD SHOWS (docs/wiki/live-replays.md, "The card's length"), in ms.
 *
 * It used to be the first segment's arrival to the last one's. A recorder's first segments reach
 * the server in one burst after its start-up, so their media was never counted: 64.6 s on the card
 * against 70.7 s of media on a phone. A segment is one recorder time slice of media
 * ({@link LIVE_REPLAY_SEGMENT_MS}) and the index is gapless, so the media is at least
 * `segments x LIVE_REPLAY_SEGMENT_MS`. The arrival span stays as the other bound: a broadcaster that
 * stalled and caught up spans more than its media, and the card then shows that span, as before.
 *
 * @param spanMs first to last stored segment's arrival, on the database clock.
 * @param segments how many segments are kept.
 */
export function replayDurationMs(spanMs: number, segments: number): number {
  const media = Math.max(0, segments) * LIVE_REPLAY_SEGMENT_MS;
  const chosen = Math.max(spanMs, media);
  logger.debug(
    `[LIVE_REPLAY] card length ${chosen} ms (arrival span ${spanMs} ms, ${segments} segment(s) = ${media} ms of media)`
  );
  return chosen;
}
