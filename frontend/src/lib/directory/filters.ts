/**
 * THE DIRECTORY'S FILTER MODEL: one value for what the reader asked, the request it becomes, and the
 * count of what is active.
 *
 * Kept out of the page so the three questions a screen keeps asking - "is there anything to search
 * for", "what do I send", "is anything active" - have ONE answer each, tested without a DOM.
 * The server refuses a request with no criterion (`USER_SEARCH_FILTER_REQUIRED`, a name needs two
 * characters), so {@link hasCriteria} is the same rule read on the client: a request the server is
 * certain to refuse is never made to learn that (docs/wiki/profiles-and-access.md, D18).
 */
import type { Campus, Post } from '$lib/profile/miconnectProfile';
import { lastPromoYear } from '$lib/pricing/criteriaOptions';

/** What the reader typed and picked. Empty strings mean "no criterion". */
export interface DirectoryFilters {
  query: string;
  /** The raw promo field: a number, or `''`/`null` when empty (a number input yields `null` when cleared). */
  promo: number | string | null;
  formation: string;
  associationId: string;
  campus: Campus | '';
  post: Post | '';
}

/** The filters of an untouched screen. */
export function emptyFilters(): DirectoryFilters {
  return { query: '', promo: '', formation: '', associationId: '', campus: '', post: '' };
}

/** The shortest name the server searches (`UsersService.directory`). */
const MIN_NAME_LENGTH = 2;
/** Mirrors `DirectoryQueryDto` (core-service `user.dto.ts`): a request outside them is refused with a 400. */
const MAX_QUERY_LENGTH = 200;
const MIN_PROMO = 1816;

/**
 * The name a search actually carries for what is typed: the trimmed words when the server would
 * search them, `''` when they are too short. The ONE answer for the paced search, the comparison
 * with what is already searched, a submit and a picked chip, so a first letter or a space never
 * re-runs a search that would carry the same name.
 */
export function effectiveName(draft: string): string {
  const words = draft.trim();
  return words.length >= MIN_NAME_LENGTH ? words : '';
}

/** The promo as a number, or `undefined` when the field is empty or not a valid year (integer >= 1816). */
export function promoOf(filters: DirectoryFilters): number | undefined {
  if (filters.promo === '' || filters.promo == null) return undefined;
  const n = Number(filters.promo);
  return Number.isInteger(n) && n >= MIN_PROMO ? n : undefined;
}

/**
 * The fields whose content the server would refuse; empty means the request may be made. The
 * formation is a closed picker over `FORMATIONS`, so it can never be an over-long free text.
 */
export type FilterIssues = Partial<Record<'query' | 'promo', true>>;

/** What is wrong with the filters, by field: the same limits as the server's DTO, never learned by a 400. */
export function filterIssues(filters: DirectoryFilters): FilterIssues {
  const issues: FilterIssues = {};
  if (filters.query.trim().length > MAX_QUERY_LENGTH) issues.query = true;
  const rawPromo = filters.promo;
  if (rawPromo !== '' && rawPromo != null && promoOf(filters) === undefined) issues.promo = true;
  return issues;
}

/** True when the server would answer: a name of two characters, or any one valid filter, and nothing it refuses. */
export function hasCriteria(filters: DirectoryFilters): boolean {
  if (Object.keys(filterIssues(filters)).length > 0) return false;
  return (
    filters.query.trim().length >= MIN_NAME_LENGTH ||
    promoOf(filters) !== undefined ||
    filters.formation.trim().length > 0 ||
    filters.associationId !== '' ||
    filters.campus !== '' ||
    filters.post !== ''
  );
}

/** `filters` with every criterion cleared except the name: the chips' "clear" action. */
export function withoutFilters(filters: DirectoryFilters): DirectoryFilters {
  return { ...emptyFilters(), query: filters.query };
}

/** How many filters (never the name) are set: shows "clear all" only when there is something to clear. */
export function activeFilterCount(filters: DirectoryFilters): number {
  return [
    promoOf(filters) !== undefined,
    filters.formation.trim() !== '',
    filters.associationId !== '',
    filters.campus !== '',
    filters.post !== '',
  ].filter(Boolean).length;
}

/** The oldest promo the directory menu offers. */
export const DIRECTORY_FIRST_PROMO_YEAR = 1980;

/**
 * The directory's promo menu, newest first: from `lastPromoYear` (a promo is an ENTRY year, so none
 * lies ahead of the current one) down to 1980.
 */
export function directoryPromoYears(now: Date = new Date()): number[] {
  const last = lastPromoYear(now);
  return Array.from({ length: last - DIRECTORY_FIRST_PROMO_YEAR + 1 }, (_, i) => last - i);
}
