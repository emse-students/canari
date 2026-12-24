import { CONFIRMATION_BLOCK_TYPE, SECTION_BLOCK_TYPE } from './formBlocks';
import { FORM_ANSWER_FORMAT_INVALID, FORM_BLOCK_INVALID } from './answerBounds';

/**
 * THE PAGES OF A FORM BEING FILLED IN (G-SECTIONS, 2026-12-24): the visible items cut at each
 * `section_block`. The first page holds what precedes the first section (it has no section of its
 * own), every later page starts with its section, whose title and intro head it. A form with no
 * section is ONE page and is drawn exactly as before.
 *
 * Pages are a presentation only: every item stays in the DOM and in the answers (a page not shown is
 * `hidden`), so validation, pricing, conditions and the send read the same whole form as ever. A
 * `confirmation_block` is no page content at all: it is what is shown once the answer is sent.
 */

/** The part of an item the paging reads. */
interface PagedItem {
  id: string;
  type?: string;
}

/** One page: its section (null on the leading page) and the items under it, blocks included. */
export interface FormPage<T extends PagedItem> {
  /** A stable key for the keyed each: the section's id, `first` for the leading page. */
  key: string;
  section: T | null;
  items: T[];
}

/**
 * Cuts `items` into pages at each section. A page with no item under it is dropped - a leading page
 * (a form that opens on a section) and a section whose items a condition hid or that has none - so
 * a reader never meets an empty page. The one exception is a form with no item at all: it keeps its
 * single (empty) page.
 */
export function pagesOf<T extends PagedItem>(items: readonly T[]): FormPage<T>[] {
  const pages: FormPage<T>[] = [{ key: 'first', section: null, items: [] }];
  for (const item of items) {
    if (item.type === CONFIRMATION_BLOCK_TYPE) continue;
    if (item.type === SECTION_BLOCK_TYPE) {
      pages.push({ key: item.id, section: item, items: [] });
      continue;
    }
    pages[pages.length - 1].items.push(item);
  }
  const kept = pages.filter((page) => page.items.length > 0);
  return kept.length > 0 ? kept : pages.slice(0, 1);
}

/** The index of the page holding item `id`, or -1 (a section's own id is its page). */
export function pageIndexOf<T extends PagedItem>(
  pages: readonly FormPage<T>[],
  id: string
): number {
  return pages.findIndex((page) => page.section?.id === id || page.items.some((i) => i.id === id));
}

/** `index` kept inside `[0, count - 1]`: a page that disappeared (a condition) never strands the reader. */
export function clampPage(index: number, count: number): number {
  return Math.max(0, Math.min(index, count - 1));
}

/**
 * The index of the page the reader is on. The reader is tracked by the page's KEY, so a condition
 * that adds or removes an EARLIER page does not move them; when the page itself is gone the last
 * known index is kept inside the range (`clampPage`). A null key is the first page.
 */
export function resolvePage<T extends PagedItem>(
  pages: readonly FormPage<T>[],
  key: string | null,
  lastIndex: number
): number {
  if (key === null) return 0;
  const found = pages.findIndex((page) => page.key === key);
  return found >= 0 ? found : clampPage(lastIndex, pages.length);
}

/**
 * The page of the question a server refusal names: only the two refusals that point at ONE item
 * (`FORM_ANSWER_FORMAT_INVALID`, `FORM_BLOCK_INVALID`) count, so the page can show where the fault is.
 * -1 for any other refusal or an item on no page.
 */
export function pageIndexOfRefusal<T extends PagedItem>(
  pages: readonly FormPage<T>[],
  code: string | null,
  itemId: string | null
): number {
  if (!itemId || (code !== FORM_ANSWER_FORMAT_INVALID && code !== FORM_BLOCK_INVALID)) return -1;
  return pageIndexOf(pages, itemId);
}

/** The DOM id of a page's container (the focus target after a page change). */
export function pageDomId(key: string): string {
  return `form-page-${key}`;
}

/** Whether the reader asked the system for less motion (a smooth scroll is then an instant one). */
export function scrollBehavior(): ScrollBehavior {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth';
}

/** The confirmation message of a form, or null: at most one is stored. */
export function confirmationOf<T extends PagedItem>(
  items: readonly T[] | null | undefined
): T | null {
  return (items ?? []).find((item) => item.type === CONFIRMATION_BLOCK_TYPE) ?? null;
}
