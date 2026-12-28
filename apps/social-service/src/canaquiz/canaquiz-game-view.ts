import type { GameQuestion } from './entities/quiz-game.entity';
import {
  CANAQUIZ_CLOUD_WORDS_SHOWN,
  CANAQUIZ_OPEN_ANSWERS_SHOWN,
  CANAQUIZ_TYPED_SPELLINGS_SHOWN,
} from './canaquiz-game.constants';
import { correctPositions, shownOf } from './canaquiz-ordering';
import { isScoredKind } from './canaquiz-scoring';

/** A question as players see it: never the correct answers. */
export interface PublicQuestion {
  kind: string;
  prompt: string;
  points: number;
  timeLimitSec: number | null;
  multi?: boolean;
  choices?: string[];
  /** Ordering: the items in the SHUFFLED order they are shown in; a player answers with positions in this list. */
  items?: string[];
  /** Slider: the bounds a player picks within (never the right value or the margin). */
  min?: number;
  max?: number;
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
  if (q.kind === 'ordering') {
    const items = config.items as string[];
    return { ...base, items: shownOf(config).map((i) => items[i]) };
  }
  if (q.kind === 'slider') {
    return { ...base, min: config.min as number, max: config.max as number };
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
  /** The host hid this typed text: it is counted in `answered`, never listed (see {@link typedSpellings}). */
  textHidden?: boolean;
}

/** What a reveal shows the whole room: the right answer and how the answers spread. */
export interface RevealView {
  index: number;
  kind: string;
  scored: boolean;
  /** ordering: the display positions in the right order; multiple_choice: the right indexes; true_false: the right value; typed_answer: the accepted texts; slider: `[value]`. */
  correct: number[] | boolean | string[] | null;
  /**
   * Choice kinds: answers per option, in option order. True/false: `[true, false]` counts. Typed: `[]`.
   * Ordering: per RANK, how many players put the right item there. Slider: a histogram ({@link sliderCounts}).
   */
  counts: number[];
  answered: number;
  correctCount: number;
  /**
   * Typed, word-cloud and open-answer questions, HOST view only: each distinct typed spelling with how many typed it and whether it
   * was accepted, the most given first. Free text is never sent to the phones.
   */
  typed?: { text: string; count: number; correct: boolean }[];
  /** Host only, present only when above 0: how many typed answers the host hid (their text is in no list). */
  typedHidden?: number;
  /** Slider: the margin around `correct[0]` that earned points. */
  margin?: number;
}

/** How many bars a slider's distribution has at most. */
export const CANAQUIZ_SLIDER_BUCKETS = 10;

/**
 * A slider's answers spread over equal-width bars across `[min, max]` (one bar per value when the
 * range is narrower than {@link CANAQUIZ_SLIDER_BUCKETS}). Values outside the range, which the judge
 * never lets in, are ignored.
 */
export function sliderCounts(min: number, max: number, values: readonly number[]): number[] {
  const span = max - min + 1;
  const bars = Math.min(CANAQUIZ_SLIDER_BUCKETS, span);
  const counts = Array.from({ length: bars }, () => 0);
  for (const v of values) {
    if (!Number.isInteger(v) || v < min || v > max) continue;
    counts[Math.floor(((v - min) * bars) / span)] += 1;
  }
  return counts;
}

/** Groups typed answers by spelling (trimmed, case kept as typed), most given first, capped. */
export function typedSpellings(
  answers: readonly RevealAnswer[],
  cap = CANAQUIZ_TYPED_SPELLINGS_SHOWN
): NonNullable<RevealView['typed']> {
  const by = new Map<string, { text: string; count: number; correct: boolean }>();
  for (const a of answers) {
    if (a.textHidden) continue;
    const text = typeof a.answer.text === 'string' ? a.answer.text.trim() : '';
    if (!text) continue;
    const row = by.get(text) ?? { text, count: 0, correct: false };
    row.count += 1;
    row.correct = row.correct || a.correct === true;
    by.set(text, row);
  }
  return [...by.values()]
    .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text))
    .slice(0, cap);
}

/** How many distinct texts the host's list of a free-text question shows. */
function freeTextCap(kind: string): number {
  if (kind === 'word_cloud') return CANAQUIZ_CLOUD_WORDS_SHOWN;
  if (kind === 'open_answer') return CANAQUIZ_OPEN_ANSWERS_SHOWN;
  return CANAQUIZ_TYPED_SPELLINGS_SHOWN;
}

/** Builds the reveal of one closed question from its answers; `forHost` adds the typed list. */
export function buildReveal(
  index: number,
  q: GameQuestion,
  answers: RevealAnswer[],
  forHost = false
): RevealView {
  const freeText = q.kind === 'typed_answer' || q.kind === 'word_cloud' || q.kind === 'open_answer';
  const hiddenCount = freeText ? answers.filter((a) => a.textHidden).length : 0;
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
  } else if (q.kind === 'ordering') {
    const items = q.config.items as string[];
    const shown = shownOf(q.config);
    counts = items.map(() => 0);
    for (const a of answers) {
      const order = Array.isArray(a.answer.order) ? (a.answer.order as number[]) : [];
      order.forEach((pos, rank) => {
        if (shown[pos] === rank) counts[rank] += 1;
      });
    }
    correct = correctPositions(shown);
  } else if (q.kind === 'slider') {
    counts = sliderCounts(
      q.config.min as number,
      q.config.max as number,
      answers.map((a) => a.answer.value as number)
    );
    correct = [q.config.correct as number];
  }
  return {
    index,
    kind: q.kind,
    scored: isScoredKind(q.kind),
    correct,
    counts,
    answered: answers.length,
    correctCount: answers.filter((a) => a.correct === true).length,
    ...(q.kind === 'slider' ? { margin: q.config.margin as number } : {}),
    ...(forHost && freeText
      ? {
          typed: typedSpellings(answers, freeTextCap(q.kind)),
        }
      : {}),
    ...(forHost && hiddenCount > 0 ? { typedHidden: hiddenCount } : {}),
  };
}
