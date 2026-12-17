import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../validation-pipe-options';
import { CreatePostDto } from '../posts/dto/post.dto';
import { INSTITUTION_REACH_CODES, parseInstitutionReach } from './institution-reach';

/** The pipe with the options `main.ts` installs: the DTO is judged as production judges it. */
const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const run = (reach: unknown) =>
  pipe.transform(
    { markdown: 'x', reach },
    { type: 'body', metatype: CreatePostDto }
  ) as Promise<CreatePostDto>;
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as BadRequestException).getResponse() as { code?: string };
  }
  return undefined;
};

describe('an institution reach through the global ValidationPipe', () => {
  it('passes a valid reach unchanged to the resolver', async () => {
    const out = await run({ spaces: [{ formation: 'ICM', campus: 'SE' }], public: 'students' });
    expect(parseInstitutionReach(out.reach)).toEqual({
      spaces: [{ formation: 'ICM', campus: 'SE' }],
      public: 'students',
    });
  });

  it('passes what a shipped client sends (extra keys on the reach are dropped, the rest kept)', async () => {
    const out = await run({
      spaces: [{ formation: 'ISMIN', campus: 'GA' }],
      public: 'all',
      legacy: true,
    });
    expect(parseInstitutionReach(out.reach).public).toBe('all');
  });

  it('leaves an empty list, a missing field and an unknown public to the typed refusal', async () => {
    for (const reach of [
      { spaces: [], public: 'all' },
      { spaces: [{ formation: 'ICM' }], public: 'all' },
      { spaces: [{ formation: 'ICM', campus: 'SE' }], public: 'nobody' },
      {},
    ]) {
      const out = await run(reach);
      expect(codeOf(() => parseInstitutionReach(out.reach))?.code).toBe(
        INSTITUTION_REACH_CODES.invalid
      );
    }
  });

  it('answers a generic 400 for the shapes no client sends: a non-array, a non-string, too many', async () => {
    for (const reach of [
      { spaces: 'ICM', public: 'all' },
      { spaces: [{ formation: 1, campus: 'SE' }], public: 'all' },
      { spaces: [{ formation: 'a', campus: 'b' }], public: 3 },
      {
        spaces: Array.from({ length: 65 }, (_, i) => ({ formation: `f${i}`, campus: 'c' })),
        public: 'all',
      },
    ]) {
      await expect(run(reach)).rejects.toBeInstanceOf(BadRequestException);
    }
  });
});
