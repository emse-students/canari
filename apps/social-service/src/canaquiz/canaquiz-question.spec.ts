import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import { normalizeTypedAnswer, validateQuestion, validateQuestions } from './canaquiz-question';

const CASES = JSON.parse(
  readFileSync(
    join(__dirname, '..', '..', '..', '..', 'libs', 'contracts', 'canaquiz-question.cases.json'),
    'utf8'
  ),
  (_k, v) => {
    const m = typeof v === 'string' ? /^<x\*(\d+)>$/.exec(v) : null;
    return m ? 'x'.repeat(Number(m[1])) : v;
  }
).cases as { name: string; question: Record<string, unknown>; reason: string | null }[];

const reasonOf = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (err) {
    if (err instanceof BadRequestException) {
      return (err.getResponse() as { reason: string }).reason;
    }
    throw err;
  }
};

describe('validateQuestion', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(reasonOf(() => validateQuestion(c.question))).toBe(c.reason);
  });

  it('trims every text and keeps only the fields of the kind', () => {
    const q = validateQuestion({
      kind: 'multiple_choice',
      prompt: '  Q  ',
      points: 1000,
      timeLimitSec: undefined,
      config: {
        multi: false,
        extra: 1,
        answers: [{ text: ' A ', correct: true, junk: 1 }, { text: 'B' }],
      },
    });
    expect(q).toEqual({
      kind: 'multiple_choice',
      prompt: 'Q',
      points: 1000,
      timeLimitSec: null,
      config: {
        multi: false,
        answers: [
          { text: 'A', correct: true },
          { text: 'B', correct: false },
        ],
      },
    });
  });
});

describe('normalizeTypedAnswer', () => {
  it('ignores case, repeated spaces and punctuation, keeps accents', () => {
    expect(normalizeTypedAnswer('  Saint-Étienne!  ')).toBe('saintétienne');
    expect(normalizeTypedAnswer('a   b')).toBe('a b');
    expect(normalizeTypedAnswer('Etienne')).not.toBe(normalizeTypedAnswer('Étienne'));
  });
});

describe('validateQuestions', () => {
  const ok = {
    kind: 'true_false',
    prompt: 'Q',
    points: 0,
    timeLimitSec: null,
    config: { correct: true },
  };

  it('names the position of the first broken question', () => {
    let body: { reason: string; index: number } | undefined;
    try {
      validateQuestions([ok, ok, { ...ok, prompt: '' }]);
    } catch (err) {
      body = (err as BadRequestException).getResponse() as typeof body;
    }
    expect(body).toMatchObject({ code: 'CANAQUIZ_INVALID', reason: 'prompt_required', index: 2 });
  });

  it('refuses more than 100 questions and a list that is not a list', () => {
    expect(reasonOf(() => validateQuestions(Array.from({ length: 101 }, () => ok)))).toBe(
      'too_many_questions'
    );
    expect(reasonOf(() => validateQuestions(Array.from({ length: 100 }, () => ok)))).toBeNull();
    expect(reasonOf(() => validateQuestions('nope'))).toBe('questions_not_list');
    expect(reasonOf(() => validateQuestions([42]))).toBe('kind_unknown');
  });
});
