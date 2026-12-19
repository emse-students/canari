// @vitest-environment happy-dom
/**
 * THE MINESWEEPER PROFILE LIST (owner, 2026-12-16): every public achievement (earned in colour, the others greyed
 * with their condition), the earned secret ones, a placeholder that names nothing for each still locked, and the own
 * endpoint on one's own profile.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({ own: vi.fn(), other: vi.fn(), save: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMyMinesweeperAchievements: api.own,
  fetchMinesweeperUserAchievements: api.other,
  saveMedalChoice: api.save,
}));

import ProfileMinesweeperAchievements from './ProfileMinesweeperAchievements.svelte';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;
async function render(self = false) {
  component = mount(ProfileMinesweeperAchievements, {
    target: document.body,
    props: { userId: 'u1', self },
  });
  for (let i = 0; i < 4; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});
const at = '2026-12-15T10:00:00.000Z';

describe('the profile minesweeper achievements', () => {
  const view = {
    earned: [
      { id: 'film', tier: 0, earnedAt: at, secret: false },
      {
        id: 'hidden_one',
        tier: 0,
        earnedAt: at,
        secret: true,
        label: 'Name from the server',
        art: '<svg></svg>',
      },
    ],
    lockedSecrets: 2,
    total: 36,
    strip: ['film'],
    chosen: false,
    masked: [] as string[],
    rarity: { film: 12.5, first_step: 0.04 } as Record<string, number>,
  };

  it("shows ANOTHER member the earned ones only: no greyed condition, no placeholder, never a 'not yet'", async () => {
    api.other.mockResolvedValue(view);
    await render();
    expect(api.other).toHaveBeenCalledWith('u1');
    expect(document.querySelectorAll('[data-testid="minesweeper-achievement"]')).toHaveLength(2);
    expect(
      document.querySelectorAll('[data-testid="minesweeper-achievement-locked-public"]')
    ).toHaveLength(0);
    expect(
      document.querySelectorAll('[data-testid="minesweeper-achievement-locked"]')
    ).toHaveLength(0);
    expect(document.body.textContent).toContain('Name from the server');
  });

  it("lists every public one, the earned secret one, and the locked secrets without a name, on the player's own list", async () => {
    api.own.mockResolvedValue(view);
    await render(true);
    // 1 public earned + 1 secret earned.
    expect(document.querySelectorAll('[data-testid="minesweeper-achievement"]')).toHaveLength(2);
    // The 26 other public ones stay visible, greyed.
    expect(
      document.querySelectorAll('[data-testid="minesweeper-achievement-locked-public"]')
    ).toHaveLength(27);
    const locked = document.querySelectorAll('[data-testid="minesweeper-achievement-locked"]');
    expect(locked).toHaveLength(2);
    expect(locked[0].textContent).toContain(m.minesweeper_ach_locked_title());
    expect(locked[0].textContent).toContain(m.minesweeper_ach_locked_hint());
    expect(locked[0].getAttribute('data-achievement')).toBeNull();
    expect(document.body.textContent).toContain('Name from the server');
  });

  it('reads the own endpoint on one own profile', async () => {
    api.own.mockResolvedValue({ ...view, earned: [], lockedSecrets: 0, strip: [] });
    await render(true);
    expect(api.own).toHaveBeenCalled();
    expect(api.other).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="minesweeper-achievements"]')).not.toBeNull();
  });

  it('says so, and logs, when the load fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.other.mockRejectedValue(new Error('offline'));
    await render();
    expect(document.querySelector('[data-testid="minesweeper-achievements"]')).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      m.minesweeper_ach_profile_failed()
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
  const sheet = () => document.querySelector('[data-testid="medal-sheet-name"]');
  const tile = (id: string) =>
    document.querySelector<HTMLButtonElement>(`[data-achievement="${id}"] button`)!;
  async function settle() {
    for (let i = 0; i < 4; i++) {
      await tick();
      await Promise.resolve();
      flushSync();
    }
  }

  it('opens the sheet of a medal with its rarity as a share of players, never a rank', async () => {
    api.own.mockResolvedValue(view);
    await render(true);
    tile('film').click();
    await settle();
    expect(sheet()?.textContent).toContain(m.minesweeper_ach_film_name());
    expect(document.querySelector('[data-testid="medal-sheet-rarity"]')?.textContent).toContain(
      '12,5'
    );
    expect(document.querySelector('[data-testid="medal-sheet-date"]')).not.toBeNull();
  });

  it('says "less than 0.1 %" for a medal almost nobody holds, on a medal still to earn too', async () => {
    api.own.mockResolvedValue(view);
    await render(true);
    tile('first_step').click();
    await settle();
    expect(document.querySelector('[data-testid="medal-sheet-rarity"]')?.textContent).toBe(
      m.minesweeper_medal_rarity_rare()
    );
    // Still to earn: no strip or hide control.
    expect(document.querySelector('[data-testid="medal-sheet-strip"]')).toBeNull();
  });

  it("shows another member no strip or hide control on a medal's sheet", async () => {
    api.other.mockResolvedValue(view);
    await render(false);
    tile('film').click();
    await settle();
    expect(sheet()).not.toBeNull();
    expect(document.querySelector('[data-testid="medal-sheet-strip"]')).toBeNull();
    expect(document.querySelector('[data-testid="medal-own-strip"]')).toBeNull();
  });

  it('shows the own strip on top and puts a medal on it by saving the whole choice', async () => {
    api.own.mockResolvedValue({ ...view, strip: [] });
    api.save.mockResolvedValue({ ...view, strip: ['film'], chosen: true });
    await render(true);
    expect(document.querySelector('[data-testid="medal-own-strip"]')).not.toBeNull();
    tile('film').click();
    await settle();
    document.querySelector<HTMLButtonElement>('[data-testid="medal-sheet-strip"]')!.click();
    await settle();
    expect(api.save).toHaveBeenCalledWith(['film'], []);
    expect(document.querySelector('[data-testid="medal-strip-reset"]')).not.toBeNull();
  });

  it('refuses a sixth place on the strip and says why', async () => {
    api.own.mockResolvedValue({ ...view, strip: ['a', 'b', 'c', 'd', 'e'], chosen: true });
    await render(true);
    tile('film').click();
    await settle();
    expect(
      document.querySelector<HTMLButtonElement>('[data-testid="medal-sheet-strip"]')!.disabled
    ).toBe(true);
    expect(document.body.textContent).toContain(m.minesweeper_medal_strip_full());
  });

  it('goes back to the five rarest with the reset, keeping the hidden list', async () => {
    api.own.mockResolvedValue({ ...view, chosen: true, masked: ['film'] });
    api.save.mockResolvedValue({ ...view, chosen: false });
    await render(true);
    document.querySelector<HTMLButtonElement>('[data-testid="medal-strip-reset"]')!.click();
    await settle();
    expect(api.save).toHaveBeenCalledWith(null, ['film']);
  });

  it('says so, and keeps the shelf, when saving the choice fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.own.mockResolvedValue({ ...view, strip: [] });
    api.save.mockRejectedValue(new Error('offline'));
    await render(true);
    tile('film').click();
    await settle();
    document.querySelector<HTMLButtonElement>('[data-testid="medal-sheet-strip"]')!.click();
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      m.minesweeper_medal_save_failed()
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('hides a medal from the other members by saving the hidden list, keeping the default strip', async () => {
    api.own.mockResolvedValue({ ...view, strip: [] });
    api.save.mockResolvedValue({ ...view, masked: ['film'] });
    await render(true);
    tile('film').click();
    await settle();
    document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await settle();
    expect(api.save).toHaveBeenCalledWith(null, ['film']);
  });
});
