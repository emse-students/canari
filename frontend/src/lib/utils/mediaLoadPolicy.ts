import type { MediaRef } from '$lib/media';
import { LARGE_BODY_BYTES, type LoadHint } from './requestGate';

/**
 * WHAT LOADS BY ITSELF, AND IN WHAT ORDER (owner, 2026-12-06: scrolling back up a conversation, the
 * media load one after the other and videos slow it all down).
 *
 * Two decisions, both pure, both about the REF and the reader's position and never about a clock:
 *
 * 1. {@link shouldAutoLoadMedia}: a video above {@link AUTO_VIDEO_BYTES} is not downloaded because
 *    its row came near - it waits for a tap, like Telegram's and WhatsApp's per-type, per-size
 *    auto-download (a limit that leaves a big clip to a tap; their defaults are not sourced here).
 *    Pictures, audio and small videos load as before. A video the device already holds (decrypted
 *    in memory, or its ciphertext cached) costs no transfer, so it loads at once.
 * 2. {@link mediaLoadHint}: what the gate orders a queued download by ({@link LoadHint}).
 *
 * The thresholds are Canari's own choices, not measurements: they cost a tap or a little latency
 * when wrong, never a wrong answer.
 */

/** A video up to this size loads by itself once near; a bigger one waits for the reader. */
export const AUTO_VIDEO_BYTES = 6 * 1024 * 1024;

/**
 * Whether a row near the viewport may start downloading this media on its own.
 *
 * @param held The device already has the bytes (memory pool or cached ciphertext): no transfer.
 */
export function shouldAutoLoadMedia(ref: Pick<MediaRef, 'type' | 'size'>, held: boolean): boolean {
  if (held) return true;
  return !(ref.type === 'video' && ref.size > AUTO_VIDEO_BYTES);
}

/**
 * The gate's hint for one media: a video or anything over {@link LARGE_BODY_BYTES} is a LARGE body,
 * the declared plaintext size orders equals, and `distance` is the row's distance from the screen.
 */
export function mediaLoadHint(
  ref: Pick<MediaRef, 'type' | 'size'>,
  distance?: () => number
): LoadHint {
  return {
    large: ref.type === 'video' || ref.size >= LARGE_BODY_BYTES,
    bytes: ref.size,
    distance,
  };
}

/**
 * How far `rect` is from the visible part of `rootRect` (the scrolling box, or the window), in px;
 * 0 when any part of it is visible. Vertical only: a conversation scrolls vertically.
 */
export function verticalDistance(
  rect: { top: number; bottom: number },
  rootRect: { top: number; bottom: number }
): number {
  if (rect.bottom < rootRect.top) return rootRect.top - rect.bottom;
  if (rect.top > rootRect.bottom) return rect.top - rootRect.bottom;
  return 0;
}

/** The distance of a live element from its scrolling box, read when asked (never cached). */
export function elementDistance(node: Element, root: Element | null): number {
  const rootRect = root
    ? root.getBoundingClientRect()
    : { top: 0, bottom: typeof window === 'undefined' ? 0 : window.innerHeight };
  return verticalDistance(node.getBoundingClientRect(), rootRect);
}
