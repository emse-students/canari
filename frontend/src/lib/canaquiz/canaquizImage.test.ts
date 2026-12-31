import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));
vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));
vi.mock('$lib/forms/questionImage', () => ({
  prepareQuestionImage: vi.fn(async (f: File) => f),
}));
vi.mock('$lib/utils/mediaRequestLimits', () => ({ assertWithinRequestBudget: vi.fn() }));

import { apiFetch } from '$lib/utils/apiFetch';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { uploadQuizImage } from './api';
import { blankQuestion, changeKind, withImage } from './draft';
import { saveFailureMessage } from './reasons';
import { questionReason } from './validate';
import { m } from '$lib/paraglide/messages';

const ID = '0b6a6d3e-1c2f-4a55-9a1e-3f4d5c6b7a89';
const URL = `/api/media/public/${ID}`;
const file = new File(['x'], 'plan.png', { type: 'image/png' });

describe('a question image in the draft', () => {
  it("is set, replaced and removed on the config without touching the kind's own keys", () => {
    const q = { ...blankQuestion('true_false'), prompt: 'Q' };
    const set = withImage(q, URL, 'a plan');
    expect(set.config).toEqual({ correct: true, imageUrl: URL, imageAlt: 'a plan' });
    expect(questionReason(set)).toBeNull();
    expect(withImage(set, URL, '').config).toEqual({ correct: true, imageUrl: URL });
    expect(withImage(set, '', '').config).toEqual({ correct: true });
  });

  it('survives a change of kind: the picture belongs to the question', () => {
    const q = withImage({ ...blankQuestion('multiple_choice'), prompt: 'Q' }, URL, 'a plan');
    expect(changeKind(q, 'poll').config).toMatchObject({ imageUrl: URL, imageAlt: 'a plan' });
    expect(changeKind(blankQuestion('poll'), 'slide').config).toEqual({ body: '' });
  });

  it('is refused when it is not a public media route, or its alternative is too long', () => {
    const q = { ...blankQuestion('true_false'), prompt: 'Q' };
    expect(
      questionReason({ ...q, config: { correct: true, imageUrl: 'https://x.test/a.png' } })
    ).toBe('image_invalid');
    expect(
      questionReason({ ...q, config: { correct: true, imageUrl: URL, imageAlt: 'x'.repeat(301) } })
    ).toBe('image_alt_too_long');
  });
});

describe('uploadQuizImage', () => {
  beforeEach(() => vi.mocked(apiFetch).mockReset());

  const ok = () =>
    new Response(JSON.stringify({ imageUrl: URL }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  it('posts to the unbound route on the create page and to the quiz route on an edit', async () => {
    vi.mocked(apiFetch).mockImplementation(async () => ok());
    await expect(uploadQuizImage(null, file)).resolves.toEqual({ imageUrl: URL });
    await uploadQuizImage('q-1', file);
    const urls = vi.mocked(apiFetch).mock.calls.map((c) => c[0]);
    expect(urls).toEqual(['/api/canaquiz/quizzes/image', '/api/canaquiz/quizzes/q-1/image']);
    const init = vi.mocked(apiFetch).mock.calls[0][1] as { method: string; body: FormData };
    expect(init.method).toBe('POST');
    expect(init.body.get('file')).toBeInstanceOf(File);
  });

  it('throws the server refusal, and a save refused over an image says so in words', async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      new Response(
        JSON.stringify({ statusCode: 400, code: 'CANAQUIZ_IMAGE_NOT_YOURS', message: 'x' }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      )
    );
    const err = await uploadQuizImage('q-1', file).catch((e) => e);
    expect(err).toBeInstanceOf(ApiRefusalError);
    expect(saveFailureMessage(err)).toBe(m.canaquiz_error_image_not_yours());
  });
});

describe('an answer image in the draft', () => {
  it('is judged by the same shape rule as a question image, and keeps its text mandatory', () => {
    const mc = (imageUrl: string | undefined, text = 'Paris') => ({
      ...blankQuestion('multiple_choice'),
      prompt: 'Q',
      config: {
        multi: false,
        answers: [
          { text, correct: true, ...(imageUrl ? { imageUrl } : {}) },
          { text: 'Lyon', correct: false },
        ],
      },
    });
    expect(questionReason(mc(URL))).toBeNull();
    expect(questionReason(mc('https://example.org/a.png'))).toBe('image_invalid');
    expect(questionReason(mc(URL, ''))).toBe('choice_text');
  });
});
