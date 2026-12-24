import { Log } from '$lib/utils/Log';
import { CONFIRMATION_BLOCK_TYPE, SECTION_BLOCK_TYPE } from './formBlocks';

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
 * Cuts `items` into pages at each section. A leading page with no item at all (a form that opens on
 * a section) is dropped, so the first page always holds something; a section with nothing under it
 * is a page of its own heading, kept: the organiser put it there.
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
  if (pages.length > 1 && pages[0].items.length === 0) pages.shift();
  return pages;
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
  const clamped = Math.max(0, Math.min(index, count - 1));
  if (clamped !== index) Log.d('formPages', `page ${index} of ${count} clamped to ${clamped}`);
  return clamped;
}

/** The confirmation message of a form, or null: at most one is stored. */
export function confirmationOf<T extends PagedItem>(
  items: readonly T[] | null | undefined
): T | null {
  return (items ?? []).find((item) => item.type === CONFIRMATION_BLOCK_TYPE) ?? null;
}
