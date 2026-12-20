/**
 * THE CHAT KEPT WITH A REPLAY, CLIENT SIDE (docs/wiki/live-replays.md, "The chat is kept with the replay").
 *
 * The server hands the lines back SEALED under the live key the replay route returned, each with its place
 * on the replay's arrival clock (`atMs`). This file loads them (every page, opened one by one) and answers
 * the only question the player asks: which are the last lines at or before this moment. Pure apart from the
 * two injected calls, no clock, no timer: a seek asks again with its new moment and gets the same answer
 * whatever was shown before, which is what "redraws the last lines deterministically" means.
 *
 * A line that does not open (tampered, another live's, out of format) is dropped and logged, never shown;
 * the text of a line is never logged.
 */
import type { LiveReplayChatPage } from './types';
import { openLiveChatMessage } from './liveChatCrypto';

/** One kept line, opened. */
export interface ReplayChatLine {
  id: string;
  authorId: string;
  text: string;
  atMs: number;
}

/** How many lines the overlay draws at once (the last ones at or before the playhead). */
export const REPLAY_CHAT_VISIBLE = 6;

/** The most pages one load walks: 200 lines a page, so a chat longer than this is cut, and said so. */
export const REPLAY_CHAT_MAX_PAGES = 100;

export interface LoadReplayChatDeps {
  fetchPage(from: number | undefined): Promise<LiveReplayChatPage>;
  open: typeof openLiveChatMessage;
}

/**
 * Every kept line of a replay, opened, ascending by `atMs` (ties by id, so the order is total). Paging
 * ends by proof: `nextFrom` null, or a cursor that did not advance (a server that repeats itself), or the
 * page cap - each logged. A page that fails to load throws: the caller shows no chat rather than half of it.
 */
export async function loadReplayChat(
  liveId: string,
  keyHex: string,
  deps: LoadReplayChatDeps
): Promise<ReplayChatLine[]> {
  console.debug(`[LIVE_REPLAY] chat of ${liveId}: loading`);
  const lines: ReplayChatLine[] = [];
  let from: number | undefined;
  let dropped = 0;
  for (let page = 0; page < REPLAY_CHAT_MAX_PAGES; page++) {
    const got = await deps.fetchPage(from);
    for (const raw of got.lines) {
      try {
        const text = await deps.open(keyHex, liveId, raw.clientId, raw.authorId, raw.sealed);
        lines.push({ id: raw.id, authorId: raw.authorId, text, atMs: raw.atMs });
      } catch (e) {
        dropped++;
        console.warn(
          `[LIVE_REPLAY] chat of ${liveId}: a line did not open (${e instanceof Error ? e.name : typeof e})`
        );
      }
    }
    if (got.nextFrom === null) break;
    if (from !== undefined && got.nextFrom <= from) {
      console.warn(`[LIVE_REPLAY] chat of ${liveId}: cursor did not advance, stopping at ${from}`);
      break;
    }
    from = got.nextFrom;
    if (page === REPLAY_CHAT_MAX_PAGES - 1) {
      console.warn(`[LIVE_REPLAY] chat of ${liveId}: cut at ${REPLAY_CHAT_MAX_PAGES} pages`);
    }
  }
  lines.sort((a, b) => a.atMs - b.atMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  console.debug(`[LIVE_REPLAY] chat of ${liveId}: ${lines.length} line(s), ${dropped} dropped`);
  return lines;
}

/**
 * The last `max` lines at or before `arrivalMs`, oldest first. A binary search over the sorted list: a pure
 * function of (lines, arrivalMs), so a seek backwards drops the lines it went past and a seek forwards
 * shows the ones before its target, never a leftover of where it was. `null` (the position is unknown
 * yet) draws nothing.
 */
export function replayChatWindow(
  lines: readonly ReplayChatLine[],
  arrivalMs: number | null,
  max: number = REPLAY_CHAT_VISIBLE
): ReplayChatLine[] {
  if (arrivalMs === null || lines.length === 0) return [];
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].atMs <= arrivalMs) lo = mid + 1;
    else hi = mid;
  }
  return lines.slice(Math.max(0, lo - max), lo);
}
