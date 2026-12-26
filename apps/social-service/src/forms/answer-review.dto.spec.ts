import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../validation-pipe-options';
import { parseReviewPatch, ReviewSubmissionDto } from './answer-review';

/**
 * THE REVIEW BODY AS PRODUCTION JUDGES IT (global pipe, whitelist on): a measured DTO that still lets
 * `parseReviewPatch` classify a wrong value, and refuses a stray key with the typed code instead of
 * dropping it silently.
 */
describe('ReviewSubmissionDto through the global pipe', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const run = (body: unknown) =>
    pipe.transform(body, { type: 'body', metatype: ReviewSubmissionDto, data: '' });

  it('keeps status and note, and a cleared note (null)', async () => {
    const out = await run({ status: 'accepted', note: null });
    expect(parseReviewPatch(out)).toEqual({ status: 'accepted', note: null });
  });

  it('keeps one key alone: the other stays absent, never an undefined write', async () => {
    expect(parseReviewPatch(await run({ note: ' hello ' }))).toEqual({ note: 'hello' });
    expect(parseReviewPatch(await run({ status: 'rejected' }))).toEqual({ status: 'rejected' });
  });

  it('leaves a wrong value to the handler typed refusal, not a generic 400', async () => {
    const out = await run({ status: 'maybe' });
    expect(() => parseReviewPatch(out)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'FORM_REVIEW_INVALID' }),
      })
    );
  });

  it('refuses a stray key with the typed code, not a silent drop', async () => {
    await expect(run({ note: 'x', reviewedBy: 'someone' })).rejects.toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'FORM_REVIEW_INVALID' }),
      })
    );
  });
});
