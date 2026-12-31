import { normalizeTypedAnswer, stripInvisible, type ValidQuestion } from './canaquiz-question';
import { judgeOrder, shownOf } from './canaquiz-ordering';
import {
  CANAQUIZ_MAX_OPEN_INPUT_LENGTH,
  CANAQUIZ_MAX_TYPED_INPUT_LENGTH,
  CANAQUIZ_PIN_EDGE,
} from './canaquiz-game.constants';
import {
  CANAQUIZ_MAX_OPEN_ANSWER_LENGTH,
  CANAQUIZ_MAX_TYPED_ANSWER_LENGTH,
  CANAQUIZ_SCORED_KINDS,
} from './canaquiz.constants';

/** A player's answer as the wire carries it; its shape depends on the question's kind. */
export type PlayerAnswer =
  | { choices: number[] } // multiple_choice, poll
  | { value: boolean } // true_false
  | { text: string } // typed_answer, word_cloud, open_answer
  | { order: number[] } // ordering: display positions, first rank first
  | { x: number; y: number } // pin, drop_pin: shares of the image width and height
  | { value: number }; // slider, scale: a whole number in [min, max] (true_false carries a boolean `value`)

/** Whether a question is scored (a poll and a slide are not), and so can build or break a streak. */
export function isScoredKind(kind: string): boolean {
  return (CANAQUIZ_SCORED_KINDS as readonly string[]).includes(kind);
}

/** Whether closing a question can add points to the ranking: a scored one, and a brainstorm (its top ideas). */
export function awardsPoints(kind: string): boolean {
  return isScoredKind(kind) || kind === 'brainstorm';
}

/**
 * Points of a correct answer: HALF the question's points flat, the other half decaying linearly with
 * the time taken. `elapsedMs` is measured by the SERVER, from the question's opening to the answer's
 * receipt; an answer after `limitMs` earns 0. Rounded to a whole point.
 */
export function scoreAnswer(basePoints: number, elapsedMs: number, limitMs: number): number {
  if (basePoints <= 0 || limitMs <= 0 || elapsedMs > limitMs) return 0;
  const taken = Math.max(0, elapsedMs);
  const decay = 1 - taken / limitMs;
  return Math.round(basePoints / 2 + (basePoints / 2) * decay);
}

/**
 * Points of a slider answer: the question's points split 80 % accuracy and 20 % speed (design,
 * `canaquiz-a-live-quiz-anyone-can-run`). `accuracy` is 1 on the exact value and falls linearly to a
 * small positive share at the edge of the margin, so any answer inside the margin earns something.
 * Speed decays linearly with the SERVER-measured time like {@link scoreAnswer}; late earns 0.
 */
export function scoreSlider(
  basePoints: number,
  accuracy: number,
  elapsedMs: number,
  limitMs: number
): number {
  if (basePoints <= 0 || limitMs <= 0 || elapsedMs > limitMs || accuracy <= 0) return 0;
  const speed = 1 - Math.max(0, elapsedMs) / limitMs;
  return Math.round(basePoints * (0.8 * Math.min(1, accuracy) + 0.2 * speed));
}

/** A coordinate as a share of the image: a finite number in `[0, 1]`. */
function isShare(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

/**
 * How far a tap is from the centre of a pin question's circle, in shares of the image WIDTH: the
 * vertical gap is scaled by the image's `ratio` (height over width), so the area is a true circle on
 * the picture and not an ellipse on a wide or tall one.
 */
export function pinDistance(config: Record<string, unknown>, x: number, y: number): number {
  const dx = x - (config.cx as number);
  const dy = (y - (config.cy as number)) * (config.ratio as number);
  return Math.hypot(dx, dy);
}

/**
 * A word-cloud answer in its grouping form: invisible and format characters dropped, trimmed, lower
 * case, runs of spaces collapsed. A word made only of invisible characters comes out empty.
 */
export function cloudWord(text: string): string {
  return stripInvisible(text).trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * An open answer as it is stored: invisible characters dropped, trimmed, runs of spaces collapsed
 * (a newline becomes a space, so the host's card is one paragraph), CASE KEPT as the person wrote it.
 */
export function openAnswerText(text: string): string {
  return stripInvisible(text).trim().replace(/\s+/g, ' ');
}

/**
 * Judges a raw client answer against its question: returns the normalised answer and whether it is
 * correct (`null` for a poll, which has no right answer), or `null` when the shape does not fit the
 * kind. Typed answers use the authoring normaliser, so what was accepted at authoring is what is
 * compared at play.
 */
export function judgeAnswer(
  question: Pick<ValidQuestion, 'kind' | 'config'>,
  raw: unknown
): { answer: PlayerAnswer; correct: boolean | null; accuracy?: number } | null {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
  if (!input) return null;
  const config = question.config;
  switch (question.kind) {
    case 'multiple_choice':
    case 'poll': {
      const answers = config.answers as { correct?: boolean }[];
      const choices = input.choices;
      if (!Array.isArray(choices) || choices.length < 1) return null;
      const ok = choices.every((c) => Number.isInteger(c) && c >= 0 && c < answers.length);
      if (!ok) return null;
      const set = [...new Set(choices as number[])].sort((a, b) => a - b);
      if (set.length !== choices.length) return null;
      if (config.multi === false && set.length > 1) return null;
      if (question.kind === 'poll') return { answer: { choices: set }, correct: null };
      const right = answers.flatMap((a, i) => (a.correct ? [i] : []));
      const correct = right.length === set.length && right.every((v, i) => v === set[i]);
      return { answer: { choices: set }, correct };
    }
    case 'true_false':
      if (typeof input.value !== 'boolean') return null;
      return { answer: { value: input.value }, correct: input.value === config.correct };
    case 'typed_answer': {
      if (typeof input.text !== 'string' || input.text.length > CANAQUIZ_MAX_TYPED_INPUT_LENGTH) {
        return null;
      }
      const typed = normalizeTypedAnswer(input.text);
      const accepted = (config.accepted as string[]).map(normalizeTypedAnswer);
      return {
        answer: { text: stripInvisible(input.text).trim() },
        correct: typed !== '' && accepted.includes(typed),
      };
    }
    case 'word_cloud': {
      // Stored in its grouping form (lower case, one space between words) so that "Chat" and "chat  "
      // are ONE word on the cloud AND one spelling for the host's hide gesture, which matches the
      // stored text exactly. No right answer: never scored.
      if (typeof input.text !== 'string' || input.text.length > CANAQUIZ_MAX_TYPED_INPUT_LENGTH) {
        return null;
      }
      const word = cloudWord(input.text);
      // Counted in code points, as a person counts: an emoji is one character, not two.
      if (
        !word ||
        [...word].length > CANAQUIZ_MAX_TYPED_ANSWER_LENGTH ||
        // Only punctuation draws a blank pill; an emoji is a word.
        /^[\p{P}\p{Z}]*$/u.test(word)
      ) {
        return null;
      }
      return { answer: { text: word }, correct: null };
    }
    case 'open_answer': {
      // Free text for the host's screen, up to 250 characters, never scored. Stored trimmed with its
      // case, so the host's hide gesture (which matches the stored text exactly) hides one text.
      if (typeof input.text !== 'string' || input.text.length > CANAQUIZ_MAX_OPEN_INPUT_LENGTH) {
        return null;
      }
      const text = openAnswerText(input.text);
      // Counted in code points, as a person counts; only punctuation draws a blank card.
      if (
        !text ||
        [...text].length > CANAQUIZ_MAX_OPEN_ANSWER_LENGTH ||
        /^[\p{P}\p{Z}]*$/u.test(text)
      ) {
        return null;
      }
      return { answer: { text }, correct: null };
    }
    case 'ordering': {
      const judged = judgeOrder(shownOf(config), input.order);
      return judged ? { answer: { order: judged.order }, correct: judged.correct } : null;
    }
    case 'slider': {
      const min = config.min as number;
      const max = config.max as number;
      const v = input.value;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) return null;
      const margin = config.margin as number;
      const distance = Math.abs(v - (config.correct as number));
      if (distance > margin) return { answer: { value: v }, correct: false, accuracy: 0 };
      return { answer: { value: v }, correct: true, accuracy: 1 - distance / (margin + 1) };
    }
    case 'pin':
    case 'drop_pin': {
      // A tap on the image, as shares of its width and height. A pin is judged against the circle
      // the author drew (pin), or just kept for the room to see (drop_pin, never scored).
      const { x, y } = input;
      if (!isShare(x) || !isShare(y)) return null;
      if (question.kind === 'drop_pin') return { answer: { x, y }, correct: null };
      const distance = pinDistance(config, x, y);
      const r = config.r as number;
      if (distance > r) return { answer: { x, y }, correct: false, accuracy: 0 };
      return { answer: { x, y }, correct: true, accuracy: 1 - distance / (r + CANAQUIZ_PIN_EDGE) };
    }
    case 'scale': {
      // One whole number on the scale; an opinion, so never scored.
      const v = input.value;
      if (
        typeof v !== 'number' ||
        !Number.isInteger(v) ||
        v < (config.min as number) ||
        v > (config.max as number)
      ) {
        return null;
      }
      return { answer: { value: v }, correct: null };
    }
    default:
      return null;
  }
}
