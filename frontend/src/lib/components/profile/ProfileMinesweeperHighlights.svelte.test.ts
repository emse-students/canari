// @vitest-environment happy-dom
/**
 * THE PROFILE'S MINESWEEPER BLOCK (owner, 2026-12-22): the medals on their own centred row, the two pills on a second
 * centred row below, and no empty row when a part has nothing to show.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({ own: vi.fn(), other: vi.fn(), standing: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMyMinesweeperAchievements: api.own,
  fetchMinesweeperUserAchievements: api.other,
  fetchMinesweeperUserStanding: api.standing,
}));

import ProfileMinesweeperHighlights from './ProfileMinesweeperHighlights.svelte';

let component: ReturnType<typeof mount> | null = null;
async function render(self = false) {
  component = mount(ProfileMinesweeperHighlights, {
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
const earned = ['film', 'kachow', 'gamble', 'force', 'mission', 'eyes'].map((id) => ({
  id,
  tier: 0,
  earnedAt: at,
  secret: false,
}));
const view = (strip: string[], list = earned) => ({
  earned: list,
  strip,
  lockedSecrets: 0,
  total: 37,
  chosen: false,
  masked: [],
  rarity: {},
});
const q = (sel: string) => document.querySelector(sel);
const medalsRow = () => q('[data-testid="profile-minesweeper-medals-row"]')!;
const pillsRow = () => q('[data-testid="profile-minesweeper-pills-row"]')!;

describe('the profile Minesweeper block', () => {
  it('puts the medals on their own centred row and both pills on a second centred row below', async () => {
    api.other.mockResolvedValue(view(['film', 'kachow', 'gamble', 'force', 'mission']));
    api.standing.mockResolvedValue({ rank: 23, personalBestMs: 61000 });
    await render();
    expect(medalsRow().querySelector('[data-testid="profile-medal-strip"]')).not.toBeNull();
    expect(medalsRow().querySelector('[data-testid="minesweeper-badge"]')).toBeNull();
    expect(pillsRow().querySelector('[data-testid="minesweeper-badge"]')).not.toBeNull();
    expect(
      pillsRow().querySelector('[data-testid="minesweeper-achievement-count"]')
    ).not.toBeNull();
    expect(pillsRow().querySelector('[data-testid="profile-medal-strip"]')).toBeNull();
    // the medals row comes first, the pills row after it
    expect(
      medalsRow().compareDocumentPosition(pillsRow()) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    for (const row of [medalsRow(), pillsRow()]) {
      const classes = row.className.split(/\s+/);
      for (const c of ['hidden', 'has-[a]:flex', 'justify-center', 'sm:justify-start'])
        expect(classes).toContain(c);
    }
    expect(q('[data-testid="profile-minesweeper-highlights"]')!.className.split(/\s+/)).toContain(
      'has-[a]:mt-2'
    );
    expect(medalsRow().querySelectorAll('[data-testid="medal-strip"] li')).toHaveLength(5);
    for (const a of document.querySelectorAll('a')) expect(a.className).not.toContain('mt-2');
  });

  it('keeps the link to the Minesweeper profile on the strip, on one own profile too', async () => {
    api.own.mockResolvedValue(view(['film']));
    api.standing.mockResolvedValue({ rank: null, personalBestMs: null });
    await render(true);
    expect(api.own).toHaveBeenCalled();
    expect(medalsRow().querySelector('a')?.getAttribute('href')).toContain('/games/player/u1');
  });

  it('draws one medal and no rank pill: the count pill alone on the second row', async () => {
    api.other.mockResolvedValue(view(['film'], [earned[0]]));
    api.standing.mockResolvedValue({ rank: null, personalBestMs: null });
    await render();
    expect(medalsRow().querySelectorAll('[data-testid="medal-strip"] li')).toHaveLength(1);
    expect(q('[data-testid="minesweeper-badge"]')).toBeNull();
    expect(pillsRow().querySelectorAll('a')).toHaveLength(1);
  });

  it('leaves both rows empty (and hidden until a link is in them) when there is nothing to show', async () => {
    api.other.mockResolvedValue(view([], []));
    api.standing.mockResolvedValue({ rank: null, personalBestMs: null });
    await render();
    expect(medalsRow().querySelector('a')).toBeNull();
    expect(pillsRow().querySelector('a')).toBeNull();
    expect(medalsRow().className).toContain('has-[a]:flex');
    expect(pillsRow().className).toContain('has-[a]:flex');
  });
});
