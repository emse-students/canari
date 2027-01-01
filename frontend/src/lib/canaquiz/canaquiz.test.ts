import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));
vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));

import { apiFetch } from '$lib/utils/apiFetch';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { Log } from '$lib/utils/Log';
import { createQuiz, isCanaquizAvailable, resetCanaquizAvailability, updateQuiz } from './api';
import { blankQuestion, changeKind, moveItem } from './draft';
import * as limits from './limits';
import { REASON_MESSAGES, saveFailureMessage } from './reasons';
import { normalizeTypedAnswer, questionReason } from './validate';

const contractDir = join(process.cwd(), '..', 'libs', 'contracts');
const CONTRACT = JSON.parse(readFileSync(join(contractDir, 'canaquiz-limits.json'), 'utf8'));
const CASES = JSON.parse(
  readFileSync(join(contractDir, 'canaquiz-question.cases.json'), 'utf8'),
  (_k, v) => {
    const m = typeof v === 'string' ? /^<x\*(\d+)>$/.exec(v) : null;
    return m ? 'x'.repeat(Number(m[1])) : v;
  }
).cases as { name: string; question: Record<string, unknown>; reason: string | null }[];

describe('canaquiz limits', () => {
  it('equal libs/contracts/canaquiz-limits.json, the server reads the same file', () => {
    expect(limits.MAX_QUESTIONS).toBe(CONTRACT.maxQuestions);
    expect(limits.MAX_TITLE_LENGTH).toBe(CONTRACT.maxTitleLength);
    expect(limits.MAX_DESCRIPTION_LENGTH).toBe(CONTRACT.maxDescriptionLength);
    expect(limits.MAX_PROMPT_LENGTH).toBe(CONTRACT.maxPromptLength);
    expect(limits.MAX_ANSWER_TEXT_LENGTH).toBe(CONTRACT.maxAnswerTextLength);
    expect(limits.MIN_CHOICES).toBe(CONTRACT.minChoices);
    expect(limits.MAX_CHOICES).toBe(CONTRACT.maxChoices);
    expect(limits.MAX_ACCEPTED_ANSWERS).toBe(CONTRACT.maxAcceptedAnswers);
    expect(limits.MIN_ORDER_ITEMS).toBe(CONTRACT.minOrderItems);
    expect(limits.MAX_ORDER_ITEMS).toBe(CONTRACT.maxOrderItems);
    expect(limits.MAX_SLIDER_SPAN).toBe(CONTRACT.maxSliderSpan);
    expect(limits.MAX_TYPED_ANSWER_LENGTH).toBe(CONTRACT.maxTypedAnswerLength);
    expect(limits.MAX_OPEN_ANSWER_LENGTH).toBe(CONTRACT.maxOpenAnswerLength);
    expect(limits.MAX_SCALE_LABEL_LENGTH).toBe(CONTRACT.maxScaleLabelLength);
    expect(limits.MAX_SCALE_TOP).toBe(CONTRACT.maxScaleTop);
    expect(limits.MIN_SCALE_SPAN).toBe(CONTRACT.minScaleSpan);
    expect(limits.MAX_SLIDE_BODY_LENGTH).toBe(CONTRACT.maxSlideBodyLength);
    expect(limits.MAX_IMAGE_ALT_LENGTH).toBe(CONTRACT.maxImageAltLength);
    expect(limits.MIN_TIME_LIMIT_SEC).toBe(CONTRACT.minTimeLimitSec);
    expect(limits.MAX_TIME_LIMIT_SEC).toBe(CONTRACT.maxTimeLimitSec);
    expect(limits.DEFAULT_TIME_LIMIT_SEC).toBe(CONTRACT.defaultTimeLimitSec);
    expect([...limits.POINTS_STEPS]).toEqual(CONTRACT.pointsSteps);
    expect([...limits.SCORED_KINDS]).toEqual(CONTRACT.scoredKinds);
    expect([...limits.UNSCORED_KINDS]).toEqual(CONTRACT.unscoredKinds);
    expect([...limits.REASONS]).toEqual(CONTRACT.reasons);
    expect(limits.CANAQUIZ_INVALID).toBe(CONTRACT.codes.invalid);
    expect(limits.CANAQUIZ_ASSOCIATION_NOT_YOURS).toBe(CONTRACT.codes.associationNotYours);
    expect(limits.CANAQUIZ_REWRITE_OWNER_ONLY).toBe(CONTRACT.codes.rewriteOwnerOnly);
    expect(limits.CANAQUIZ_REVISION_CONFLICT).toBe(CONTRACT.codes.revisionConflict);
    expect(limits.CANAQUIZ_IMAGE_NOT_YOURS).toBe(CONTRACT.codes.imageNotYours);
  });

  it('has a sentence for every reason the contract names', () => {
    for (const reason of CONTRACT.reasons as limits.QuizReason[]) {
      expect(REASON_MESSAGES[reason], reason).toBeTypeOf('function');
      expect(REASON_MESSAGES[reason]()).not.toBe('');
    }
  });
});

describe('questionReason, the cases the server runs too', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(questionReason(c.question)).toBe(c.reason);
  });

  it('ignores case, punctuation and spacing in a typed answer but keeps accents', () => {
    expect(normalizeTypedAnswer('  Paris!! ')).toBe('paris');
    expect(normalizeTypedAnswer('Ete')).not.toBe(normalizeTypedAnswer('Été'));
  });
});

describe('draft', () => {
  it('a blank question of every kind is incomplete only for its missing text', () => {
    for (const kind of limits.KINDS) {
      const reason = questionReason(blankQuestion(kind));
      expect(reason, kind).toBe('prompt_required');
      expect(questionReason({ ...blankQuestion(kind), prompt: 'Q' }), kind).not.toBe(
        'kind_unknown'
      );
    }
  });

  it('changing the kind keeps the prompt, resets the config and zeroes points of unscored kinds', () => {
    const q = { ...blankQuestion('multiple_choice'), prompt: 'Q', timeLimitSec: 30 };
    const poll = changeKind(q, 'poll');
    expect(poll.prompt).toBe('Q');
    expect(poll.points).toBe(0);
    expect(poll.timeLimitSec).toBe(30);
    expect(changeKind(q, 'slide').timeLimitSec).toBeNull();
    expect(changeKind(q, 'true_false').config).toEqual({ correct: true });
  });

  it('moves an item and leaves the list alone on an out-of-range move', () => {
    expect(moveItem([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);
    expect(moveItem([1, 2, 3], 0, 5)).toEqual([1, 2, 3]);
  });
});

function refusal(status: number, code: string, reason: string | null): Response {
  return new Response(JSON.stringify({ statusCode: status, code, reason, message: 'x' }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('api', () => {
  beforeEach(() => {
    vi.mocked(apiFetch).mockReset();
    resetCanaquizAvailability();
    vi.mocked(Log.i).mockClear();
  });

  it('a 404 on status is "not available", not an error', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response('{}', { status: 404 }));
    await expect(isCanaquizAvailable()).resolves.toBe(false);
  });

  it('a 500 on status throws', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response('{}', { status: 500 }));
    await expect(isCanaquizAvailable()).rejects.toBeInstanceOf(ApiRefusalError);
  });

  it('a settled answer is asked once per session, and logs nothing above debug', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response('{}', { status: 404 }));
    await isCanaquizAvailable();
    await isCanaquizAvailable();
    await isCanaquizAvailable();
    expect(vi.mocked(apiFetch)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(Log.i)).not.toHaveBeenCalled();
  });

  it('an open switch is remembered too', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response('{}', { status: 200 }));
    await expect(isCanaquizAvailable()).resolves.toBe(true);
    await expect(isCanaquizAvailable()).resolves.toBe(true);
    expect(vi.mocked(apiFetch)).toHaveBeenCalledTimes(1);
  });

  it('a failed probe is NOT remembered as off: the next call asks again', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await expect(isCanaquizAvailable()).rejects.toBeInstanceOf(ApiRefusalError);
    await expect(isCanaquizAvailable()).resolves.toBe(true);
    expect(vi.mocked(apiFetch)).toHaveBeenCalledTimes(2);
  });

  it('a refused create carries the code and reason the screen words', async () => {
    vi.mocked(apiFetch).mockResolvedValue(refusal(400, 'CANAQUIZ_INVALID', 'prompt_required'));
    const err = await createQuiz({
      title: 't',
      description: null,
      defaultTimeLimitSec: 20,
      questions: [],
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiRefusalError);
    expect(err.code).toBe('CANAQUIZ_INVALID');
    expect(err.reason).toBe('prompt_required');
    expect(saveFailureMessage(err)).toBe(REASON_MESSAGES.prompt_required());
  });

  it('a stale revision is worded as a conflict', async () => {
    vi.mocked(apiFetch).mockResolvedValue(refusal(409, 'CANAQUIZ_REVISION_CONFLICT', null));
    const err = await updateQuiz('id', {
      title: 't',
      description: null,
      defaultTimeLimitSec: 20,
      questions: [],
      revision: 1,
    }).catch((e) => e);
    expect(saveFailureMessage(err)).not.toBe(saveFailureMessage(new Error('x')));
  });

  it('anything that is not a refusal gets the generic sentence', () => {
    expect(saveFailureMessage(new TypeError('network'))).toBeTypeOf('string');
  });
});
