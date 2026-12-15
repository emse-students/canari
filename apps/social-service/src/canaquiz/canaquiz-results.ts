import {
  buildReveal,
  publicQuestion,
  type PublicQuestion,
  type RevealAnswer,
  type RevealView,
} from './canaquiz-game-view';
import { topOf, type RankedPlayer } from './canaquiz-ranking';
import type { GameQuestion } from './entities/quiz-game.entity';

/** One question of the results: what was asked and how the room answered. */
export interface QuestionResult {
  index: number;
  question: PublicQuestion;
  /** The host's reveal view: counts, the right answer, the typed spellings that are NOT hidden. */
  reveal: RevealView;
}

/** What the host reads after the game, and what the summary PDF is drawn from. */
export interface GameResults {
  questions: QuestionResult[];
  /**
   * The ranking, listed the way the live ranking is: the lowest-scoring group is never listed with a
   * rank or points ("nobody is shown last", the charter), unless the whole field is level.
   */
  ranking: RankedPlayer[];
  /** Pseudonyms of the players the ranking leaves out, alphabetical, with no rank and no points. */
  alsoPlayed: string[];
  /** How many players the host hid: counted, never named. */
  hiddenPlayers: number;
  playerCount: number;
}

/**
 * Builds the results of a finished game. PURE, and the one place results are made: hidden text is
 * excluded here and nowhere else (a hidden pseudonym is already blank in `ranked`, a hidden typed
 * text is skipped by `buildReveal`), so a spec on this function covers the endpoint and the PDF.
 *
 * @param questions The game's questions, in order.
 * @param answersByQuestion The answer rows of each question (removed players already left out).
 * @param ranked Every player still in the game, ranked (`rankedFrom`).
 */
export function buildResults(
  questions: readonly GameQuestion[],
  answersByQuestion: readonly (readonly RevealAnswer[])[],
  ranked: readonly RankedPlayer[]
): GameResults {
  const ranking = topOf(ranked, ranked.length);
  const listed = new Set(ranking.map((p) => p.playerId));
  const rest = ranked.filter((p) => !listed.has(p.playerId));
  return {
    questions: questions.map((q, index) => ({
      index,
      question: publicQuestion(q),
      reveal: buildReveal(index, q, [...(answersByQuestion[index] ?? [])], true),
    })),
    ranking,
    alsoPlayed: rest
      .filter((p) => !p.nameHidden)
      .map((p) => p.name)
      .sort((a, b) => a.localeCompare(b)),
    hiddenPlayers: ranked.filter((p) => p.nameHidden).length,
    playerCount: ranked.length,
  };
}
