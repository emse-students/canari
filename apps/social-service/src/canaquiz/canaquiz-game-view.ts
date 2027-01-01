import type { GameQuestion } from './entities/quiz-game.entity';
import {
  CANAQUIZ_CLOUD_WORDS_SHOWN,
  CANAQUIZ_OPEN_ANSWERS_SHOWN,
  CANAQUIZ_PINS_SHOWN,
  CANAQUIZ_TYPED_SPELLINGS_SHOWN,
} from './canaquiz-game.constants';
import { correctPositions, shownOf } from './canaquiz-ordering';
import { isScoredKind } from './canaquiz-scoring';
import type { BrainstormReveal } from './canaquiz-brainstorm';

/** A question as players see it: never the correct answers. */
export interface PublicQuestion {
  kind: string;
  prompt: string;
  points: number;
  timeLimitSec: number | null;
  multi?: boolean;
  choices?: string[];
  /** Parallel to `choices`: the public image route of each answer, or null. Absent when no answer has one. */
  choiceImages?: (string | null)[];
  /** Ordering: the items in the SHUFFLED order they are shown in; a player answers with positions in this list. */
  items?: string[];
  /** Slider: the bounds a player picks within (never the right value or the margin). */
  min?: number;
  max?: number;
  /** Scale: the words under the lowest and the highest value (empty when the author wrote none), and the NPS variant. */
  minLabel?: string;
  maxLabel?: string;
  nps?: boolean;
  body?: string;
  /** The question's image (a public media route) and its text alternative, when the author set them. */
  imageUrl?: string;
  imageAlt?: string;
}

/** The question without its secrets (the correct flags, the accepted typed answers). */
export function publicQuestion(q: GameQuestion): PublicQuestion {
  const config = q.config;
  const base = {
    kind: q.kind,
    prompt: q.prompt,
    points: q.points,
    timeLimitSec: q.timeLimitSec,
    ...(typeof config.imageUrl === 'string' ? { imageUrl: config.imageUrl } : {}),
    ...(typeof config.imageAlt === 'string' ? { imageAlt: config.imageAlt } : {}),
  };
  if (q.kind === 'multiple_choice' || q.kind === 'poll') {
    const answers = config.answers as { text: string; imageUrl?: string }[];
    // `choiceImages` runs parallel to `choices` (null: no picture) and is sent only when one has a
    // picture. Never the `correct` flag: that stays secret until the reveal.
    const choiceImages = answers.map((a) => (typeof a.imageUrl === 'string' ? a.imageUrl : null));
    return {
      ...base,
      multi: config.multi === true,
      choices: answers.map((a) => a.text),
      ...(choiceImages.some((u) => u !== null) ? { choiceImages } : {}),
    };
  }
  if (q.kind === 'ordering') {
    const items = config.items as string[];
    return { ...base, items: shownOf(config).map((i) => items[i]) };
  }
  if (q.kind === 'slider') {
    return { ...base, min: config.min as number, max: config.max as number };
  }
  if (q.kind === 'scale') {
    return {
      ...base,
      min: config.min as number,
      max: config.max as number,
      minLabel: String(config.minLabel ?? ''),
      maxLabel: String(config.maxLabel ?? ''),
      nps: config.nps === true,
    };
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
  /** Scale: the mean of the answers to one decimal (absent when nobody answered). */
  average?: number;
  /** Scale, NPS variant: the three groups of the net promoter score and the score itself (-100 to 100). */
  nps?: { promoters: number; passives: number; detractors: number; score: number };
  /** Slider: the margin around `correct[0]` that earned points. */
  margin?: number;
  /** Pin: the circle the author drew (shares of the image; the radius is a share of its width). */
  area?: { cx: number; cy: number; r: number; ratio: number };
  /** Pin and drop pin: every pin, anonymous (a pin names nobody), capped; `correct` only for a pin. */
  pins?: { x: number; y: number; correct?: boolean }[];
  /** Brainstorm: the top groups and the counts; never who wrote them. */
  brainstorm?: BrainstormReveal;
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

/** One bar per value of a scale, from its lowest value, and the mean of the answers. */
export function scaleSummary(
  min: number,
  max: number,
  values: readonly number[]
): { counts: number[]; average?: number } {
  const counts = Array.from({ length: max - min + 1 }, () => 0);
  let sum = 0;
  let n = 0;
  for (const v of values) {
    if (!Number.isInteger(v) || v < min || v > max) continue;
    counts[v - min] += 1;
    sum += v;
    n += 1;
  }
  return n > 0 ? { counts, average: Math.round((sum / n) * 10) / 10 } : { counts };
}

/**
 * The net promoter score of a 0 to 10 scale: promoters answered 9 or 10, detractors 0 to 6, passives
 * 7 or 8; the score is promoters minus detractors as a rounded percentage of everyone who answered.
 * `counts` has one entry per value from 0.
 */
export function npsOf(counts: readonly number[]): NonNullable<RevealView['nps']> {
  const sum = (from: number, to: number) => counts.slice(from, to + 1).reduce((a, b) => a + b, 0);
  const promoters = sum(9, 10);
  const passives = sum(7, 8);
  const detractors = sum(0, 6);
  const n = promoters + passives + detractors;
  return {
    promoters,
    passives,
    detractors,
    score: n > 0 ? Math.round(((promoters - detractors) * 100) / n) : 0,
  };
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
  } else if (q.kind === 'pin' || q.kind === 'drop_pin') {
    const inside = answers.filter((a) => a.correct === true).length;
    counts = q.kind === 'pin' ? [inside, answers.length - inside] : [];
  }
  let average: number | undefined;
  let nps: RevealView['nps'];
  if (q.kind === 'scale') {
    const summary = scaleSummary(
      q.config.min as number,
      q.config.max as number,
      answers.map((a) => a.answer.value as number)
    );
    counts = summary.counts;
    average = summary.average;
    if (q.config.nps === true) nps = npsOf(counts);
  }
  return {
    index,
    kind: q.kind,
    scored: isScoredKind(q.kind),
    correct,
    counts,
    answered: answers.length,
    correctCount: answers.filter((a) => a.correct === true).length,
    ...(average !== undefined ? { average } : {}),
    ...(nps ? { nps } : {}),
    ...(q.kind === 'slider' ? { margin: q.config.margin as number } : {}),
    ...(q.kind === 'pin'
      ? {
          area: {
            cx: q.config.cx as number,
            cy: q.config.cy as number,
            r: q.config.r as number,
            ratio: q.config.ratio as number,
          },
        }
      : {}),
    ...(q.kind === 'pin' || q.kind === 'drop_pin' ? { pins: pinsOf(q.kind, answers) } : {}),
    ...(forHost && freeText
      ? {
          typed: typedSpellings(answers, freeTextCap(q.kind)),
        }
      : {}),
    ...(forHost && hiddenCount > 0 ? { typedHidden: hiddenCount } : {}),
  };
}

/** The pins of a pin or drop-pin reveal, in answer order, capped. They carry no player id. */
function pinsOf(kind: string, answers: readonly RevealAnswer[]): NonNullable<RevealView['pins']> {
  const pins: NonNullable<RevealView['pins']> = [];
  for (const a of answers) {
    const { x, y } = a.answer;
    if (typeof x !== 'number' || typeof y !== 'number') continue;
    pins.push(kind === 'pin' ? { x, y, correct: a.correct === true } : { x, y });
    if (pins.length >= CANAQUIZ_PINS_SHOWN) break;
  }
  return pins;
}
