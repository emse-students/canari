import { BadRequestException, Logger, ValidationPipe } from '@nestjs/common';
import { AdminFlagJournalQueryDto } from './dto/user.dto';
import { decodeJournalCursor, encodeJournalCursor } from './admin-flag-journal';

const POSITION = { at: '2026-12-01T10:00:00.123456Z', id: '11111111-2222-3333-4444-555555555555' };

describe('the admin-flag journal cursor', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('reads back exactly what it wrote, microseconds included', () => {
    expect(decodeJournalCursor(encodeJournalCursor(POSITION))).toEqual(POSITION);
  });

  it.each([
    ['not base64 json', 'zzz'],
    ['another shape', Buffer.from('{"a":1}').toString('base64url')],
    [
      'a time in milliseconds only',
      Buffer.from(JSON.stringify({ ...POSITION, at: '2026-12-01T10:00:00.123Z' })).toString(
        'base64url'
      ),
    ],
    [
      'an id that is not a uuid',
      Buffer.from(JSON.stringify({ ...POSITION, id: "1'; --" })).toString('base64url'),
    ],
  ])('refuses %s with a 400', (_name, cursor) => {
    expect(() => decodeJournalCursor(cursor)).toThrow(
      expect.objectContaining({ status: 400 }) as unknown as Error
    );
  });
});

describe('the journal query is typed (CodeQL js/type-confusion-through-parameter-tampering)', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const read = (query: unknown) =>
    pipe.transform(query, { type: 'query', metatype: AdminFlagJournalQueryDto });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('refuses a repeated cursor (?cursor=a&cursor=b reaches Express as an array) with a 400', async () => {
    await expect(read({ cursor: ['a', 'b'] })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a repeated or non-numeric limit, and one out of range, with a 400', async () => {
    await expect(read({ limit: ['5', '6'] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(read({ limit: 'many' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(read({ limit: '0' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(read({ limit: '201' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts none, a cursor string and a numeric limit', async () => {
    await expect(read({})).resolves.toEqual({});
    await expect(read({ cursor: 'abc', limit: '25' })).resolves.toMatchObject({
      cursor: 'abc',
      limit: 25,
    });
  });

  it('the decoder itself refuses a non-string cursor', () => {
    expect(() => decodeJournalCursor(['a', 'b'])).toThrow(
      expect.objectContaining({ status: 400 }) as unknown as Error
    );
  });
});
