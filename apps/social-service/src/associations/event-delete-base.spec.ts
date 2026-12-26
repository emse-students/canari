import { ConflictException, Logger } from '@nestjs/common';
import { assertEventDeleteBase, EVENT_DELETE_STALE } from './event-delete-base';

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
  at: '2026-12-26T10:00:00.000Z',
};
const none = { participantsSince: 0, exceptionsSince: 0 };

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

  it('lets a direct delete (no base) through whatever the facts', () => {
    expect(() =>
      assertEventDeleteBase(ev, undefined, { participantsSince: 9, exceptionsSince: 9 })
    ).not.toThrow();
  });

  it('lets an owed delete through when nothing changed (seconds ignored)', () => {
    expect(() => assertEventDeleteBase(ev, base, none)).not.toThrow();
  });

  it.each([
    ['title', { ...base, title: 'Other' }, none],
    ['startsAt', { ...base, startsAt: '2026-12-31T19:00:00.000Z' }, none],
    ['kind', { ...base, kind: 'meeting' }, none],
    ['registrations', base, { participantsSince: 1, exceptionsSince: 0 }],
    ['sessions', base, { participantsSince: 0, exceptionsSince: 2 }],
  ])('refuses 409 EVENT_DELETE_STALE when %s changed since', (_n, b, facts) => {
    const body = refusal(() => assertEventDeleteBase(ev, b, facts));
    expect(body.code).toBe(EVENT_DELETE_STALE);
  });
});
