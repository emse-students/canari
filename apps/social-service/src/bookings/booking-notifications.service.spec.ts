import { Logger } from '@nestjs/common';
import {
  BookingNotificationsService,
  bookingNoticeMeta,
  noticePlace,
  reminderAssociation,
  reminderLine,
} from './booking-notifications.service';

describe('the association a reminder shows (owner, 2026-10-30)', () => {
  const facts = {
    discoverability: 'listed',
    associationId: 'asso-1',
    associationName: 'Club Musique',
    associationLogoUrl: '/api/media/public/logo1',
  };

  it('is the space owner, with its logo', () => {
    expect(reminderAssociation(facts)).toEqual({
      id: 'asso-1',
      name: 'Club Musique',
      logoUrl: '/api/media/public/logo1',
    });
  });

  it('is nobody on a link-only space (Q-R5), or a personal space', () => {
    expect(reminderAssociation({ ...facts, discoverability: 'link' })).toBeNull();
    expect(reminderAssociation({ ...facts, associationId: null })).toBeNull();
  });

  it('keeps the row when the association has no name yet, drawn under the platform name', async () => {
    expect(reminderAssociation({ ...facts, associationName: null })).toMatchObject({
      id: 'asso-1',
      name: '',
    });
  });

  it('rides the bell row as associationId and logo, and stays the platform without one', async () => {
    const createNotification = jest.fn();
    const service = new BookingNotificationsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { createNotification } as never,
      {} as never
    );
    await service.remind('u1', 'b1', 'Salle · 11:00', reminderAssociation(facts));
    expect(createNotification.mock.calls[0][0]).toMatchObject({
      type: 'booking_reminder',
      actorName: 'Club Musique',
      associationId: 'asso-1',
      associationLogoUrl: '/api/media/public/logo1',
    });
    await service.remind('u1', 'b2', '11:00');
    expect(createNotification.mock.calls[1][0].associationId).toBeUndefined();
    expect(createNotification.mock.calls[1][0].actorName).toBe('Canari');
  });
});

describe('bookingNoticeMeta (the structured facts of a booking notice)', () => {
  const start = new Date('2026-11-03T09:00:00.000Z');

  it('carries the place, the slot start as a UTC instant, the space zone and the word', () => {
    expect(bookingNoticeMeta('Salle fermee', start, 'Europe/Paris', 'desole')).toEqual({
      place: 'Salle fermee',
      startsAt: '2026-11-03T09:00:00.000Z',
      timeZone: 'Europe/Paris',
      word: 'desole',
    });
  });

  it('leaves the place empty on a link-only space (Q-R5) but keeps the slot; no word is empty', () => {
    const place = noticePlace({ spaceName: 'Cabinet', discoverability: 'link', resourceName: 'X' });
    expect(bookingNoticeMeta(place, start, 'Europe/Paris')).toEqual({
      place: '',
      startsAt: '2026-11-03T09:00:00.000Z',
      timeZone: 'Europe/Paris',
      word: '',
    });
  });
});

describe('reminderLine (the push body of a reminder, 2026-11-15)', () => {
  const facts = {
    spaceName: 'Salle de musique',
    discoverability: 'listed',
    resourceName: 'Salle de musique',
  };
  const start = new Date('2026-11-16T13:00:00.000Z'); // 14:00 in Paris

  it('is the time alone-after-place when the reminder goes out the same local day', () => {
    expect(reminderLine(facts, start, 'Europe/Paris', new Date('2026-11-16T12:00:00.000Z'))).toBe(
      'Salle de musique · 14:00'
    );
  });

  it('leads with the date when a day-before reminder goes out the day before', () => {
    expect(reminderLine(facts, start, 'Europe/Paris', new Date('2026-11-15T13:00:00.000Z'))).toBe(
      'Salle de musique · 16/11 14:00'
    );
  });

  it('judges the day on the SPACE clock, not UTC', () => {
    // 23:30 UTC on the 15th is already the 16th in Paris: same local day as a 14:00 slot.
    expect(reminderLine(facts, start, 'Europe/Paris', new Date('2026-11-15T23:30:00.000Z'))).toBe(
      'Salle de musique · 14:00'
    );
  });

  it('is the date and time alone on a link-only space (Q-R5)', () => {
    const link = { ...facts, discoverability: 'link' };
    expect(reminderLine(link, start, 'Europe/Paris', new Date('2026-11-15T13:00:00.000Z'))).toBe(
      '16/11 14:00'
    );
  });
});

describe('requested (a booking tells the managers who opted in, 2026-12-13)', () => {
  const start = new Date('2026-12-14T09:00:00.000Z');

  /** A service over stubs: `optedIn` answers the preference query with the ids it is given. */
  function build(opts: {
    associationId: string | null;
    managers?: string[];
    optedIn: string[];
    holderId?: string;
    participants?: string[];
    discoverability?: string;
  }) {
    const createNotifications = jest.fn(
      async (d: { recipientIds: string[]; text?: string }) => d.recipientIds.length
    );
    const query = jest.fn(async (_sql: string, params: unknown[]) =>
      (params[0] as string[])
        .filter((id) => opts.optedIn.includes(id))
        .map((userId) => ({ userId }))
    );
    const spaces = {
      findOneByOrFail: async () => ({
        id: 's1',
        name: 'Salle de musique',
        discoverability: opts.discoverability ?? 'listed',
        associationId: opts.associationId,
        ownerId: 'owner',
        timeZone: 'Europe/Paris',
      }),
      manager: { query },
    };
    const service = new BookingNotificationsService(
      {
        findOneBy: async () => ({
          id: 'b1',
          resourceId: 'r1',
          holderId: opts.holderId ?? 'booker',
          startsAt: start,
        }),
      } as never,
      { findBy: async () => (opts.participants ?? []).map((userId) => ({ userId })) } as never,
      {
        findOneByOrFail: async () => ({ id: 'r1', spaceId: 's1', name: 'Salle de musique' }),
      } as never,
      spaces as never,
      { createNotifications } as never,
      { listFlagHolders: async () => opts.managers ?? [] } as never
    );
    return { service, createNotifications, query };
  }

  it('tells the opted-in managers, never the booker, with the place and the slot', async () => {
    const { service, createNotifications } = build({
      associationId: 'asso',
      managers: ['m1', 'm2', 'booker'],
      optedIn: ['m1', 'booker'],
    });
    await service.requested('b1', 'booker');
    expect(createNotifications).toHaveBeenCalledTimes(1);
    expect(createNotifications.mock.calls[0][0]).toMatchObject({
      type: 'booking_new',
      recipientIds: ['m1'],
      actorId: 'booker',
      postId: 'b1',
      text: 'Salle de musique · 10:00',
    });
  });

  it('tells nobody when no manager opted in (the default)', async () => {
    const { service, createNotifications } = build({
      associationId: 'asso',
      managers: ['m1', 'm2'],
      optedIn: [],
    });
    await service.requested('b1', 'booker');
    expect(createNotifications).not.toHaveBeenCalled();
  });

  it('does not tell a manager who is the holder or a participant (they have their own notice)', async () => {
    const { service, createNotifications, query } = build({
      associationId: 'asso',
      managers: ['m1', 'holder', 'friend'],
      holderId: 'holder',
      participants: ['friend'],
      optedIn: ['m1', 'holder', 'friend'],
    });
    await service.requested('b1', 'booker');
    expect(query.mock.calls[0][1][0]).toEqual(['m1']);
    expect(createNotifications.mock.calls[0][0].recipientIds).toEqual(['m1']);
  });

  it('tells the owner of a personal space, and names no place on a link-only space', async () => {
    const personal = build({ associationId: null, optedIn: ['owner'] });
    await personal.service.requested('b1', 'booker');
    expect(personal.createNotifications.mock.calls[0][0].recipientIds).toEqual(['owner']);
    const link = build({ associationId: null, optedIn: ['owner'], discoverability: 'link' });
    await link.service.requested('b1', 'booker');
    expect(link.createNotifications.mock.calls[0][0].text).toBe('10:00');
  });

  it('never throws: a failed read is logged and the booking stands', async () => {
    const { service, query } = build({ associationId: 'asso', managers: ['m1'], optedIn: [] });
    query.mockRejectedValueOnce(new Error('db down'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await expect(service.requested('b1', 'booker')).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain('requested not told for b1');
    expect(error.mock.calls[0][0]).toContain('db down');
    error.mockRestore();
  });
});
