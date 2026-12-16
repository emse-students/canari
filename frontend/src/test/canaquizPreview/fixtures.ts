import type { GameState, RankedPlayer } from '$lib/canaquiz/gameTypes';

/** Invented players and games for the dev preview and the screenshots: nothing here is real. */
const NAMES = ['Renard', 'Pixel', 'Mousse', 'Comète', 'Biscotte'];
const top = (gains: boolean): RankedPlayer[] =>
  NAMES.map((name, i) => ({
    playerId: `p${i}`,
    name,
    points: 4200 - i * 700,
    rank: i + 1,
    streak: i === 0 ? 3 : 0,
    gain: gains ? 900 - i * 120 : undefined,
  }));

const base: GameState = {
  gameId: 'preview',
  status: 'lobby',
  mode: 'projector_phones',
  code: 'K7M2QX',
  isHost: true,
  index: 1,
  questionCount: 5,
  serverNow: 0,
  openedAt: 0,
  closesAt: 0,
  question: null,
  reveal: null,
  ranking: null,
  playerCount: 5,
  answeredCount: 3,
  access: { guestsAllowed: true, pseudonyms: false, joinsClosed: false },
  lobbyPlayers: NAMES.map((name, i) => ({ playerId: `p${i}`, name })),
  characters: {},
  me: { playerId: 'p2', name: 'Mousse', answered: false, removed: false, result: null },
};

const mcq = {
  kind: 'multiple_choice' as const,
  prompt: "Quelle est la capitale de l'Australie ?",
  points: 1000,
  timeLimitSec: 20,
  choices: ['Sydney', 'Canberra', 'Melbourne', 'Perth'],
};

/** Every screen of the mock-up, by name (`?screen=`). `host` is the projector, the rest are phones. */
export function fixture(screen: string): GameState {
  const answered = { ...base.me!, answered: true };
  const won = {
    ...answered,
    result: { correct: true, gained: 870, streak: 3, answerMs: 4200, choices: [1] },
  };
  const lost = {
    ...answered,
    result: { correct: false, gained: 0, streak: 0, answerMs: 6100, choices: [0] },
  };
  const standing = {
    rank: 3,
    points: 2800,
    streak: 2,
    gapUp: { playerId: 'p1', name: 'Pixel', points: 700 },
    leadOver: null,
    of: 12,
    onPodium: true,
  };
  const reveal = {
    index: 1,
    kind: 'multiple_choice' as const,
    scored: true,
    correct: [1],
    counts: [1, 3, 1, 0],
    answered: 5,
    correctCount: 3,
  };
  const poll = {
    kind: 'poll' as const,
    prompt: 'Le meilleur endroit pour réviser ?',
    points: 0,
    timeLimitSec: 20,
    choices: ['La BU', 'Le foyer', 'Ma chambre', 'Le train'],
  };
  const typedQ = {
    kind: 'typed_answer' as const,
    prompt: "Le symbole chimique de l'or ?",
    points: 2000,
    timeLimitSec: 15,
  };
  switch (screen) {
    case 'count':
    case 'count-2':
    case 'count-1': {
      const n = screen === 'count' ? 3 : Number(screen.slice(-1));
      return {
        ...base,
        status: 'question',
        question: mcq,
        openedAt: n * 1000,
        closesAt: n * 1000 + 20000,
      };
    }
    case 'removed':
      return { ...base, me: { ...base.me!, removed: true } };
    case 'reveal-poll':
      return {
        ...base,
        status: 'reveal',
        question: poll,
        reveal: { ...reveal, kind: 'poll', scored: false, correct: null, counts: [1, 1, 3, 0] },
        me: {
          ...answered,
          result: { correct: null, gained: 0, streak: 0, answerMs: 3000, choices: [2] },
        },
      };
    case 'reveal-typed':
      return {
        ...base,
        status: 'reveal',
        question: typedQ,
        reveal: {
          ...reveal,
          kind: 'typed_answer',
          correct: ['au'],
          counts: null,
          typed: [
            { text: 'Au', count: 3, correct: true },
            { text: 'Or', count: 1, correct: false },
            { text: 'Ag', count: 1, correct: false },
          ],
        },
        me: won,
      };
    case 'question':
      return { ...base, status: 'question', question: mcq, serverNow: 0, closesAt: 14000 };
    case 'question-text':
      return { ...base, mode: 'phones', status: 'question', question: mcq, closesAt: 14000 };
    case 'question-shapes':
      return { ...base, mode: 'projector', status: 'question', question: mcq, closesAt: 14000 };
    case 'sent':
      return { ...base, status: 'question', question: mcq, closesAt: 9000, me: answered };
    case 'reveal-win':
      return { ...base, status: 'reveal', question: mcq, reveal, me: won };
    case 'reveal-lose':
      return { ...base, status: 'reveal', question: mcq, reveal, me: lost };
    case 'ranking':
      return {
        ...base,
        status: 'ranking',
        question: mcq,
        ranking: { top: top(true), me: standing },
        me: won,
      };
    case 'finished':
      return {
        ...base,
        status: 'finished',
        ranking: { top: top(false), me: { ...standing, rank: 2, gapUp: null } },
      };
    default:
      return base;
  }
}
