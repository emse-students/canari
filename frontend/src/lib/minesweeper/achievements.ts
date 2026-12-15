/**
 * The minesweeper achievements on the client (owner, 2026-12-15; charter principle 3: nothing here pushes, nags or
 * counts a streak). The SERVER judges and awards them from a verified ranked win; this file only NAMES what it sends
 * (ids and tiers, never a label) and groups it for display.
 *
 * Secret ones (`secret`) are shown as a locked placeholder until earned: the server sends only HOW MANY are locked.
 * Their id, name and criterion live on the SERVER ONLY and arrive as `label` and `criterion` once earned
 * ([decision](docs/wiki/decisions/2026-12-15/minesweeper-achievements-secret-text-lives-on-the-server.md)): this
 * file and the Paraglide messages carry none of them (`achievementsSecretText.test.ts` fails otherwise).
 */
import { m } from '$lib/paraglide/messages';

/** One earned achievement, as `GET minesweeper/achievements` lists it. */
export interface EarnedMinesweeperAchievement {
  id: string;
  /** 0 for an achievement with no tiers, 1 bronze, 2 silver, 3 gold otherwise. */
  tier: number;
  earnedAt: string;
  secret: boolean;
  /** The name and criterion of an EARNED secret achievement, in the language asked for: sent by the server only. */
  label?: string;
  criterion?: string;
}

/** What a client may learn of a player's achievements: the earned ones, and a COUNT of the secret ones still locked. */
export interface MinesweeperAchievementsView {
  earned: EarnedMinesweeperAchievement[];
  lockedSecrets: number;
}

/** What a ranked submit announces for the win just verified (the end-of-game banner reads it). */
export interface UnlockedAchievement {
  id: string;
  tier: number;
  /** Set (with `criterion`) only for a secret achievement this win earned. */
  label?: string;
  criterion?: string;
}

/** The four sections of the profile, in the owner's order. */
export type AchievementFamily = 'fun' | 'time' | 'steady' | 'rare';
export const ACHIEVEMENT_FAMILIES: readonly AchievementFamily[] = ['fun', 'time', 'steady', 'rare'];

/** The icon a card draws (a `@lucide/svelte` component name, resolved by the card). */
export type AchievementIconName =
  | 'Dices'
  | 'Flag'
  | 'Timer'
  | 'Medal'
  | 'Sparkles'
  | 'Crown'
  | 'Award';

interface AchievementEntry {
  family: AchievementFamily;
  icon: AchievementIconName;
  name: () => string;
  /** The criterion, worded for the earned `tier` (0 when the achievement has no tiers). */
  describe: (tier: number) => string;
}

/** Cumulative guesses and win-time minutes behind each tier: the wording only, the server holds the real limits. */
const GAMBLE_COUNT = [0, 1, 10, 50];
const SPEED_MINUTES = [0, 10, 5, 3];

/** Where an earned secret achievement is drawn: it has no entry here, only what the server sent. */
const SECRET_FAMILY: AchievementFamily = 'rare';
const SECRET_ICON: AchievementIconName = 'Award';

const CATALOGUE: Record<string, AchievementEntry> = {
  gamble: {
    family: 'fun',
    icon: 'Dices',
    name: () => m.minesweeper_ach_gamble_name(),
    describe: (tier) =>
      m.minesweeper_ach_gamble_desc({ count: String(GAMBLE_COUNT[tier] ?? GAMBLE_COUNT[1]) }),
  },
  pacifist: {
    family: 'fun',
    icon: 'Flag',
    name: () => m.minesweeper_ach_pacifist_name(),
    describe: () => m.minesweeper_ach_pacifist_desc(),
  },
  speed: {
    family: 'time',
    icon: 'Timer',
    name: () => m.minesweeper_ach_speed_name(),
    describe: (tier) =>
      m.minesweeper_ach_speed_desc({ minutes: String(SPEED_MINUTES[tier] ?? SPEED_MINUTES[1]) }),
  },
  centurion: {
    family: 'steady',
    icon: 'Medal',
    name: () => m.minesweeper_ach_centurion_name(),
    describe: () => m.minesweeper_ach_centurion_desc(),
  },
  flawless: {
    family: 'rare',
    icon: 'Sparkles',
    name: () => m.minesweeper_ach_flawless_name(),
    describe: () => m.minesweeper_ach_flawless_desc(),
  },
  promo_first: {
    family: 'rare',
    icon: 'Crown',
    name: () => m.minesweeper_ach_promo_first_name(),
    describe: () => m.minesweeper_ach_promo_first_desc(),
  },
};

/** A card to draw: one earned achievement at its HIGHEST tier. */
export interface AchievementCard {
  id: string;
  tier: number;
  family: AchievementFamily;
  icon: AchievementIconName;
  name: string;
  description: string;
  secret: boolean;
}

/** Whether this client knows `id` (an id a newer server sends before this build knows it is skipped, and logged). */
export function isKnownAchievement(id: string): boolean {
  return Object.hasOwn(CATALOGUE, id);
}

/** The display data of one achievement, or null for an id this build does not know. */
export function achievementCard(
  item: EarnedMinesweeperAchievement | UnlockedAchievement
): AchievementCard | null {
  if (!isKnownAchievement(item.id)) {
    // A secret achievement is unknown to the client by design: the server names it once earned.
    if (item.label) {
      return {
        id: item.id,
        tier: item.tier,
        family: SECRET_FAMILY,
        icon: SECRET_ICON,
        name: item.label,
        description: item.criterion ?? '',
        secret: true,
      };
    }
    console.warn('[minesweeper] unknown achievement id skipped', item.id);
    return null;
  }
  const entry = CATALOGUE[item.id];
  return {
    id: item.id,
    tier: item.tier,
    family: entry.family,
    icon: entry.icon,
    name: entry.name(),
    description: entry.describe(item.tier),
    secret: 'secret' in item ? item.secret : false,
  };
}

/** One item per id, at its highest tier (a gold win also holds the bronze and the silver it beat). */
export function highestTiers<T extends { id: string; tier: number }>(items: readonly T[]): T[] {
  const best = new Map<string, T>();
  for (const item of items) {
    const held = best.get(item.id);
    if (!held || item.tier > held.tier) best.set(item.id, item);
  }
  return [...best.values()];
}

/** The cards of a view, grouped by family in the owner's order; an empty family is left out. */
export function groupAchievements(
  earned: readonly EarnedMinesweeperAchievement[]
): { family: AchievementFamily; cards: AchievementCard[] }[] {
  const cards = highestTiers(earned)
    .map((item) => achievementCard(item))
    .filter((c): c is AchievementCard => c !== null);
  return ACHIEVEMENT_FAMILIES.map((family) => ({
    family,
    cards: cards.filter((c) => c.family === family),
  })).filter((g) => g.cards.length > 0);
}

/** The family section title. */
export function familyLabel(family: AchievementFamily): string {
  switch (family) {
    case 'fun':
      return m.minesweeper_ach_family_fun();
    case 'time':
      return m.minesweeper_ach_family_time();
    case 'steady':
      return m.minesweeper_ach_family_steady();
    case 'rare':
      return m.minesweeper_ach_family_rare();
  }
}

/** The tier chip text (bronze, silver, gold), or null for an achievement with no tiers. */
export function tierLabel(tier: number): string | null {
  if (tier === 1) return m.minesweeper_ach_tier_bronze();
  if (tier === 2) return m.minesweeper_ach_tier_silver();
  if (tier === 3) return m.minesweeper_ach_tier_gold();
  return null;
}
