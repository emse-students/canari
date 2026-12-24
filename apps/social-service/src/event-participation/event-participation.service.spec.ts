import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AssociationsService } from '../associations/associations.service';
import { EventParticipationService } from './event-participation.service';

/** A service over a fake database answering the event row, and a fake `AssociationsService`. */
function build(row: Record<string, unknown>, organiser = false) {
  const queries: string[] = [];
  const query = jest.fn(async (sql: string) => {
    queries.push(sql);
    if (sql.includes('FROM association_calendar_events WHERE id')) return [row];
    return [];
  });
  const db = { query, manager: { query } } as unknown as DataSource;
  const associations = {
    findCalendarEventForViewer: jest.fn(async () => ({ id: 'e' })),
    mayActOnAny: jest.fn(async () => new Set(organiser ? ['a'] : [])),
  } as unknown as AssociationsService;
  return { service: new EventParticipationService(db, associations), queries, associations };
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 'e',
  associationId: 'a',
  startsAt: new Date(Date.now() + 86_400_000),
  status: 'validated',
  participationMode: 'simple',
  participantLimit: null,
  linkedFormId: null,
  ...over,
});

describe('EventParticipationService refusals', () => {
  beforeAll(() => {
    for (const level of ['log', 'warn', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });
  afterAll(() => jest.restoreAllMocks());

  it('refuses a malformed session key before touching anything', async () => {
    const { service, queries } = build(row());
    await expect(service.join('e', 'not-a-key', 'u')).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_BAD_OCCURRENCE' },
    });
    expect(queries).toEqual([]);
  });

  it('refuses any session key until the series wiring lands, before touching anything', async () => {
    const { service, queries } = build(row());
    await expect(service.join('e', 't1000', 'u')).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_BAD_OCCURRENCE' },
    });
    expect(queries).toEqual([]);
  });

  it('refuses a delay that is not one of the offered four', async () => {
    const { service } = build(row());
    await expect(service.setReminder('e', '', 'u', 45)).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_BAD_DELAY' },
    });
    await expect(service.writeDefault('u', 120)).rejects.toMatchObject({ status: 400 });
  });

  it('refuses "Je participe" on an event with no direct registration, whatever the button said', async () => {
    for (const mode of ['none', 'form']) {
      const { service } = build(row({ participationMode: mode, linkedFormId: 'f' }));
      await expect(service.join('e', '', 'u')).rejects.toMatchObject({
        response: { code: 'EVENT_PARTICIPATION_NOT_SIMPLE' },
      });
    }
  });

  it('refuses to join an event that has started', async () => {
    const { service } = build(row({ startsAt: new Date(Date.now() - 1000) }));
    await expect(service.join('e', '', 'u')).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_OVER' },
    });
  });

  it('shows the list to an organiser only: a 403 for everyone else, who read the count', async () => {
    const { service } = build(row(), false);
    await expect(service.list('e', '', 'u')).rejects.toMatchObject({
      status: 403,
      response: { code: 'EVENT_PARTICIPANTS_ORGANISER_ONLY' },
    });
  });

  it("answers 404 for an event the reader's agenda does not show", async () => {
    const { service, associations } = build(row());
    (associations.findCalendarEventForViewer as jest.Mock).mockResolvedValueOnce(null);
    await expect(service.state('e', '', 'u')).rejects.toMatchObject({ status: 404 });
  });
});
