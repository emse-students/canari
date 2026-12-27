import { ConflictException, Logger } from '@nestjs/common';
import { assertEventEditBase, EVENT_EDIT_STALE } from './event-edit-base';

const ev = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Soiree',
  description: null,
  startsAt: new Date('2026-12-30T19:00:00.000Z'),
  endsAt: null,
  kind: 'event',
} as any;

describe('assertEventEditBase', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('lets an edit with no base through (a direct edit)', () => {
    expect(() => assertEventEditBase(ev, undefined)).not.toThrow();
  });

  it('lets an edit through when every named field still holds, seconds ignored', () => {
    expect(() =>
      assertEventEditBase(ev, {
        title: 'Soiree',
        description: '',
        startsAt: '2026-12-30T19:00:30.000Z',
        endsAt: null,
        kind: 'event',
      })
    ).not.toThrow();
  });

  it('compares texts trimmed: a legacy untrimmed stored title is no change', () => {
    expect(() =>
      assertEventEditBase({ ...ev, title: '  Soiree ' }, { title: 'Soiree' })
    ).not.toThrow();
  });

  it('ignores a field the edit did not name (an organiser moved the date meanwhile)', () => {
    const moved = { ...ev, startsAt: new Date('2027-01-05T19:00:00.000Z') };
    expect(() => assertEventEditBase(moved, { title: 'Soiree' })).not.toThrow();
  });

  it.each([
    ['title', { title: 'Old' }],
    ['description', { description: 'was' }],
    ['startsAt', { startsAt: '2026-12-29T19:00:00.000Z' }],
    ['endsAt', { endsAt: '2026-12-30T21:00:00.000Z' }],
    ['kind', { kind: 'break' }],
  ])('refuses with a typed 409 when %s changed since', (_name, base) => {
    let thrown: unknown;
    try {
      assertEventEditBase(ev, base);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toMatchObject({
      statusCode: 409,
      code: EVENT_EDIT_STALE,
    });
  });
});
