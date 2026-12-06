import { Logger } from '@nestjs/common';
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
