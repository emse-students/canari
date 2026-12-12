// @vitest-environment happy-dom
/**
 * THE RHYTHM PROFILE OF A GAME (owner, 2026-12-09). Pinned: it says what it is doing while it loads, tells "none was
 * kept" (a 404) from a failure, draws the game over its two references, prints the distances, and marks the rank of a
 * feature that sits at an extreme of the other players' games.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';

const api = vi.hoisted(() => ({ fetchProfile: vi.fn() }));
vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchMinesweeperProfile: api.fetchProfile,
  formatDurationMs: (ms: number) => `${ms}ms`,
}));

import MinesweeperProfile from './MinesweeperProfile.svelte';
import source from './MinesweeperProfile.svelte?raw';

const mounted: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  api.fetchProfile.mockReset();
});

const edges = [20, 100, 1000, 10_000, 60_000];
const spread = { p5: 0.02, p50: 0.07, p95: 0.17 };
const PROFILE = {
  scoreId: 's1',
  userId: 'alice',
  displayName: 'Alice',
  durationMs: 61_000,
  moveCount: 500,
  tooShort: false,
  edges,
  game: [0.1, 0.6, 0.25, 0.05],
  own: [0.05, 0.5, 0.35, 0.1],
  others: [0.04, 0.45, 0.4, 0.11],
  ownGames: 12,
  otherGames: 300,
  metrics: [
    {
      key: 'medianGapMs' as const,
      value: 326,
      others: { p5: 200, p50: 300, p95: 900 },
      own: { p5: 200, p50: 280, p95: 600 },
      rank: 0.55,
    },
    { key: 'longShare' as const, value: 0, others: spread, own: spread, rank: 0 },
    {
      key: 'peakRate' as const,
      value: 2.5,
      others: { p5: 1, p50: 2.5, p95: 3.5 },
      own: null,
      rank: 0.5,
    },
  ],
  ks: { vsOwn: 0.12, vsOthers: 0.31 },
  witnessed: true,
  honestOdds: 0.5,
  pointerType: 'touch',
  deviceClass: 'android-app',
  account: { started: 40, won: 30, winRate: 0.75 },
};

const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    flushSync();
    await tick();
  }
};
async function open() {
  const app = mount(MinesweeperProfile, { target: document.body, props: { scoreId: 's1' } });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  await settle();
}
const text = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim();

describe('MinesweeperProfile', () => {
  it('says it is loading, then asks the server for this score', async () => {
    api.fetchProfile.mockReturnValue(new Promise(() => {}));
    await open();
    expect(document.body.textContent).toContain('Chargement du profil');
    expect(api.fetchProfile).toHaveBeenCalledWith('s1');
  });

  it('draws the game over both references and says what it is compared with', async () => {
    api.fetchProfile.mockResolvedValue(PROFILE);
    await open();
    expect(document.querySelectorAll('[data-testid="profile-chart"] path')).toHaveLength(3);
    expect(text('profile-summary')).toContain('500 coups');
    expect(text('profile-summary')).toContain('du même joueur (12)');
    expect(text('profile-summary')).toContain('des autres joueurs (300)');
  });

  it('draws only the references that exist: a player with one game has no own line', async () => {
    api.fetchProfile.mockResolvedValue({
      ...PROFILE,
      own: null,
      ownGames: 0,
      ks: { vsOwn: null, vsOthers: 0.2 },
    });
    await open();
    expect(document.querySelectorAll('[data-testid="profile-chart"] path')).toHaveLength(2);
    expect(text('profile-ks')).not.toContain('autres parties du joueur');
    expect(text('profile-ks')).toContain('aux autres joueurs : 0.20');
  });

  it('says what the game was played with and how often the account wins, as context (owner, 2026-12-10)', async () => {
    api.fetchProfile.mockResolvedValue(PROFILE);
    await open();
    expect(text('profile-context')).toContain('Pointeur : doigt');
    expect(text('profile-context')).toContain('Appareil : application Android');
    expect(text('profile-win-rate')).toContain('30 sur 40');
    expect(text('profile-win-rate')).toContain('75 %');
  });

  it('says "not stated" for a build that did not send the context', async () => {
    api.fetchProfile.mockResolvedValue({
      ...PROFILE,
      pointerType: null,
      deviceClass: null,
      account: { started: 0, won: 0, winRate: null },
    });
    await open();
    expect(text('profile-context')).toContain('Pointeur : non indiqué');
    expect(text('profile-context')).toContain('Appareil : non indiqué');
  });

  it('prints the distances and the feature table, with the rank at an extreme marked', async () => {
    api.fetchProfile.mockResolvedValue(PROFILE);
    await open();
    expect(text('profile-ks')).toContain('aux autres parties du joueur : 0.12');
    expect(text('profile-ks')).toContain('aux autres joueurs : 0.31');
    expect(text('profile-row-medianGapMs')).toContain('326');
    expect(text('profile-row-longShare')).toContain('0.0 %');
    const extremes = [...document.querySelectorAll('[data-extreme="true"]')];
    expect(extremes).toHaveLength(1);
    expect(extremes[0].textContent).toContain('0 %');
  });

  it('tells "none was kept" (a 404) from a failure', async () => {
    api.fetchProfile.mockRejectedValue(new ApiRefusalError(404, null, 'not found'));
    await open();
    expect(document.body.textContent).toContain("Aucun rejeu n'a été gardé");

    api.fetchProfile.mockRejectedValue(new Error('boom'));
    document.body.innerHTML = '';
    await open();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "n'a pas pu être chargé"
    );
  });

  it('warns when the game has too few moves for a profile', async () => {
    api.fetchProfile.mockResolvedValue({ ...PROFILE, tooShort: true, moveCount: 12 });
    await open();
    expect(text('profile-summary')).toContain('Trop peu de coups');
  });
});

describe('MinesweeperProfile page style', () => {
  it('uses the shared page column, page header and card, with no hand-built corner or full-bleed header', () => {
    expect(source).toContain('<PageContainer');
    expect(source).toContain('<PageHeader');
    expect(source).toContain("import Card from '$lib/components/ui/Card.svelte'");
    expect(source).not.toMatch(/rounded-(?:lg|xl|md|\[)/);
    expect(source).not.toContain('border-b px-2 py-2');
  });

  it('renders the stats inside cards and the title as the one page heading', async () => {
    api.fetchProfile.mockResolvedValue(PROFILE);
    await open();
    const cards = document.querySelectorAll('div.rounded-2xl.border.border-cn-border');
    expect(cards[0].querySelector('[data-testid="profile-context"]')).not.toBeNull();
    expect(cards).toHaveLength(4); // play context, chart, metrics, evidence
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelector('[data-back-link]')?.getAttribute('href')).toContain('/games');
  });
});
