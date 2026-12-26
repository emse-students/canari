import { ConflictException, Logger } from '@nestjs/common';
import {
  assertEventDeleteBase,
  EVENT_DELETE_STALE,
  registrationMarkers,
} from './event-delete-base';

const ev = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Soiree',
  description: null,
  startsAt: new Date('2026-12-30T19:00:00.000Z'),
  endsAt: null,
  kind: 'event',
} as any;
const base = {
  title: 'Soiree',
  description: '',
  startsAt: '2026-12-30T19:00:30.000Z',
  endsAt: null,
  kind: 'event',
  marker: '2.1000:0.0',
};
const same = '2.1000:0.0';

function refusal(fn: () => void): any {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ConflictException);
    return (e as ConflictException).getResponse();
  }
  throw new Error('expected a refusal');
}

describe('assertEventDeleteBase', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('lets a direct delete (no base) through whatever the marker', () => {
    expect(() => assertEventDeleteBase(ev, undefined, '9.9:9.9')).not.toThrow();
  });

  it('lets an owed delete through when nothing changed (seconds ignored)', () => {
    expect(() => assertEventDeleteBase(ev, base, same)).not.toThrow();
  });

  it.each([
    ['title', { ...base, title: 'Other' }, same],
    ['startsAt', { ...base, startsAt: '2026-12-31T19:00:00.000Z' }, same],
    ['kind', { ...base, kind: 'meeting' }, same],
    ['a registration arrived', base, '3.2000:0.0'],
    ['a leave then a join (same count)', base, '2.3000:0.0'],
    ['a session change', base, '2.1000:1.4000'],
    ['no marker was served', { ...base, marker: '' }, same],
  ])('refuses 409 EVENT_DELETE_STALE when %s', (_n, b, marker) => {
    expect(refusal(() => assertEventDeleteBase(ev, b, marker)).code).toBe(EVENT_DELETE_STALE);
  });
});

describe('registrationMarkers', () => {
  const rows = (p: [string, string], x: [string, string]) =>
    jest.fn(async (sql: string) =>
      sql.includes('event_participants')
        ? [{ id: 'e1', n: p[0], newest: p[1] }]
        : [{ id: 'e1', n: x[0], newest: x[1] }]
    );
  const of = async (q: ReturnType<typeof rows>, id = 'e1') =>
    (await registrationMarkers(q, [id])).get(id);

  it('is stable for the same state, opaque (no count readable) and moves with every change', async () => {
    const a = await of(rows(['2', '1000'], ['1', '4000']));
    expect(a).toBe(await of(rows(['2', '1000'], ['1', '4000'])));
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(await of(rows(['3', '2000'], ['1', '4000']))).not.toBe(a); // a registration arrived
    expect(await of(rows(['2', '3000'], ['1', '4000']))).not.toBe(a); // a leave then a join
    expect(await of(rows(['2', '1000'], ['2', '5000']))).not.toBe(a); // a session change
  });

  it('answers every asked event, an event with none included', async () => {
    const m = await registrationMarkers(rows(['2', '1000'], ['1', '4000']), ['e1', 'e2']);
    expect(m.size).toBe(2);
    expect(m.get('e2')).not.toBe(m.get('e1'));
  });
});

describe('registrationMarkers: an exception edited in place', () => {
  it('moves when an exception row changes while its count stays the same', async () => {
    const q = (digest: string) =>
      jest.fn(async (sql: string) =>
        sql.includes('event_participants')
          ? [{ id: 'e1', n: '2', newest: '1000' }]
          : [{ id: 'e1', n: '1', newest: digest }]
      );
    const a = (await registrationMarkers(q('hash-of-rows-v1'), ['e1'])).get('e1');
    const b = (await registrationMarkers(q('hash-of-rows-v2'), ['e1'])).get('e1');
    expect(a).not.toBe(b);
  });

  it('asks the database for a CONTENT hash of the exception rows, not a creation clock', async () => {
    const seen: string[] = [];
    await registrationMarkers(
      async (sql) => {
        seen.push(sql);
        return [];
      },
      ['e1']
    );
    const exceptionSql = seen.find((s) => s.includes('association_calendar_event_exceptions'))!;
    expect(exceptionSql).toContain('md5(string_agg(x::text');
    expect(exceptionSql).not.toContain('created_at');
  });
});

describe('DeleteAssociationCalendarEventDto', () => {
  it('accepts a base with no marker (it defaults to "" and gets the typed 409, not a 400)', async () => {
    const { plainToInstance } = await import('class-transformer');
    const { validate } = await import('class-validator');
    const { DeleteAssociationCalendarEventDto } = await import('./dto/association.dto');
    const dto = plainToInstance(DeleteAssociationCalendarEventDto, {
      base: { title: 'Soiree', startsAt: '2026-12-30T19:00:00.000Z' },
    });
    expect(await validate(dto)).toEqual([]);
    expect(dto.base?.marker).toBe('');
  });
});
