/**
 * The minesweeper achievements on the client (owner, 2026-12-16; charter principle 3: nothing here pushes, nags or
 * counts a streak). The SERVER judges and awards them; this file only NAMES what it sends and groups it for display.
 *
 * The 28 public achievements are drawn here (name, condition, art, tier chips). The 9 secret ones are NOT: their id,
 * name and picture live on the SERVER ONLY and arrive as `label` and `art` once earned, and a locked one is a generic
 * placeholder ([decision](docs/wiki/decisions/2026-12-16/minesweeper-achievements-catalogue-of-35.md)). Nothing in
 * this file or in the Paraglide messages names one (`achievementsSecretText.test.ts` fails otherwise).
 */
import { m } from '$lib/paraglide/messages';
import { ACHIEVEMENT_ART, ACHIEVEMENT_FAMILY } from './achievementArt';

/** One earned achievement, as `GET minesweeper/achievements` lists it. */
export interface EarnedMinesweeperAchievement {
  id: string;
  /** 0 for an achievement with no tiers, 1 bronze, 2 silver, 3 gold otherwise. */
  tier: number;
  earnedAt: string;
  secret: boolean;
  /** The name and picture of an EARNED secret achievement, in the language asked for: sent by the server only. */
  label?: string;
  art?: string;
}

/**
 * What a client may learn of a player's achievements: the earned ones, a COUNT of the locked secrets, the total, the
 * profile strip (at most five ids, never a hidden one in another member's view), the rarity of each medal (percent of
 * players) and, on one's own view only, the hidden list and whether the strip was chosen.
 */
export interface MinesweeperAchievementsView {
  earned: EarnedMinesweeperAchievement[];
  lockedSecrets: number;
  total: number;
  strip: string[];
  chosen: boolean;
  masked: string[];
  rarity: Record<string, number>;
}

/** What the ring of a medal says: a tier, a single level (navy) or a secret (violet). */
export type MedalRing = 'bronze' | 'silver' | 'gold' | 'unique' | 'secret';

/** How many medals the profile strip holds. */
export const STRIP_SIZE = 5;

/** What a ranked submit or a declaration announces for what was just unlocked. */
export interface UnlockedAchievement {
  id: string;
  tier: number;
  /** Set (with `art`) only for a secret achievement just earned. */
  label?: string;
  art?: string;
}

/** The sections of the list, in the owner's order; `secret` gathers the earned secret ones and the placeholders. */
export type AchievementFamily =
  | 'debut'
  | 'chrono'
  | 'doigte'
  | 'podium'
  | 'endurance'
  | 'defaite'
  | 'ultime'
  | 'secret';
const ACHIEVEMENT_FAMILIES: readonly AchievementFamily[] = [
  'debut',
  'chrono',
  'doigte',
  'podium',
  'endurance',
  'defaite',
  'ultime',
  'secret',
];

/** How the tier chips of a tiered achievement are worded. */
type ChipKind = 'minutes' | 'hours' | 'guesses' | 'plain';

interface AchievementEntry {
  name: () => string;
  desc: () => string;
  chips?: { kind: ChipKind; values: readonly number[] };
}

/** The 28 public achievements; the chip values are wording only, the server holds the real limits. */
const CATALOGUE: Record<string, AchievementEntry> = {
  pic_sings: {
    name: () => m.minesweeper_ach_pic_sings_name(),
    desc: () => m.minesweeper_ach_pic_sings_desc(),
  },
  first_step: {
    name: () => m.minesweeper_ach_first_step_name(),
    desc: () => m.minesweeper_ach_first_step_desc(),
  },
  kachow: {
    name: () => m.minesweeper_ach_kachow_name(),
    desc: () => m.minesweeper_ach_kachow_desc(),
    chips: { kind: 'minutes', values: [10, 5, 3] },
  },
  film: { name: () => m.minesweeper_ach_film_name(), desc: () => m.minesweeper_ach_film_desc() },
  director: {
    name: () => m.minesweeper_ach_director_name(),
    desc: () => m.minesweeper_ach_director_desc(),
  },
  gamble: {
    name: () => m.minesweeper_ach_gamble_name(),
    desc: () => m.minesweeper_ach_gamble_desc(),
    chips: { kind: 'guesses', values: [1, 5, 15] },
  },
  force: { name: () => m.minesweeper_ach_force_name(), desc: () => m.minesweeper_ach_force_desc() },
  mission: {
    name: () => m.minesweeper_ach_mission_name(),
    desc: () => m.minesweeper_ach_mission_desc(),
  },
  eyes: { name: () => m.minesweeper_ach_eyes_name(), desc: () => m.minesweeper_ach_eyes_desc() },
  magritte: {
    name: () => m.minesweeper_ach_magritte_name(),
    desc: () => m.minesweeper_ach_magritte_desc(),
  },
  infinity: {
    name: () => m.minesweeper_ach_infinity_name(),
    desc: () => m.minesweeper_ach_infinity_desc(),
    chips: { kind: 'plain', values: [10, 50, 100] },
  },
  back: { name: () => m.minesweeper_ach_back_name(), desc: () => m.minesweeper_ach_back_desc() },
  youllbeback: {
    name: () => m.minesweeper_ach_youllbeback_name(),
    desc: () => m.minesweeper_ach_youllbeback_desc(),
  },
  topgun: {
    name: () => m.minesweeper_ach_topgun_name(),
    desc: () => m.minesweeper_ach_topgun_desc(),
  },
  highlander: {
    name: () => m.minesweeper_ach_highlander_name(),
    desc: () => m.minesweeper_ach_highlander_desc(),
  },
  king: { name: () => m.minesweeper_ach_king_name(), desc: () => m.minesweeper_ach_king_desc() },
  brain: {
    name: () => m.minesweeper_ach_brain_name(),
    desc: () => m.minesweeper_ach_brain_desc(),
    chips: { kind: 'hours', values: [1, 10, 50] },
  },
  boudier: {
    name: () => m.minesweeper_ach_boudier_name(),
    desc: () => m.minesweeper_ach_boudier_desc(),
  },
  groundhog: {
    name: () => m.minesweeper_ach_groundhog_name(),
    desc: () => m.minesweeper_ach_groundhog_desc(),
  },
  rotk: { name: () => m.minesweeper_ach_rotk_name(), desc: () => m.minesweeper_ach_rotk_desc() },
  peak: { name: () => m.minesweeper_ach_peak_name(), desc: () => m.minesweeper_ach_peak_desc() },
  cheer: {
    name: () => m.minesweeper_ach_cheer_name(),
    desc: () => m.minesweeper_ach_cheer_desc(),
  },
  believe: {
    name: () => m.minesweeper_ach_believe_name(),
    desc: () => m.minesweeper_ach_believe_desc(),
  },
  phoenix: {
    name: () => m.minesweeper_ach_phoenix_name(),
    desc: () => m.minesweeper_ach_phoenix_desc(),
  },
  chill: { name: () => m.minesweeper_ach_chill_name(), desc: () => m.minesweeper_ach_chill_desc() },
  granny: {
    name: () => m.minesweeper_ach_granny_name(),
    desc: () => m.minesweeper_ach_granny_desc(),
  },
  goldmine: {
    name: () => m.minesweeper_ach_goldmine_name(),
    desc: () => m.minesweeper_ach_goldmine_desc(),
  },
  anypct: {
    name: () => m.minesweeper_ach_anypct_name(),
    desc: () => m.minesweeper_ach_anypct_desc(),
  },
};

/** The public ids in display order (the art table is generated in the owner's order). */
export const PUBLIC_ACHIEVEMENT_IDS: readonly string[] = Object.keys(ACHIEVEMENT_FAMILY);

const TIER_RINGS: readonly MedalRing[] = ['bronze', 'silver', 'gold'];

/** One tier chip: its text and whether the player holds that tier. */
interface TierChip {
  tier: number;
  text: string;
  earned: boolean;
}

/** A card to draw: one achievement, earned (at its highest tier) or still locked. */
export interface AchievementCard {
  id: string;
  family: AchievementFamily;
  /** The ring of its medal: the tier held for a tiered one (bronze when none), navy for a single level, violet for a secret. */
  ring: MedalRing;
  earned: boolean;
  /** Highest tier held, 0 for none or for an achievement with no tiers. */
  tier: number;
  name: string;
  /** The condition line; empty for an earned secret achievement, which shows its image and name only. */
  description: string;
  chips: TierChip[];
  secret: boolean;
  /** The server's SVG of an earned secret achievement (a public one is drawn from `ACHIEVEMENT_ART`). */
  art: string | null;
  earnedAt: string | null;
}

/** Whether this client knows `id` as a public achievement. */
function isKnownAchievement(id: string): boolean {
  return Object.hasOwn(CATALOGUE, id) && Object.hasOwn(ACHIEVEMENT_ART, id);
}

/** The SVG markup drawn for a public achievement, or null for an id this build does not know. */
export function publicArt(id: string): string | null {
  return isKnownAchievement(id) ? ACHIEVEMENT_ART[id] : null;
}

function chipText(kind: ChipKind, n: number): string {
  switch (kind) {
    case 'minutes':
      return m.minesweeper_ach_chip_minutes({ n: String(n) });
    case 'hours':
      return m.minesweeper_ach_chip_hours({ n: String(n) });
    case 'guesses':
      return n === 1
        ? m.minesweeper_ach_chip_guess_one({ n: String(n) })
        : m.minesweeper_ach_chip_guess_many({ n: String(n) });
    default:
      return String(n);
  }
}

/** The tier chips of `entry` with the earned ones flagged (none for an achievement with no tiers). */
function chipsOf(entry: AchievementEntry, tier: number): TierChip[] {
  if (!entry.chips) return [];
  const { kind, values } = entry.chips;
  return values.map((n, i) => ({ tier: i + 1, text: chipText(kind, n), earned: tier >= i + 1 }));
}

/**
 * The card of a PUBLIC achievement, earned (`item` given) or locked. Null for an id this build does not know (a newer
 * server may send one): skipped and logged.
 */
export function publicCard(
  id: string,
  item?: { tier: number; earnedAt: string | null }
): AchievementCard | null {
  if (!isKnownAchievement(id)) {
    console.warn('[minesweeper] unknown achievement skipped');
    return null;
  }
  const entry = CATALOGUE[id];
  const tier = item?.tier ?? 0;
  return {
    id,
    family: ACHIEVEMENT_FAMILY[id] as AchievementFamily,
    ring: entry.chips ? TIER_RINGS[Math.max(1, Math.min(3, tier)) - 1] : 'unique',
    earned: item !== undefined,
    tier,
    name: entry.name(),
    description: entry.desc(),
    chips: chipsOf(entry, tier),
    secret: false,
    art: null,
    earnedAt: item?.earnedAt ?? null,
  };
}

/** The card of an EARNED secret achievement: its image and name only, never a condition. Null without a name. */
export function secretCard(item: {
  id: string;
  tier: number;
  label?: string;
  art?: string;
  earnedAt?: string | null;
}): AchievementCard | null {
  if (!item.label || !item.art) {
    console.warn('[minesweeper] secret achievement without its text skipped');
    return null;
  }
  return {
    id: item.id,
    family: 'secret',
    ring: 'secret',
    earned: true,
    tier: item.tier,
    name: item.label,
    description: '',
    chips: [],
    secret: true,
    art: item.art,
    earnedAt: item.earnedAt ?? null,
  };
}

/** The card of anything the server announced or listed as earned, public or secret; null when unusable. */
export function achievementCard(
  item: EarnedMinesweeperAchievement | UnlockedAchievement
): AchievementCard | null {
  const earnedAt = 'earnedAt' in item ? item.earnedAt : null;
  if (item.label) return secretCard({ ...item, earnedAt });
  return publicCard(item.id, { tier: item.tier, earnedAt });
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

/** A section of the list. */
export interface AchievementGroup {
  family: AchievementFamily;
  cards: AchievementCard[];
}

/**
 * THE FULL LIST, by family in the owner's order: every public achievement (earned in colour, locked greyed with its
 * condition), then a final section holding the earned secret ones; `lockedSecrets` placeholders are drawn by the
 * caller after them.
 */
export function listAchievements(
  earned: readonly EarnedMinesweeperAchievement[]
): AchievementGroup[] {
  const held = new Map(highestTiers(earned).map((e) => [e.id, e]));
  const groups: AchievementGroup[] = ACHIEVEMENT_FAMILIES.map((family) => ({ family, cards: [] }));
  const at = (family: AchievementFamily) => groups.find((g) => g.family === family)!;
  for (const id of PUBLIC_ACHIEVEMENT_IDS) {
    const item = held.get(id);
    const card = publicCard(id, item ? { tier: item.tier, earnedAt: item.earnedAt } : undefined);
    if (card) at(card.family).cards.push(card);
  }
  for (const item of held.values()) {
    if (!item.secret) continue;
    const card = secretCard(item);
    if (card) at('secret').cards.push(card);
  }
  return groups.filter((g) => g.cards.length > 0);
}

/**
 * The cards of the profile strip: the view's ids in order, each at its highest tier held. An id this build cannot draw
 * is skipped (and logged by the card builders).
 */
export function stripCards(view: MinesweeperAchievementsView): AchievementCard[] {
  const held = new Map(highestTiers(view.earned).map((e) => [e.id, e]));
  const cards: AchievementCard[] = [];
  for (const id of view.strip) {
    const item = held.get(id);
    if (!item) continue;
    const card = achievementCard(item);
    if (card) cards.push(card);
  }
  return cards;
}

/** How many DISTINCT achievements are earned (a tiered one counts once, whatever its tier). */
export function earnedCount(earned: readonly EarnedMinesweeperAchievement[]): number {
  return new Set(earned.map((e) => e.id)).size;
}

/** The family section title. */
export function familyLabel(family: AchievementFamily): string {
  switch (family) {
    case 'debut':
      return m.minesweeper_ach_family_debut();
    case 'chrono':
      return m.minesweeper_ach_family_chrono();
    case 'doigte':
      return m.minesweeper_ach_family_doigte();
    case 'podium':
      return m.minesweeper_ach_family_podium();
    case 'endurance':
      return m.minesweeper_ach_family_endurance();
    case 'defaite':
      return m.minesweeper_ach_family_defaite();
    case 'ultime':
      return m.minesweeper_ach_family_ultime();
    case 'secret':
      return m.minesweeper_ach_family_secret();
  }
}

/** The tier name (bronze, silver, gold), or null for an achievement with no tiers. */
export function tierLabel(tier: number): string | null {
  if (tier === 1) return m.minesweeper_ach_tier_bronze();
  if (tier === 2) return m.minesweeper_ach_tier_silver();
  if (tier === 3) return m.minesweeper_ach_tier_gold();
  return null;
}
