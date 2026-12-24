import type { ReelLimits } from '$lib/posts/api';
import type { CaptureDestination } from './reelCapture';
import { REEL_TAKE_MAX_SENDS } from '$lib/db/sqliteBatch';

/**
 * THE WRITER OF A CANAREEL IN A CONVERSATION - it waited for RC-5 AND RC-7 to ship (user,
 * 2026-10-14: the writer waits for the resumable upload and the native push before ANY stable).
 *
 * The reader (RC-1) and the server class (RC-2) are in production; this is the one switch that lets a
 * member FILM a reel in a DM or a group. While it is `false` the chat camera takes photos only, as it
 * always did, and nothing below it can run: every other piece of the writer (the declaration, the
 * `chat-reel` upload class) is reached only from a take the camera cannot make. The flip is THIS ONE
 * LINE, and it may land only when all of these hold (reels-in-chat.md section 7):
 *
 * - RC-3's chat encoding profile and 60 s cap wired into the queued take (`chatReelPrepareOptions`,
 *   `captureCapMs`), so a take fits the budget - DONE;
 * - RC-5 shipped (the upload survives a weak network and a kill);
 * - RC-7 shipped (a push says "CanaReel", not "video"), and the readers are the `minClientVersion` floor;
 * - and the rest of the section-7 list (re-ordered 2026-10-30): the durable release of a leaked upload
 *   session and RC-14 - DONE; RC-13 (one take, its sends, the file adopted or uploaded once) -
 *   BUILT; RC-6's `410` amendment, RC-8 or salons kept out.
 *
 * Salons are written by it too (RC-8): a take filmed in a salon, or ticked in "Envoyer a...", goes
 * through the salon attachment path (`sendReelToSalons`), never the MLS outbox.
 *
 * **ON IN EVERY BUILD (the production flip for `1.7.0`, reels-in-chat section 21.1).** From
 * 2026-11-02 to this flip the line read `deployEnvironment() === 'development'` (owner: "turn the
 * switch on for dev only"), so only dev web and the pre-release store builds filmed; it is now a
 * constant, so production web and every stable store build carry the writer and the "Envoyer a..."
 * sheet too. A compile-time fact of the binary, no timer, no server read, no fallback: there is no
 * production kill switch short of a release that sets it back to `false`. The readers it writes
 * for are the `minClientVersion` floor (`1.6.6` on both estates, above the reader's `v1.2.2`, the
 * push line's `v1.3.1` and the "CanaReel supprime" tombstone's `v1.6.3`; legacy-compatibility.md).
 */
export const CHAT_REEL_WRITER_ENABLED = true;

/** A chat reel's life, the server's window (`CHAT_REEL_RETENTION_DAYS` in media-service). */
export const CHAT_REEL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** What the sender declares for a reel message: the three fields `MediaMsg` carries for it. */
export interface ChatReelDeclaration {
  intent: 'reel-message';
  durationMs: number;
  /** A display hint (the server sweeps on its own clock and answers 410). */
  expiresAtMs: number;
}

/**
 * The declaration of a RAW take queued now (RC-5): the intent and the expiry hint, and no length -
 * the outbox's preparation measures it and adds `durationMs` (whole ms, floored at 1: a zero is "no
 * length" on the wire) before the message is built. The clock is passed in so no test asserts a
 * wall clock.
 */
export function chatReelPendingDeclaration(
  nowMs: number
): Pick<ChatReelDeclaration, 'intent' | 'expiresAtMs'> {
  return { intent: 'reel-message', expiresAtMs: nowMs + CHAT_REEL_RETENTION_MS };
}

/**
 * Whether a take from the chat camera may be a video: the switch is on AND the conversation takes
 * one. `noReel` is the caller's "this conversation takes no reel" (a salon did, until RC-8; the
 * composer now passes `!reelMessages`).
 */
export function chatReelAllowed(
  noReel: boolean,
  writerEnabled = CHAT_REEL_WRITER_ENABLED
): boolean {
  return writerEnabled && !noReel;
}

/**
 * The retention class an outbox attachment is uploaded as: a declared reel is `chat-reel` (swept by
 * AGE, counted against the member's daily budget), everything else `ephemeral` as before. Naming
 * `chat-reel` can only SHORTEN an object's life, which is why the client may say it.
 */
export function uploadClassFor(media: { intent?: 'reel-message' }): 'chat-reel' | 'ephemeral' {
  return media.intent === 'reel-message' ? 'chat-reel' : 'ephemeral';
}

/**
 * The longest take a CHAT reel may be (D-size, RC-3): the server's `chatMaxDurationMs` (60 s), the
 * one copy, served by `GET /api/posts/reel-limits` since 89a81ad7d5. There is NO fallback to the
 * 90 s reel cap: an answer without a usable chat cap is `null`, and the caller refuses to film or
 * parks the take. Pure - the caller says it.
 */
export function servedChatCapMs(limits: Pick<ReelLimits, 'chatMaxDurationMs'>): number | null {
  const cap: unknown = limits.chatMaxDurationMs;
  return typeof cap === 'number' && Number.isFinite(cap) && cap > 0 ? cap : null;
}

/**
 * The cap the camera arms its ring with for `destination`: the chat cap for a conversation, the reel
 * cap for every other destination (the feed and a post keep `maxDurationMs`, byte-identical to before).
 * `null` for a chat whose cap the server did not serve. Pure.
 */
export function captureCapMs(
  limits: Pick<ReelLimits, 'maxDurationMs' | 'chatMaxDurationMs'>,
  destination: CaptureDestination
): number | null {
  return destination === 'chat' ? servedChatCapMs(limits) : limits.maxDurationMs;
}

/**
 * How many conversations RC-12's sheet may tick for one take: the SMALLER of the server's
 * `chatReelMaxTargets` and what one take may carry on this client (`REEL_TAKE_MAX_SENDS`, which the
 * outbox refuses past with a typed error). `null` when the server served no usable count - the sheet
 * then offers no multi-send, never a guessed number. Pure.
 */
export function chatReelTargetCap(limits: Pick<ReelLimits, 'chatReelMaxTargets'>): number | null {
  const served: unknown = limits.chatReelMaxTargets;
  if (typeof served !== 'number' || !Number.isInteger(served) || served < 1) return null;
  return Math.min(served, REEL_TAKE_MAX_SENDS);
}

/** The server's reel-limits answer carried no usable chat cap: the take is parked, never prepared. */
export class ChatReelCapMissingError extends Error {
  constructor() {
    super('the server served no chat reel cap (chatMaxDurationMs)');
    this.name = 'ChatReelCapMissingError';
  }
}

/**
 * What the outbox's preparation of a queued chat reel asks of the encoder (RC-3 wired into RC-5): the
 * `chat` profile (540p, 1.2 Mb/s) and the chat cap, so a take filmed under the cap is encoded at the
 * size the retention budget was decided on, and a longer one is refused as a FACT of the take (`too
 * long`, failed for good) rather than uploaded at the feed's size.
 *
 * @throws {ChatReelCapMissingError} when the server served no chat cap - an ordinary failure, so the
 *   outbox PARKS the take (kept, Retry), exactly as when the limits cannot be read at all.
 */
export function chatReelPrepareOptions(
  reel: Pick<ReelLimits, 'chatMaxDurationMs'>,
  maxPlaintextBytes: number | undefined
): { profile: 'chat'; maxSeconds: number; maxBytes: number | undefined } {
  const cap = servedChatCapMs(reel);
  if (cap === null) throw new ChatReelCapMissingError();
  return { profile: 'chat', maxSeconds: cap / 1000, maxBytes: maxPlaintextBytes };
}

/** The files the chat camera filmed as a reel message, keyed by the file like `capturePoster.ts`. */
const reelTakes = new WeakSet<File>();

/** Marks `file` as a take of the chat camera that the member means as a reel message. */
export function markChatReelTake(file: File): void {
  console.debug(`[chat-reel] ${file.name}: marked as a reel message`);
  reelTakes.add(file);
}

/** Whether the chat camera filmed `file` as a reel message. */
export function isChatReelTake(file: File): boolean {
  return reelTakes.has(file);
}
