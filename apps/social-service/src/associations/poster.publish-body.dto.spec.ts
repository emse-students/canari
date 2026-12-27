import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../validation-pipe-options';
import { PublishCarteBodyDto } from './dto/poster.dto';

/**
 * The publish body went through the global pipe as an untyped value; now that it is a class the
 * pipe's `whitelist` must keep exactly the two keys the service reads, and must not turn a wrong
 * shape into a generic 400 (the service answers each with its own typed code).
 */
const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const run = (value: unknown) =>
  pipe.transform(value, { type: 'body', metatype: PublishCarteBodyDto }) as Promise<
    Record<string, unknown>
  >;

describe('PublishCarteBodyDto through the global pipe', () => {
  const fingerprint = 'a'.repeat(64);

  it('keeps a carte object (builds before 1.10.1) and its fingerprint whole', async () => {
    const carte = { units: [{ assoId: 'a1', n: [1, 2, 3] }] };
    const out = await run({ carte, fingerprint });
    expect({ ...out }).toEqual({ carte, fingerprint });
  });

  it('keeps a carte text (builds since 1.10.1)', async () => {
    const carte = JSON.stringify({ units: [] });
    expect({ ...(await run({ carte, fingerprint })) }).toEqual({ carte, fingerprint });
  });

  it('drops a key the service never reads, so a stray field cannot reach it', async () => {
    const out = await run({ carte: '{}', fingerprint, extra: 'x' });
    expect(Object.keys(out).sort()).toEqual(['carte', 'fingerprint']);
  });

  it('lets a body without carte through, for the typed POSTER_PUBLICATION_BODY_INVALID', async () => {
    await expect(run({ fingerprint })).resolves.toBeDefined();
    await expect(run({})).resolves.toBeDefined();
  });
});
