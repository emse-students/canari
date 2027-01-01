import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));
vi.mock('$lib/paraglide/messages', () => ({
  m: new Proxy(
    {},
    {
      get: (_t, key) => (args?: Record<string, unknown>) =>
        `${String(key)}:${JSON.stringify(args ?? {})}`,
    }
  ),
}));

import type { GameState, PlayerStanding, RankedPlayer } from './gameTypes';
import {
  answerColor,
  answerInk,
  answerShape,
  barWidthPct,
  confettiPieces,
  countSecondsLeft,
  hostNext,
  isHurry,
  joinTarget,
  modeLayout,
  phoneView,
  podiumColumns,
  podiumHeadline,
  rankingNote,
  standingText,
  remainingMs,
  ringColor,
  seedFrom,
  seededRng,
  standingLine,
  timeFraction,
} from './gameView';

const player = (rank: number, points: number): RankedPlayer => ({
  playerId: `p${rank}`,
  name: `P${rank}`,
  points,
  rank,
  streak: 0,
});

function state(partial: Partial<GameState>): GameState {
  return {
    gameId: 'g',
    status: 'lobby',
    mode: 'projector_phones',
    isHost: false,
    index: 0,
    questionCount: 3,
    serverNow: 1000,
    openedAt: null,
    closesAt: null,
    question: null,
    reveal: null,
    ranking: null,
    access: { guestsAllowed: false, pseudonyms: false, joinsClosed: false },
    characters: {},
    me: null,
    ...partial,
  };
}

describe('answer identities', () => {
  it('pairs each answer with a shape and a colour, cycling after four', () => {
    expect([0, 1, 2, 3, 4].map(answerShape)).toEqual([
      'triangle',
      'diamond',
      'circle',
      'star',
      'triangle',
    ]);
    expect(answerColor(0)).toBe('var(--cq-a)');
    expect(answerColor(5)).toBe('var(--cq-b)');
    expect(answerInk(3)).toBe('var(--cq-on-accent)');
    expect(answerInk(0)).toBe('var(--cq-white)');
  });
});

describe('display modes', () => {
  it('puts the text where the mode says', () => {
    expect(modeLayout('projector')).toEqual({
      projector: true,
      projectorShowsQuestion: true,
      phoneShowsText: false,
    });
    expect(modeLayout('projector_phones').phoneShowsText).toBe(true);
    expect(modeLayout('phones')).toEqual({
      projector: false,
      projectorShowsQuestion: false,
      phoneShowsText: true,
    });
  });
});

describe('the clock is the server clock', () => {
  it('ages serverNow by the time since the fetch', () => {
    expect(remainingMs({ serverNow: 1000, closesAt: 21000 }, 5000)).toBe(15000);
    expect(remainingMs({ serverNow: 1000, closesAt: 21000 }, 99999)).toBe(0);
    expect(remainingMs({ serverNow: 1000, closesAt: null }, 0)).toBe(0);
  });
  it('colours the ring and flags the last five seconds', () => {
    expect(timeFraction(10000, 20)).toBe(0.5);
    expect(ringColor(0.9)).toBe('var(--cq-c)');
    expect(ringColor(0.5)).toBe('var(--cq-d)');
    expect(ringColor(0.1)).toBe('var(--cq-a)');
    expect(isHurry(5000)).toBe(true);
    expect(isHurry(5001)).toBe(false);
    expect(isHurry(0)).toBe(false);
  });
});

describe('ranking', () => {
  it('never draws a bar narrower than 52 percent', () => {
    expect(barWidthPct(100, 100)).toBe(100);
    expect(barWidthPct(10, 100)).toBe(52);
    expect(barWidthPct(0, 0)).toBe(52);
  });

  it('tells the gap to the one ahead, and never a gap to the last or a "last" place', () => {
    const me: PlayerStanding = {
      rank: 4,
      points: 700,
      streak: 0,
      // The server sends the GAP (200), not Ana's total: 700 + 200 = 900.
      gapUp: { playerId: 'a', name: 'Ana', points: 200 },
      leadOver: null,
      of: 12,
      onPodium: false,
    };
    expect(standingLine(me)).toEqual({ kind: 'behind', name: 'Ana', points: 200, rank: 3 });
    expect(JSON.stringify(standingLine(me))).not.toMatch(/last|dernier/i);
  });

  it('tells the leader their lead, and a tie as a tie', () => {
    const lead: PlayerStanding = {
      rank: 1,
      points: 900,
      streak: 0,
      gapUp: null,
      leadOver: { playerId: 'b', name: 'Bo', points: 100 },
      of: 12,
      onPodium: true,
    };
    expect(standingLine(lead)).toEqual({ kind: 'leader', name: 'Bo', points: 100 });
    expect(standingLine({ ...lead, leadOver: { playerId: 'b', name: 'Bo', points: 0 } })).toEqual({
      kind: 'tied',
      name: 'Bo',
    });
    expect(standingLine(null)).toEqual({ kind: 'none' });
  });

  it('orders the podium second, first, third and drops missing places', () => {
    const top = [player(2, 80), player(1, 100), player(3, 60)];
    expect(podiumColumns(top).map((c) => c.place)).toEqual([2, 1, 3]);
    expect(podiumColumns(top).map((c) => c.player.name)).toEqual(['P2', 'P1', 'P3']);
    expect(podiumColumns([player(1, 5)]).map((c) => c.place)).toEqual([1]);
  });

  it('picks the final headline from the server onPodium, not the rank', () => {
    const at = (rank: number, onPodium: boolean): PlayerStanding => ({
      rank,
      points: 1,
      streak: 0,
      gapUp: null,
      leadOver: null,
      of: 12,
      onPodium,
    });
    expect(podiumHeadline(at(1, true))).toBe('win');
    expect(podiumHeadline(at(3, true))).toBe('podium');
    expect(podiumHeadline(at(4, false))).toBe('thanks');
    // [1915, 934, 0]: rank 3 but the podium shows two places: thanked, not told "podium".
    expect(podiumHeadline(at(3, false))).toBe('thanks');
    expect(podiumHeadline(null)).toBe('thanks');
  });
});

describe('which screen a state calls for', () => {
  const question = {
    kind: 'multiple_choice' as const,
    prompt: 'q',
    points: 1000,
    timeLimitSec: 20,
  };
  const me = { playerId: 'p', name: 'Me', answered: false, removed: false, result: null };

  it('maps every status', () => {
    expect(phoneView(state({ status: 'lobby' }))).toBe('lobby');
    expect(phoneView(state({ status: 'question', question, me }))).toBe('question');
    expect(phoneView(state({ status: 'question', question, me: { ...me, answered: true } }))).toBe(
      'sent'
    );
    expect(phoneView(state({ status: 'question', question: { ...question, kind: 'slide' } }))).toBe(
      'slide'
    );
    expect(phoneView(state({ status: 'reveal', question }))).toBe('reveal');
    expect(phoneView(state({ status: 'ranking' }))).toBe('ranking');
    expect(phoneView(state({ status: 'finished' }))).toBe('finished');
  });

  it('holds a timed question in its 3-2-1 count until it opens, on the server clock', () => {
    const counting = state({ status: 'question', question, me, serverNow: 1000, openedAt: 4000 });
    expect(countSecondsLeft(counting, 0)).toBe(3);
    expect(countSecondsLeft(counting, 1000)).toBe(2);
    expect(countSecondsLeft(counting, 2500)).toBe(1);
    expect(countSecondsLeft(counting, 3000)).toBeNull();
    expect(phoneView(counting, 0)).toBe('count');
    expect(phoneView(counting, 3000)).toBe('question');
  });

  it('never counts a slide or a non-question status', () => {
    const slide = state({
      status: 'question',
      question: { ...question, kind: 'slide' },
      serverNow: 1000,
      openedAt: 4000,
    });
    expect(countSecondsLeft(slide, 0)).toBeNull();
    expect(countSecondsLeft(state({ status: 'reveal', openedAt: 4000 }), 0)).toBeNull();
  });

  it('shows the removed screen above everything else', () => {
    const out = state({ status: 'question', question, me: { ...me, removed: true } });
    expect(phoneView(out)).toBe('removed');
  });

  it.each(['question', 'reveal', 'ranking', 'finished'] as const)(
    'a player removed mid-game (%s) sees only the removed screen',
    (status) => {
      const removed = { ...me, removed: true };
      expect(phoneView(state({ status, question, me: removed }))).toBe('removed');
    }
  );

  it('carries the brainstorm step the host saw, so a tap on a step the game left is refused', () => {
    const bq = { ...question, kind: 'brainstorm' } as unknown as GameState['question'];
    const at = (phase: 'collect' | 'group' | 'vote') =>
      hostNext(state({ status: 'question', question: bq, brainstorm: { phase } }));
    expect(at('collect')).toMatchObject({ phase: 'collect', label: 'group' });
    expect(at('group')).toMatchObject({ phase: 'group', label: 'vote' });
    expect(at('vote')).toMatchObject({ phase: 'vote', label: 'reveal' });
    expect(hostNext(state({ status: 'question', question })).phase).toBeUndefined();
  });

  it('carries the state the host saw as `from`, so a stale tap is refused by the server', () => {
    expect(hostNext(state({ status: 'reveal' })).from).toBe('reveal');
    expect(hostNext(state({ status: 'reveal' })).phase).toBeUndefined();
    expect(hostNext(state({ status: 'ranking', index: 1, questionCount: 3 })).label).toBe('next');
    expect(hostNext(state({ status: 'ranking', index: 2, questionCount: 3 })).label).toBe('finish');
    expect(hostNext(state({ status: 'question', question })).label).toBe('reveal');
  });
});

describe('the note under the score of the phone ranking', () => {
  const standing = (of: number | null): PlayerStanding => ({
    rank: 5,
    points: 100,
    streak: 0,
    gapUp: null,
    leadOver: null,
    of,
    onPodium: false,
  });

  it('shows the rank whenever the server sends the field size', () => {
    expect(rankingNote(standing(12), false)).toBe('rank');
    expect(rankingNote(standing(12), true)).toBe('rank');
  });

  it('encourages a player the server keeps back while the game goes on', () => {
    expect(rankingNote(standing(null), false)).toBe('encourage');
    expect(rankingNote(null, false)).toBe('encourage');
  });

  it('says something true of a finished game after the LAST question, never "everything is still open"', () => {
    expect(rankingNote(standing(null), true)).toBe('last');
    expect(rankingNote(null, true)).toBe('last');
  });
});

describe('seeded randomness', () => {
  it('draws the same confetti for the same seed', () => {
    const a = confettiPieces(10, seededRng(seedFrom('game-1')));
    const b = confettiPieces(10, seededRng(seedFrom('game-1')));
    expect(a).toEqual(b);
    expect(confettiPieces(10, seededRng(seedFrom('game-2')))).not.toEqual(a);
  });
});

describe('joinTarget: the join address is the public web origin, never the page origin', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('inside the native app (tauri.localhost) the host and the QR url still name the public origin', () => {
    vi.stubEnv('VITE_FRONTEND_URL', 'https://dev.canari-emse.fr');
    vi.stubGlobal('window', {
      location: { origin: 'http://tauri.localhost', host: 'tauri.localhost' },
    });
    expect(joinTarget('123 456')).toEqual({
      host: 'dev.canari-emse.fr',
      url: 'https://dev.canari-emse.fr/q?code=123%20456',
    });
  });

  it('with no baked origin the native app falls back to the canonical name, not tauri.localhost', () => {
    vi.stubEnv('VITE_FRONTEND_URL', '');
    vi.stubGlobal('window', {
      location: { origin: 'http://tauri.localhost', host: 'tauri.localhost' },
    });
    expect(joinTarget('123456')).toEqual({
      host: 'canari.emse.fr',
      url: 'https://canari.emse.fr/q?code=123456',
    });
  });
});

describe('a pseudonym the host hid', () => {
  it('is spoken as the neutral label, never as a blank', () => {
    expect(standingText({ kind: 'tied', name: '' })).toContain('canaquiz_game_name_hidden');
    expect(standingText({ kind: 'tied', name: '' })).not.toContain('"name":""');
    expect(standingText({ kind: 'tied', name: 'Bo' })).toContain('"name":"Bo"');
  });
});
