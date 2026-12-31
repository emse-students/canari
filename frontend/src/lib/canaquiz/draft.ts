import type { QuestionKind } from './limits';

/** A question as the editor holds it and the API carries it. */
export interface QuestionDraft {
  kind: QuestionKind;
  prompt: string;
  points: number;
  /** Seconds; null: the quiz's default. */
  timeLimitSec: number | null;
  config: Record<string, unknown>;
}

/** A blank question of a kind, with the defaults its kind needs to be valid once the prompt is typed. */
export function blankQuestion(kind: QuestionKind): QuestionDraft {
  const base = { kind, prompt: '', points: 1000, timeLimitSec: null };
  switch (kind) {
    case 'multiple_choice':
      return {
        ...base,
        config: {
          multi: false,
          answers: [
            { text: '', correct: true },
            { text: '', correct: false },
          ],
        },
      };
    case 'poll':
      return {
        ...base,
        points: 0,
        config: { multi: false, answers: [{ text: '' }, { text: '' }] },
      };
    case 'true_false':
      return { ...base, config: { correct: true } };
    case 'typed_answer':
      return { ...base, config: { accepted: [''] } };
    case 'ordering':
      return { ...base, config: { items: ['', '', ''] } };
    case 'slider':
      return { ...base, config: { min: 0, max: 100, correct: 50, margin: 5 } };
    case 'scale':
      return {
        ...base,
        points: 0,
        config: { min: 1, max: 5, minLabel: '', maxLabel: '', nps: false },
      };
    case 'pin':
      // The circle starts in the middle; the editor sets `ratio` from the image once it is chosen.
      return { ...base, config: { cx: 0.5, cy: 0.5, r: 0.1, ratio: 1 } };
    case 'drop_pin':
      return { ...base, points: 0, config: {} };
    case 'open_answer':
    case 'word_cloud':
    case 'brainstorm':
      return { ...base, points: 0, config: {} };
    case 'slide':
      return { ...base, points: 0, config: { body: '' } };
  }
}

/**
 * Moves a question to a new kind keeping its prompt, its image, and its timer when the kind has one: the
 * kind-specific config starts blank, because an answer list of one kind means nothing in another.
 */
export function changeKind(q: QuestionDraft, kind: QuestionKind): QuestionDraft {
  const next = blankQuestion(kind);
  // The picture belongs to the question, not to its kind: it survives the switch.
  const image =
    typeof q.config.imageUrl === 'string' && q.config.imageUrl !== ''
      ? {
          imageUrl: q.config.imageUrl,
          ...(typeof q.config.imageAlt === 'string' ? { imageAlt: q.config.imageAlt } : {}),
        }
      : {};
  return {
    ...next,
    config: { ...next.config, ...image },
    prompt: q.prompt,
    timeLimitSec: kind === 'slide' ? null : q.timeLimitSec,
    points: next.points === 0 ? 0 : q.points || next.points,
  };
}

/** Moves the item at `from` to `to` in a copy of the list; out-of-range moves return the list as is. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) {
    return [...list];
  }
  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

/**
 * A copy of the question with its picture set (`imageUrl` non-empty) or removed (empty): the URL and
 * its text alternative live in the config beside the kind's own keys, so the kind switch keeps them.
 */
export function withImage(q: QuestionDraft, imageUrl: string, imageAlt: string): QuestionDraft {
  const { imageUrl: _url, imageAlt: _alt, ...rest } = q.config;
  void _url;
  void _alt;
  return {
    ...q,
    config: imageUrl ? { ...rest, imageUrl, ...(imageAlt ? { imageAlt } : {}) } : rest,
  };
}
