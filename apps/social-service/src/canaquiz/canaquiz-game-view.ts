import type { GameQuestion } from './entities/quiz-game.entity';
import { isScoredKind } from './canaquiz-scoring';

/** A question as players see it: never the correct answers. */
export interface PublicQuestion {
  kind: string;
  prompt: string;
  points: number;
  timeLimitSec: number | null;
  multi?: boolean;
  choices?: string[];
  body?: string;
}

/** The question without its secrets (the correct flags, the accepted typed answers). */
export function publicQuestion(q: GameQuestion): PublicQuestion {
  const base = { kind: q.kind, prompt: q.prompt, points: q.points, timeLimitSec: q.timeLimitSec };
  const config = q.config;
  if (q.kind === 'multiple_choice' || q.kind === 'poll') {
    const answers = config.answers as { text: string }[];
    return { ...base, multi: config.multi === true, choices: answers.map((a) => a.text) };
  }
  if (q.kind === 'slide') return { ...base, body: String(config.body ?? '') };
  return base;
}

/** The answer rows a reveal reads. */
export interface RevealAnswer {
  playerId: string;
  answer: Record<string, unknown>;
  correct: boolean | null;
  points: number;
}

/** What a reveal shows the whole room: the right answer and how the answers spread. */
export interface RevealView {
  index: number;
  kind: string;
  scored: boolean;
  /** multiple_choice: the right indexes; true_false: the right value; typed_answer: the accepted texts. */
  correct: number[] | boolean | string[] | null;
  /** Choice kinds: answers per option, in option order. True/false: `[true, false]` counts. Typed: `[]`. */
  counts: number[];
  answered: number;
  correctCount: number;
}

/** Builds the reveal of one closed question from its answers. */
export function buildReveal(index: number, q: GameQuestion, answers: RevealAnswer[]): RevealView {
  let counts: number[] = [];
  let correct: RevealView['correct'] = null;
  if (q.kind === 'multiple_choice' || q.kind === 'poll') {
    const options = q.config.answers as { correct?: boolean }[];
    counts = options.map(() => 0);
    for (const a of answers) {
      for (const c of (a.answer.choices as number[]) ?? []) counts[c] += 1;
    }
    if (q.kind === 'multiple_choice') correct = options.flatMap((o, i) => (o.correct ? [i] : []));
  } else if (q.kind === 'true_false') {
    counts = [
      answers.filter((a) => a.answer.value === true).length,
      answers.filter((a) => a.answer.value === false).length,
    ];
    correct = q.config.correct as boolean;
  } else if (q.kind === 'typed_answer') {
    correct = q.config.accepted as string[];
  }
  return {
    index,
    kind: q.kind,
    scored: isScoredKind(q.kind),
    correct,
    counts,
    answered: answers.length,
    correctCount: answers.filter((a) => a.correct === true).length,
  };
}
