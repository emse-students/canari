import { itemNumber } from './mailWatchCursor';
import type { MessageSummary, Page } from './mailTypes';

/**
 * THE PURE RULES OF THE LIST OF THE MAIL NOTICES THE PAGE SHOWS (iOS), with no platform import, so
 * the watcher and its tests read them without the notification layer
 * (docs/wiki/mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01). The same
 * rules as Android's native list (`mail/MailShown.kt`, `MailShownTest`); the file, the lock and the
 * take-down are `mailShownNotices.ts`.
 */

/**
 * What one read posts: one notice per mail, or - beyond `MAX_SINGLE_NOTICES` (`mailNotify.ts`) - ONE
 * flood notice standing for all of them. Decided in ONE place (`mailNotify.ts`), read by the post and
 * by the list, so the two can never disagree on which notice a mail has.
 */
export interface MailNoticePlan {
  kind: 'single' | 'flood';
  /** The item ids the notices stand for, in the read's order (newest first). */
  ids: number[];
}

/** The list: the single notices shown, and the mails the ONE flood notice stands for. */
export interface MailShownList {
  ids: number[];
  flood: number[];
}

/**
 * The most ids each half of the list follows - Android's `MAIL_SHOWN_CAP` and the delta's page size.
 * A single notice beyond it pushes the OLDEST out, and that one's notice is taken down with it, so
 * the list is always every notice the page may still be showing. A flood beyond it follows its
 * newest mails only: its notice goes once those are read.
 */
export const MAIL_SHOWN_CAP = 50;

/** The version of the list's text: another version is read as an empty list. */
const SHOWN_VERSION = 1;

export const EMPTY_SHOWN_LIST: MailShownList = { ids: [], flood: [] };

/** The positive safe integers of `value`, each once; anything else dropped. */
function idsOf(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.filter((v): v is number => Number.isSafeInteger(v) && v > 0))];
}

/**
 * The list `raw` holds; `null` when there is text that is not a list of this version (the caller says
 * so, and reads it as empty). No text is the empty list.
 */
export function mailShownRead(raw: string | null): MailShownList | null {
  if (raw === null) return EMPTY_SHOWN_LIST;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const o = parsed as { v?: unknown; ids?: unknown; flood?: unknown } | null;
  if (o?.v !== SHOWN_VERSION) return null;
  const ids = idsOf(o.ids);
  const flood = idsOf(o.flood ?? []);
  return ids && flood ? { ids, flood } : null;
}

/** The list's text. */
export function mailShownText(list: MailShownList): string {
  return JSON.stringify({ v: SHOWN_VERSION, ids: list.ids, flood: list.flood });
}

/** Every listed id, each once: what one recheck asks about. */
export function mailShownListed(list: MailShownList): number[] {
  return [...new Set([...list.ids, ...list.flood])];
}

/** The list once `plan` is posted, and the single notices pushed out beyond `cap` (to take down). */
export function mailShownAdded(
  list: MailShownList,
  plan: MailNoticePlan,
  cap = MAIL_SHOWN_CAP
): { list: MailShownList; pushedOut: number[] } {
  if (plan.kind === 'flood') {
    // The new flood notice REPLACES the last one: it stands for these mails, the newest first.
    return { list: { ids: list.ids, flood: plan.ids.slice(0, cap) }, pushedOut: [] };
  }
  const all = [...new Set([...list.ids.filter((id) => !plan.ids.includes(id)), ...plan.ids])];
  const over = Math.max(0, all.length - cap);
  return { list: { ids: all.slice(over), flood: list.flood }, pushedOut: all.slice(0, over) };
}

/**
 * Which of `listed` to take down, from `answer` (the page `shownCheckRequest` asked for): every
 * one not unread in it. `null` when the answer cannot prove it - a page that says more is held on the
 * server left unread mails it did not list, and none may be taken down on that word.
 */
export function mailShownCheckOf(
  listed: readonly number[],
  answer: Page<MessageSummary>
): number[] | null {
  if (answer.hasMore) return null;
  const unread = new Set(
    answer.items
      .filter((m) => m.flags.unread)
      .map((m) => itemNumber(m.id))
      .filter((n): n is number => n !== null)
  );
  return listed.filter((id) => !unread.has(id));
}

/**
 * The list once `gone` (read, deleted or moved) left it: the single notices to take down, and
 * whether the flood notice goes - once NONE of the mails it stands for is left.
 */
export function mailShownCleared(
  list: MailShownList,
  gone: readonly number[]
): { list: MailShownList; takeDown: number[]; floodGone: boolean } {
  const left = (ids: number[]) => ids.filter((id) => !gone.includes(id));
  const flood = left(list.flood);
  return {
    list: { ids: left(list.ids), flood },
    takeDown: list.ids.filter((id) => gone.includes(id)),
    floodGone: list.flood.length > 0 && flood.length === 0,
  };
}
