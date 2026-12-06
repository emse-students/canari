import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { ModerationActReasonDto, MuteUserDto } from './moderation.dto';

const errorsOf = async (body: unknown) =>
  (await validate(plainToInstance(ModerationActReasonDto, body))).map((e) => e.property);

describe('ModerationActReasonDto - the optional reason of a hide, a delete and a comment delete', () => {
  it.each([[{}], [{ reason: 'spam' }], [{ note: 'words' }], [{ reason: 'other', note: 'x' }]])(
    'accepts %j',
    async (body) => {
      expect(await errorsOf(body)).toEqual([]);
    }
  );

  it('refuses a code outside the reason list', async () => {
    expect(await errorsOf({ reason: 'because' })).toEqual(['reason']);
  });

  it('refuses a 501-character note and accepts 500', async () => {
    expect(await errorsOf({ note: 'x'.repeat(501) })).toEqual(['note']);
    expect(await errorsOf({ note: 'x'.repeat(500) })).toEqual([]);
  });

  it('refuses a note that is not text', async () => {
    expect(await errorsOf({ note: 5 })).toEqual(['note']);
  });
});

describe('MuteUserDto - the free text stays, the code is added', () => {
  const errors = async (body: unknown) =>
    (await validate(plainToInstance(MuteUserDto, body))).map((e) => e.property);

  it('accepts the old free-text body unchanged, and a code beside it', async () => {
    expect(await errors({ reason: 'a message' })).toEqual([]);
    expect(await errors({ reason: 'a message', reasonCode: 'harassment' })).toEqual([]);
    expect(await errors({})).toEqual([]);
  });

  it('refuses a code outside the reason list', async () => {
    expect(await errors({ reasonCode: 'because' })).toEqual(['reasonCode']);
  });
});
