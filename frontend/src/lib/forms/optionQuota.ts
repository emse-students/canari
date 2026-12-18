/**
 * THE CLIENT'S SIDE OF A QUOTA PER OPTION (G-QUOTA, 2026-12-17; the server's rule is
 * `apps/social-service/src/forms/option-quota.ts`).
 *
 * The server counts and refuses; this file only reads what a manager typed and what the page was
 * told. It never counts places itself: whether an option is full is `fullOptions` from the form's
 * `check` / public read, so the page and the 400 (`OPTION_FULL`) are one fact.
 */

/** The largest quota a manager may set, as the server's `OPTION_QUOTA_MAX`. */
export const OPTION_QUOTA_MAX = 100000;

/** The code of the 400 a pick of a full option gets, as the server's `OPTION_FULL`. */
export const OPTION_FULL = 'OPTION_FULL';

/** An option the server reports without a place left: the question and the option ids. */
export interface FullOption {
  itemId: string;
  optionId: string;
}

/**
 * The quota to send for what a field holds: a whole number from 1 to the maximum, or `undefined` so
 * the key is left out (an empty field, zero, a fraction, text: no limit, never a silent 0 places).
 */
export function quotaPayload(raw: unknown): number | undefined {
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= OPTION_QUOTA_MAX
    ? (value as number)
    : undefined;
}

/** Whether any option of the questions is limited: what the option rule reads (`formOptionRules.ts`). */
export function hasOptionQuota(
  items: ReadonlyArray<{ options?: ReadonlyArray<{ quota?: number | null }> | null }>
): boolean {
  return items.some((item) =>
    (item.options ?? []).some((option) => quotaPayload(option.quota) !== undefined)
  );
}

/** Whether `optionId` of question `itemId` has no place left, from the list the server sent. */
export function isOptionFull(
  full: ReadonlyArray<FullOption> | undefined,
  itemId: string,
  optionId: string | undefined
): boolean {
  if (!optionId) return false;
  return (full ?? []).some((f) => f.itemId === itemId && f.optionId === optionId);
}

/**
 * Whether the page must shut an option: the server reports it full AND the person does not already
 * hold a place of it (`held`, the answer being changed). A pick already held stays whatever the
 * count says, as the server's edit keeps it (`assertOptionPlaces`).
 */
export function isOptionShutFor(
  full: ReadonlyArray<FullOption> | undefined,
  itemId: string,
  optionId: string | undefined,
  held: Record<string, unknown> | null | undefined
): boolean {
  if (!isOptionFull(full, itemId, optionId)) return false;
  const mine = held?.[itemId];
  const picks = typeof mine === 'string' ? [mine] : Array.isArray(mine) ? mine : [];
  return !picks.includes(optionId);
}
