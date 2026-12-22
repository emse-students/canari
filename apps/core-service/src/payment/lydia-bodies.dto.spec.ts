import { ValidationPipe } from '@nestjs/common';
import {
  AddLydiaCashierBodyDto,
  HandOverResponsableBodyDto,
  LydiaRefundBodyDto,
  RevokeLydiaCashierBodyDto,
  SetLydiaResponsableBodyDto,
} from './lydia-bodies.dto';

const pipe = new ValidationPipe({ whitelist: true, transform: true });
const run = (metatype: new () => object, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype }) as Promise<Record<string, unknown>>;

describe('Lydia route bodies survive the whitelist pipe', () => {
  it.each([
    [AddLydiaCashierBodyDto, { userId: 'u', phone: '0600000000', role: 'cashier' }],
    [HandOverResponsableBodyDto, { userId: 'u', phone: '0600000000' }],
    [RevokeLydiaCashierBodyDto, { number: 'previous' }],
    [SetLydiaResponsableBodyDto, { userId: 'u', phone: '0600000000', mode: 'record' }],
    [LydiaRefundBodyDto, { vendorToken: 'vt', orderRef: 'ref', amountCents: 250 }],
  ])('%p keeps every field its handler reads and drops the rest', async (dto, body) => {
    const out = await run(dto, { ...body, stray: 'x' });
    expect(out).toMatchObject(body);
    expect(out).not.toHaveProperty('stray');
  });

  it('lets an empty body through, so the handler answers its own typed 400', async () => {
    await expect(run(LydiaRefundBodyDto, {})).resolves.toBeDefined();
  });
});
