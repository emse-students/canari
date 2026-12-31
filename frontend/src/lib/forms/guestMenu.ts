/**
 * A MENU PER GUEST, the page's half (`apps/social-service/src/forms/guest-menu.ts`, G-SEATS leftover,
 * owner 2026-12-27). A single-choice or drop-down question marked `quotaPerGuest` is answered with
 * ONE option PER SEAT, as a list in seat order (the respondent first, then the guests). The SERVER
 * judges the list (its length, the options, the places of a limited option); this file only shapes
 * what the page draws and sends.
 */

/** The part of a question these helpers read. */
interface MenuItem {
  type?: string;
  quotaPerGuest?: boolean;
  options?: ReadonlyArray<{ priceModifier?: number; other?: boolean }> | null;
}

/** Whether a question asks one option per seat. */
export function isGuestMenu(item: MenuItem): boolean {
  return item.quotaPerGuest === true && (item.type === 'single_choice' || item.type === 'dropdown');
}

/**
 * Whether the editor may offer the mark: a priced option or an "Autre" would break it (the server
 * refuses both, `FORM_GUEST_MENU_CONFIG`), so the switch is shut while either exists.
 */
export function guestMenuAllowed(item: MenuItem): boolean {
  const options = item.options ?? [];
  return !options.some((option) => (option.priceModifier ?? 0) > 0 || option.other === true);
}

/** The mark a save sends: only where it holds, so the server's refusal is never provoked by the page. */
export function guestMenuPayload(item: MenuItem): { quotaPerGuest: true } | Record<string, never> {
  return isGuestMenu(item) && guestMenuAllowed(item) ? { quotaPerGuest: true } : {};
}

/** The answer resized to `seats` picks: the first ones kept, new seats empty. */
export function resizeGuestMenu(value: unknown, seats: number): string[] {
  const kept = Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : typeof value === 'string' && value !== ''
      ? [value]
      : [];
  const out = kept.slice(0, seats);
  while (out.length < seats) out.push('');
  return out;
}

/** Whether every seat has a pick: a half-filled menu is no answer, and is never sent. */
export function guestMenuComplete(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((v) => typeof v === 'string' && v !== '')
  );
}

/**
 * The seat labels shown above each pick: the respondent ("you"), then each guest by the name typed
 * (or "Guest n" while it is empty).
 */
export function seatLabelsOf(
  seats: number,
  guestNames: readonly string[],
  words: { you: string; guest: (n: number) => string }
): string[] {
  const labels = [words.you];
  for (let i = 0; i < seats - 1; i += 1) {
    const name = guestNames[i]?.trim();
    labels.push(name ? name : words.guest(i + 1));
  }
  return labels;
}
