import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import {
  FORM_DUPLICATE_IMAGE_COPY_FAILED,
  duplicateRefusalMessage,
  duplicateTitle,
} from './duplicate';

describe('duplicateTitle', () => {
  it('is the original title with the copy mark', () => {
    expect(duplicateTitle('Gala')).toBe(m.form_duplicate_title({ title: 'Gala' }));
  });

  it('shortens the original, never the mark, when the title is already at the limit', () => {
    const out = duplicateTitle('x'.repeat(255));
    expect(out.length).toBe(255);
    const mark = m.form_duplicate_title({ title: '' });
    expect(out.endsWith(mark)).toBe(true);
  });
});

describe('duplicateRefusalMessage', () => {
  it('words the image failure, a save refusal and a 403, and falls back to one plain sentence', () => {
    expect(
      duplicateRefusalMessage(new ApiRefusalError(503, FORM_DUPLICATE_IMAGE_COPY_FAILED, 'x'))
    ).toBe(m.form_duplicate_error_image());
    expect(duplicateRefusalMessage(new ApiRefusalError(400, 'FORM_DRAFT_INVALID', 'x'))).toBe(
      m.form_draft_invalid_refusal()
    );
    expect(duplicateRefusalMessage(new ApiRefusalError(403, null, 'x'))).toBe(
      m.form_duplicate_error_forbidden()
    );
    expect(duplicateRefusalMessage(new TypeError('network'))).toBe(m.form_duplicate_error());
  });
});
