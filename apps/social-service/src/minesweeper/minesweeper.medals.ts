/**
 * THE PROFILE STRIP OF FIVE MEDALS (owner, 2026-12-19, docs/wiki/decisions/2026-12-17/minesweeper-medals-mockup.md): the
 * medals a player puts forward on their profile are chosen by them, the five RAREST they hold by default, and any medal
 * can be hidden from the other members. Pure functions, so the rule is read and tested in one place.
 */

/** How many medals the profile strip holds. */
export const STRIP_SIZE = 5;

/** What a player stored: their chosen strip (null = the default) and the medals they hide from the others. */
export interface MedalChoice {
  strip: readonly string[] | null;
  masked: readonly string[];
}

/** The share of players holding each achievement, in percent (a missing id is the rarest: held by nobody known). */
export type RarityShares = Readonly<Record<string, number>>;

/**
 * The ids of the strip to draw. `earnedIds` is what the player holds (any tier, any order), `catalogueOrder` breaks a tie
 * between two equally rare medals, deterministically. A chosen strip keeps its own order and drops what is no longer
 * held or is hidden from this viewer; with no choice the default is the rarest unhidden ones, for the player as for the others. `forViewer` is true for
 * another member (hidden medals are dropped), false for the player's own view (their strip shows what they chose).
 */
export function resolveStrip(
  earnedIds: readonly string[],
  choice: MedalChoice,
  rarity: RarityShares,
  catalogueOrder: readonly string[],
  forViewer: boolean
): string[] {
  const held = new Set(earnedIds);
  const hidden = new Set(forViewer ? choice.masked : []);
  const usable = (id: string) => held.has(id) && !hidden.has(id);
  if (choice.strip) {
    return [...new Set(choice.strip)].filter(usable).slice(0, STRIP_SIZE);
  }
  const position = (id: string) => {
    const at = catalogueOrder.indexOf(id);
    return at < 0 ? catalogueOrder.length : at;
  };
  const masked = new Set(choice.masked);
  return [...held]
    .filter((id) => !masked.has(id))
    .sort((a, b) => (rarity[a] ?? 0) - (rarity[b] ?? 0) || position(a) - position(b))
    .slice(0, STRIP_SIZE);
}

/** A held share as the API gives it: percent with one decimal. */
export function sharePercent(holders: number, players: number): number {
  if (players <= 0) return 0;
  return Math.round((holders / players) * 1000) / 10;
}
