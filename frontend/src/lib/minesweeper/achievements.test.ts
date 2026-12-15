import { describe, it, expect, vi } from 'vitest';
import {
  achievementCard,
  groupAchievements,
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
  it('shows one card per tiered achievement, at its highest tier', () => {
    const groups = groupAchievements([earned('speed', 1), earned('speed', 3), earned('speed', 2)]);
    expect(groups).toHaveLength(1);
    expect(groups[0].cards).toHaveLength(1);
    expect(groups[0].cards[0].tier).toBe(3);
    expect(groups[0].cards[0].description).toBe(m.minesweeper_ach_speed_desc({ minutes: '3' }));
  });

  it('orders the families as the owner did and leaves an empty family out', () => {
    const groups = groupAchievements([
      { ...earned('hidden_one', 0, true), label: 'Name', criterion: 'Criterion' },
      earned('pacifist'),
      earned('speed', 1),
    ]);
    expect(groups.map((g) => g.family)).toEqual(['fun', 'time', 'rare']);
  });

  it('words the gamble tiers by their own count', () => {
    expect(achievementCard(earned('gamble', 2))?.description).toBe(
      m.minesweeper_ach_gamble_desc({ count: '10' })
    );
  });

  it('skips an id this build does not know, and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(groupAchievements([earned('from_the_future')])).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('carries the secret flag of an earned secret, and names the tiers', () => {
    const card = achievementCard({
      ...earned('hidden_one', 0, true),
      label: 'Name from the server',
      criterion: 'Criterion from the server',
    });
    expect(card).toMatchObject({
      secret: true,
      name: 'Name from the server',
      description: 'Criterion from the server',
    });
    // A secret the server did not name (no label) is never invented by the client.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(achievementCard(earned('hidden_one', 0, true))).toBeNull();
    expect(tierLabel(1)).toBe(m.minesweeper_ach_tier_bronze());
    expect(tierLabel(2)).toBe(m.minesweeper_ach_tier_silver());
    expect(tierLabel(3)).toBe(m.minesweeper_ach_tier_gold());
    expect(tierLabel(0)).toBeNull();
  });
});
