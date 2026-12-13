/**
 * THE PREVIEW OF A SALON ROW THAT HAS NO PROVABLE ONE, FETCHED FOR THE ROWS ACTUALLY SHOWN (owner,
 * 2026-12-13; charter principle 1: a deleted message does not live on in a preview).
 *
 * WHAT IS FETCHED. ONE request per shown salon: `GET /api/channels/<id>/messages?limit=1`. The server
 * fills a page with `limit` non-silent rows and then adds EVERY silent row (an edit, a reaction, a
 * membership notice) not older than the oldest of them, so with `limit=1` the answer is exactly the
 * salon's TAIL: its newest visible message and everything written after it, up to the server's newest
 * row at that instant. The endpoint only reads (no read mark, no unread change, no "seen"; its one
 * write is the idempotent auto-unpin of an expired poll that every open does). A hard-deleted row is
 * gone from the server, so it cannot be in the answer.
 *
 * WHAT IS PROVEN, and what is not:
 *  - EVERY ROW OF THE TAIL WAS DECRYPTED (`decodeChannelMessagePage`, the same code the salon open
 *    runs: Graine seeds, no ratchet, no key written; a row whose seed is missing is only deferred, the
 *    seed is not asked for). One row that stays unreadable could be the edit of the message, so the
 *    line is then EMPTY - never the pre-edit text.
 *  - THE TEXT IS THE CURRENT ONE: the edits that name the message are applied in `editedAt` order by
 *    the same authorship rule everything else uses (`applyChannelEdits`); reactions change no text.
 *  - THE ANSWER IS CURRENT while the ledger says so (`salonTailLedger.svelte.ts`): asked with the
 *    stream up, nothing of the salon moved live while it was on the wire, withdrawn on a live delete,
 *    edit or new message and on a stream drop. The server names no row id here: "every row up to the
 *    server's newest" is the page itself, and the stream carries whatever came after.
 *  - NOT PROVEN, so empty: an unreadable tail row, a notice as the newest message, no visible message,
 *    a request that failed.
 */
import type { ChannelMessageRow } from '$lib/services/ChannelService';
import type { ChatMessage } from '$lib/types';
import { applyChannelEdits, type DecodedChannelEdit } from '$lib/utils/chat/channelEdit';
import type { DecodedChannelRow } from '$lib/utils/chat/channelCrypto';
import {
  abandonTailFetch,
  beginTailFetch,
  landTailLine,
  noteTailFailure,
  type FetchedSalonLine,
} from '$lib/utils/chat/salonTailLedger.svelte';

/** How a request for one salon ended, for the caller's log and the tests. */
export type SalonTailOutcome = 'skipped' | 'proven' | 'empty' | 'dropped' | 'failed';

/**
 * The line a fetched tail proves, or null with the reason why it proves none.
 *
 * @param rows the page as the server answered it, newest first
 * @param decoded the decoded form of each row, at the same position (null: not readable)
 */
export function tailLineOf(
  rows: readonly ChannelMessageRow[],
  decoded: readonly (DecodedChannelRow | null)[],
  log: (line: string) => void
): { line: FetchedSalonLine | null; why: string } {
  const bodyAt = rows.findIndex((r) => r.silent !== true);
  if (bodyAt === -1) return { line: null, why: 'no visible message in the tail' };
  // EVERY row of the tail must have been read: an unreadable one may be the edit of the message.
  const unreadable = decoded.findIndex((d) => d === null);
  if (unreadable !== -1) {
    return {
      line: null,
      why: `row ${String(rows[unreadable].id).slice(0, 8)} of the tail is unreadable here, so the current text is not proven`,
    };
  }
  const body = decoded[bodyAt];
  if (!body || body.kind !== 'message' || body.message.isSystem) {
    return { line: null, why: 'the newest visible row is not a message' };
  }
  const m = body.message;
  const target: ChatMessage = {
    id: m.id,
    senderId: m.senderId,
    content: m.content,
    timestamp: m.timestamp,
    ...(m.serverTimestamp !== undefined ? { serverTimestamp: m.serverTimestamp } : {}),
    isOwn: m.isOwn,
    isSystem: false,
  };
  const edits: DecodedChannelEdit[] = [];
  for (const d of decoded)
    if (d?.kind === 'edit' && d.edit.targetMessageId === m.id) edits.push(d.edit);
  const [current] = applyChannelEdits([target], edits, log);
  return { line: { messageId: m.id, content: current.content }, why: 'proven' };
}

/**
 * Fetches, decrypts and proves the tail of ONE salon, and lands it in the ledger. Never throws: a
 * failure leaves the line empty (no fallback text) and is logged.
 *
 * @param input.listMessages the page request (`channelService.listMessages`)
 * @param input.decodePage the page decoder (`decodeChannelMessagePage`)
 */
export async function fetchSalonTailPreview<T extends { report(): void }>(input: {
  salonKey: string;
  userIdLower: string;
  listMessages: (rawChannelId: string, limit: number) => Promise<ChannelMessageRow[]>;
  decodePage: (
    rawChannelId: string,
    rows: readonly ChannelMessageRow[],
    userIdLower: string,
    tally: T,
    deferMissingSeed: Set<number>
  ) => Promise<(DecodedChannelRow | null)[]>;
  makeTally: (rawChannelId: string) => T;
  log?: (line: string) => void;
}): Promise<SalonTailOutcome> {
  const log = input.log ?? ((line: string) => console.debug(line));
  const tag = input.salonKey.slice(0, 16);
  log(`[SALON_TAIL] ${tag} fetch requested`);
  const ticket = beginTailFetch(input.salonKey);
  if (!ticket) {
    log(
      `[SALON_TAIL] ${tag} not asked: a line stands, a request is in flight, the stream is down or this stamp was asked`
    );
    return 'skipped';
  }
  const raw = input.salonKey.replace(/^channel_/, '');
  try {
    const rows = await input.listMessages(raw, 1);
    if (!Array.isArray(rows)) throw new Error('the server answered a shape that is not a page');
    // A row whose seed is missing is deferred, never asked for: reading a preview asks nobody.
    const deferred = new Set<number>();
    const tally = input.makeTally(raw);
    const decoded = await input.decodePage(raw, rows, input.userIdLower, tally, deferred);
    tally.report();
    const { line, why } = tailLineOf(rows, decoded, (l) => log(l));
    const stands = landTailLine(ticket, line);
    if (stands) {
      log(`[SALON_TAIL] ${tag} line proven from the tail (${rows.length} row(s) decrypted)`);
      return 'proven';
    }
    if (line) return 'dropped';
    log(`[SALON_TAIL] ${tag} no line: ${why}`);
    return 'empty';
  } catch (e) {
    abandonTailFetch(ticket);
    const failure = noteTailFailure();
    const text = `[SALON_TAIL] ${tag} tail not fetched - the row keeps no line: ${String(e)}`;
    // ONE warning per stream cycle: a flaky link fails every shown row, and the repeats say nothing new.
    if (failure.first) {
      console.warn(
        failure.suppressed > 0
          ? `${text} (${failure.suppressed} earlier failure(s) not repeated)`
          : text
      );
    } else {
      log(`${text} (failure #${failure.suppressed} of this stream cycle, warned once)`);
    }
    return 'failed';
  }
}
