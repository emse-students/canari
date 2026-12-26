import { BadRequestException } from '@nestjs/common';
import { REVIEW_NOTE_MAX, parseReviewPatch } from './answer-review';

/** A manager's review of an answer (G-REVIEW): what a body may carry, decided on the server. */
describe('parseReviewPatch', () => {
  it('accepts a status alone, a note alone, or both', () => {
    expect(parseReviewPatch({ status: 'accepted' })).toEqual({ status: 'accepted' });
    expect(parseReviewPatch({ note: 'call back' })).toEqual({ note: 'call back' });
    expect(parseReviewPatch({ status: 'rejected', note: 'full' })).toEqual({
      status: 'rejected',
      note: 'full',
    });
  });

  it('keeps a key that is left out, and clears on null', () => {
    const patch = parseReviewPatch({ status: null });
    expect('status' in patch).toBe(true);
    expect(patch.status).toBeNull();
    expect('note' in patch).toBe(false);
  });

  it('trims a note, and an empty one clears it', () => {
    expect(parseReviewPatch({ note: '  hello  ' })).toEqual({ note: 'hello' });
    expect(parseReviewPatch({ note: '   ' })).toEqual({ note: null });
  });

  it('refuses a status that is not known, as a typed 400', () => {
    expect(() => parseReviewPatch({ status: 'maybe' })).toThrow(BadRequestException);
    expect(() => parseReviewPatch({ status: 'maybe' })).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'FORM_REVIEW_INVALID' }),
      })
    );
  });

  it('refuses a note longer than the bound, and accepts one at the bound', () => {
    expect(() => parseReviewPatch({ note: 'a'.repeat(REVIEW_NOTE_MAX + 1) })).toThrow(
      BadRequestException
    );
    expect(parseReviewPatch({ note: 'a'.repeat(REVIEW_NOTE_MAX) }).note).toHaveLength(
      REVIEW_NOTE_MAX
    );
  });

  it('refuses a body that is not an object, an empty one and an unknown field', () => {
    for (const body of [null, 'x', [], 3, {}, { status: 'accepted', reviewedBy: 'me' }]) {
      expect(() => parseReviewPatch(body)).toThrow(BadRequestException);
    }
  });

  it('refuses a note that is not text', () => {
    expect(() => parseReviewPatch({ note: 4 })).toThrow(BadRequestException);
  });
});
