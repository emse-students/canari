/// <reference types="jest" />

import { ValidationPipe } from '@nestjs/common';
import { SubmitFormDto } from './form.dto';

/**
 * `submissions.email` is unmapped (dropped later). Builds older than that sent `email: ''` on every
 * submission, so the field must be IGNORED, never refused: a 400 would break every old client.
 * The pipe options are the ones `main.ts` installs globally.
 */
describe('SubmitFormDto - a legacy `email` field', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const meta = { type: 'body' as const, metatype: SubmitFormDto };

  it('accepts a request still carrying an empty `email` and drops the field', async () => {
    const out = (await pipe.transform({ answers: {}, email: '' }, meta)) as unknown as Record<
      string,
      unknown
    >;
    expect(out).not.toHaveProperty('email');
  });

  it('accepts a request still carrying a non-empty `email` and drops the field', async () => {
    const out = (await pipe.transform({ answers: {}, email: 'a@b.fr' }, meta)) as unknown as Record<
      string,
      unknown
    >;
    expect(out).not.toHaveProperty('email');
  });
});
