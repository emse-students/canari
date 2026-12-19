import { describe, it, expect, vi } from 'vitest';
import {
  PUBLIC_ACHIEVEMENT_IDS,
  achievementCard,
  earnedCount,
  highestTiers,
  listAchievements,
  tierLabel,
  type EarnedMinesweeperAchievement,
} from './achievements';
import { m } from '$lib/paraglide/messages';

const earned = (id: string, tier = 0, secret = false): EarnedMinesweeperAchievement => ({
  id,
  tier,
  earnedAt: '2026-12-15T10:00:00.000Z',
  secret,
});

describe('the achievement catalogue', () => {
  it('draws all 28 public achievements, earned or not, so a locked one shows its condition', () => {
    const groups = listAchievements([]);
    const cards = groups.flatMap((g) => g.cards);
    expect(PUBLIC_ACHIEVEMENT_IDS).toHaveLength(28);
    expect(cards).toHaveLength(28);
    expect(cards.every((c) => !c.earned && c.description.length > 0)).toBe(true);
  });

  it('shows one card per tiered achievement, at its highest tier, with its chips', () => {
    const cards = listAchievements([earned('kachow', 1), earned('kachow', 3), earned('kachow', 2)])
      .flatMap((g) => g.cards)
      .filter((c) => c.id === 'kachow');
    expect(cards).toHaveLength(1);
    expect(cards[0].tier).toBe(3);
    expect(cards[0].earned).toBe(true);
    expect(cards[0].chips.map((c) => c.earned)).toEqual([true, true, true]);
    expect(cards[0].earnedAt).toBe('2026-12-15T10:00:00.000Z');
  });

  it('flags only the chips of the tiers held', () => {
    const card = achievementCard(earned('brain', 2));
    expect(card?.chips.map((c) => c.earned)).toEqual([true, true, false]);
  });

  it('words the gamble chips by their own count', () => {
    const card = achievementCard(earned('gamble', 1));
    expect(card?.chips.map((c) => c.text)).toEqual([
      m.minesweeper_ach_chip_guess_one({ n: '1' }),
      m.minesweeper_ach_chip_guess_many({ n: '5' }),
      m.minesweeper_ach_chip_guess_many({ n: '15' }),
    ]);
  });

  it('puts an earned secret achievement in its own section, with its image and name only', () => {
    const groups = listAchievements([
      { ...earned('hidden_one', 0, true), label: 'Name', art: '<svg></svg>' },
    ]);
    const secret = groups.find((g) => g.family === 'secret');
    expect(secret?.cards).toHaveLength(1);
    expect(secret?.cards[0]).toMatchObject({
      secret: true,
      name: 'Name',
      description: '',
      art: '<svg></svg>',
      earned: true,
    });
  });

  it('skips an id this build does not know, and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(achievementCard(earned('from_the_future'))).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('never invents a secret the server did not name', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(achievementCard({ ...earned('hidden_one', 0, true), label: 'Name' })).toBeNull();
    expect(
      listAchievements([earned('hidden_one', 0, true)]).find((g) => g.family === 'secret')
    ).toBeUndefined();
    warn.mockRestore();
  });

  it('counts a tiered achievement once and names the tiers', () => {
    expect(earnedCount([earned('kachow', 1), earned('kachow', 2), earned('film')])).toBe(2);
    expect(highestTiers([earned('kachow', 1), earned('kachow', 2)])).toHaveLength(1);
    expect(tierLabel(1)).toBe(m.minesweeper_ach_tier_bronze());
    expect(tierLabel(2)).toBe(m.minesweeper_ach_tier_silver());
    expect(tierLabel(3)).toBe(m.minesweeper_ach_tier_gold());
    expect(tierLabel(0)).toBeNull();
  });
});
