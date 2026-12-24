import { normalizeTypedAnswer, type ValidQuestion } from './canaquiz-question';
import { judgeOrder, shownOf } from './canaquiz-ordering';
import { CANAQUIZ_MAX_TYPED_INPUT_LENGTH } from './canaquiz-game.constants';
import { CANAQUIZ_SCORED_KINDS } from './canaquiz.constants';

/** A player's answer as the wire carries it; its shape depends on the question's kind. */
export type PlayerAnswer =
  | { choices: number[] } // multiple_choice, poll
  | { value: boolean } // true_false
  | { text: string } // typed_answer
  | { order: number[] }; // ordering: display positions, first rank first

/** Whether a question is scored (a poll and a slide are not), and so can build or break a streak. */
export function isScoredKind(kind: string): boolean {
  return (CANAQUIZ_SCORED_KINDS as readonly string[]).includes(kind);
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
 * Judges a raw client answer against its question: returns the normalised answer and whether it is
 * correct (`null` for a poll, which has no right answer), or `null` when the shape does not fit the
 * kind. Typed answers use the authoring normaliser, so what was accepted at authoring is what is
 * compared at play.
 */
export function judgeAnswer(
  question: Pick<ValidQuestion, 'kind' | 'config'>,
  raw: unknown
): { answer: PlayerAnswer; correct: boolean | null } | null {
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
        answer: { text: input.text.trim() },
        correct: typed !== '' && accepted.includes(typed),
      };
    }
    case 'ordering': {
      const judged = judgeOrder(shownOf(config), input.order);
      return judged ? { answer: { order: judged.order }, correct: judged.correct } : null;
    }
    default:
      return null;
  }
}
