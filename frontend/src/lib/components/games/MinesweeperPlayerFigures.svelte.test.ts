// @vitest-environment happy-dom
/**
 * THE ONE FIGURES SCREEN OF A PLAYER (owner, 2026-12-17). Pinned: the hero, the ranks, the totals with their honest
 * coverage, the gold record bar, and - above all - that what is drawn for ANOTHER member holds no defeat, no games played
 * and no rate, because the profile it is given has none of those keys.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/minesweeper/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  formatDurationMs: (ms: number) => `${ms}ms`,
}));

import MinesweeperPlayerFigures from './MinesweeperPlayerFigures.svelte';
import type { VisibleMinesweeperProfile } from '$lib/minesweeper/api';

const BASE: VisibleMinesweeperProfile = {
  visible: true,
  self: false,
  won: 4,
  bestMs: 41_000,
  rank: 4,
  firstMs: 90_000,
  bestRank: 2,
  promo: 2026,
  promoRank: 1,
  recent: [
    { scoreId: 'a', durationMs: 41_000, moveCount: 90, verifiedAt: '2026-11-01T10:00:00Z' },
    { scoreId: 'b', durationMs: 59_000, moveCount: 95, verifiedAt: '2026-11-02T10:00:00Z' },
  ],
  totals: {
    countedWins: 4,
    wins: 4,
    minesFound: 600,
    cellsCleared: 1704,
    playTimeMs: 3_725_000,
    flagsPlaced: 37,
    guessesSurvived: 3,
    winsWithoutFlag: 1,
    fastestPace: 2.7,
  },
  records: { bestStreak: 3, bestBbbvPerSec: 4.2 },
};
const OWN: VisibleMinesweeperProfile = {
  ...BASE,
  self: true,
  played: 9,
  lost: 5,
  winRate: 4 / 9,
  own: {
    currentStreak: 2,
    medianBestMs: 52_000,
    medianBestBbbvPerSec: 3.6,
    cleanestWinPercent: 94,
    bestLossClearedPercent: 87,
  },
};

let component: ReturnType<typeof mount> | null = null;
function draw(profile: VisibleMinesweeperProfile) {
  component = mount(MinesweeperPlayerFigures, { target: document.body, props: { profile } });
  flushSync();
}
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});
const text = () => document.body.textContent ?? '';

describe('MinesweeperPlayerFigures', () => {
  it('leads with the record and its gain, then the ranks and the totals of the wins', () => {
    draw(BASE);
    expect(document.querySelector('[data-testid="player-record"]')?.textContent).toContain(
      '41000ms'
    );
    expect(document.querySelector('[data-testid="player-gain"]')?.textContent).toContain(
      '-49000ms'
    );
    const tiles = document.querySelector('[data-testid="player-tiles"]')?.textContent ?? '';
    for (const part of ['Rang #4', 'meilleur : Rang #2', 'Rang dans sa promo', 'Victoires']) {
      expect(tiles).toContain(part);
    }
    const totals = document.querySelector('[data-testid="player-totals"]')?.textContent ?? '';
    for (const part of ['600', '1704', '37', '1 h 02', '3', '2.7 coups/s']) {
      expect(totals).toContain(part);
    }
    expect(text()).not.toContain('Moyenne');
    expect(text()).not.toContain('Médiane');
  });

  it('shows another member the achievements (streak record, best 3BV a second) and nothing of their own medians', () => {
    draw(BASE);
    const records = document.querySelector('[data-testid="player-records"]')?.textContent ?? '';
    for (const part of ['Meilleure série', '3', '4.2 3BV/s']) expect(records).toContain(part);
    expect(text()).toContain('Ses réussites');
    for (const word of ['Médiane', 'Série en cours', 'Partie la plus propre', 'Tes ']) {
      expect(text()).not.toContain(word);
    }
    expect(document.querySelector('[data-testid="player-losses"]')).toBeNull();
  });

  it("draws NO defeat, no games played and no rate for another member's profile", () => {
    draw(BASE);
    for (const word of [
      'Parties classées',
      'Perdues',
      'abandonnées',
      'perdue',
      '% de victoires',
      'défaite',
      'Plus grande avancée',
    ]) {
      expect(text()).not.toContain(word);
    }
    expect(text()).toContain('Son record');
    expect(text()).toContain('Seules ses victoires classées sont comptées');
  });

  it('gives the player their games played, their records and bests, and counts their lost games in the totals', () => {
    draw(OWN);
    for (const part of [
      'Parties classées',
      'Ton record',
      'Tes records',
      'Série en cours',
      'Médiane de tes 10 meilleurs temps',
      '3.6 3BV/s',
      'Partie la plus propre',
      '94 %',
      'Sur toutes tes parties classées',
    ]) {
      expect(text()).toContain(part);
    }
    expect(text()).toContain('Tes parties perdues ou quittées comptent aussi');
  });

  it('shows a lost game once, as the furthest the player got, and never a rate (nothing one more game can worsen)', () => {
    draw(OWN);
    const losses = document.querySelector('[data-testid="player-losses"]')?.textContent ?? '';
    for (const part of ['Perdues ou abandonnées', '5', 'Plus grande avancée', '87 %']) {
      expect(losses).toContain(part);
    }
    expect(text()).not.toContain('% de victoires');
    expect(text()).not.toMatch(/moyenne|taux de victoire/i);
  });

  it('shows the current streak only from 2, and says nothing of a streak that ended', () => {
    draw({ ...OWN, own: { ...OWN.own!, currentStreak: 1 } });
    expect(text()).not.toContain('Série en cours');
    expect(text()).toContain('Meilleure série');
    unmount(component!);
    component = null;
    document.body.innerHTML = '';
    draw({ ...OWN, own: { ...OWN.own!, currentStreak: 0 } });
    expect(text()).not.toContain('Série en cours');
    expect(text()).not.toMatch(/perdu(e)? ta série|série (brisée|interrompue)/i);
  });

  it('draws no lost-game block for a player who has none yet', () => {
    draw({ ...OWN, lost: 0, own: { ...OWN.own!, bestLossClearedPercent: null } });
    expect(document.querySelector('[data-testid="player-losses"]')).toBeNull();
  });

  it('says how many wins the replay-derived tiles cover while some are not read yet, and not otherwise', () => {
    draw({ ...BASE, totals: { ...BASE.totals, countedWins: 1 } });
    expect(document.querySelector('[data-testid="player-partial"]')?.textContent).toContain(
      'lus sur 1 de ses 4 victoires'
    );
    unmount(component!);
    component = null;
    document.body.innerHTML = '';
    draw(BASE);
    expect(document.querySelector('[data-testid="player-partial"]')).toBeNull();
  });

  it('shows no gain when the record is the first win, and draws the record bar in gold, only that one', () => {
    draw({ ...BASE, firstMs: 41_000 });
    expect(document.querySelector('[data-testid="player-gain"]')).toBeNull();
    expect(document.querySelectorAll('.bg-pic-gold')).toHaveLength(1);
  });

  it('hides the promo tile without a promo rank and the pace tile without a win', () => {
    draw({
      ...BASE,
      promo: null,
      promoRank: null,
      totals: { ...BASE.totals, fastestPace: null },
    });
    expect(text()).not.toContain('Rang dans sa promo');
    expect(text()).not.toContain('Rythme le plus rapide');
  });
});
