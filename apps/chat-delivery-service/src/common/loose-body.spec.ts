import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { IsOptional } from 'class-validator';
import { BoundedArray, BoundedString, NestedEach, StrictBody } from './loose-body';

class ItemDto {
  @IsOptional()
  name?: unknown;
}
StrictBody()(ItemDto);

class SampleBody {
  @IsOptional()
  id?: unknown;
  @IsOptional()
  @BoundedString(4)
  blob?: unknown;
  @BoundedArray(2)
  list?: unknown;
  @NestedEach(ItemDto, 2)
  items?: unknown;
}
StrictBody()(SampleBody);

const pipe = new ValidationPipe({ whitelist: true, transform: true });
const run = (value: unknown) =>
  pipe.transform(value, { type: 'body', metatype: SampleBody }) as Promise<SampleBody>;

describe('StrictBody and the bounded body decorators', () => {
  it('accepts a body of declared keys and keeps their values', async () => {
    const out = await run({ id: 'a', blob: 'abcd', list: [1], items: [{ name: 'x' }] });
    expect(out).toMatchObject({ id: 'a', blob: 'abcd', list: [1] });
  });

  it('accepts the empty body', async () => {
    await expect(run({})).resolves.toBeInstanceOf(SampleBody);
  });

  it('refuses a stray key, with a 400, even when it is the only key', async () => {
    await expect(run({ id: 'a', extra: 1 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run({ extra: 1 })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a stray key of a nested entry', async () => {
    await expect(run({ items: [{ name: 'x', extra: 1 }] })).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('bounds an opaque string and an array only when they are one', async () => {
    await expect(run({ blob: 'abcde' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run({ blob: 5 })).resolves.toBeDefined();
    await expect(run({ list: [1, 2, 3] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run({ list: 'not an array' })).resolves.toBeDefined();
    await expect(run({ items: [{}, {}, {}] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run({ items: 'bare' })).resolves.toBeDefined();
    await expect(run({ items: ['bare'] })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('never carries the stray VALUE into the refusal', async () => {
    const err = (await run({ secret: 'hunter2' }).catch((e: unknown) => e)) as Error;
    expect(JSON.stringify(err.message)).not.toContain('hunter2');
  });
});
