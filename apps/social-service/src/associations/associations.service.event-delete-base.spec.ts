import { ConflictException, Logger } from '@nestjs/common';
import { AssociationsService } from './associations.service';
import { EVENT_DELETE_STALE, registrationMarkers } from './event-delete-base';

/**
 * THE OWED-DELETE GUARD IS WIRED INTO THE DELETE: a delete naming a `base` the event no longer holds
 * (or after which a registration was created) is a typed 409 and deletes NOTHING; a delete with no
 * base is unaffected and reads nothing. Fails if the call is moved or dropped from
 * `deleteCalendarEvent`.
 */
function makeService(marker: { participants: string; exceptions: string }) {
  const row = {
    id: 'ev-1',
    associationId: 'asso-1',
    title: 'Gala',
    description: null,
    startsAt: new Date('2026-10-06T18:00:00.000Z'),
    endsAt: null,
    kind: 'event',
    imageMediaId: null,
  };
  const tx = {
    delete: jest.fn(async () => undefined),
    query: jest.fn(async (sql: string) =>
      sql.includes('FOR UPDATE')
        ? []
        : sql.includes('event_participants')
          ? [
              {
                id: 'ev-1',
                n: marker.participants.split('.')[0],
                newest: marker.participants.split('.')[1],
              },
            ]
          : [
              {
                id: 'ev-1',
                n: marker.exceptions.split('.')[0],
                newest: marker.exceptions.split('.')[1],
              },
            ]
    ),
  };
  const calendarRepo = {
    delete: jest.fn(async () => undefined),
    query: jest.fn(async () => []),
    manager: { transaction: jest.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)) },
  };
  const service = new AssociationsService(
    undefined as never,
    undefined as never,
    calendarRepo as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    { enabled: () => false, tell: async () => 0 } as never
  );
  const s = service as any;
  s.findById = jest.fn(async () => ({}));
  s.findCalendarEventForAssociation = jest.fn(async () => row);
  s.releaseMedia = jest.fn(async () => undefined);
  s.tellAdminQueues = jest.fn(async () => undefined);
  return { service, calendarRepo, tx };
}

/** The marker the server served with the event: computed by the real function from a given state. */
async function served(participants: string, exceptions: string): Promise<string> {
  const q = async (sql: string) =>
    sql.includes('event_participants')
      ? [{ id: 'ev-1', n: participants.split('.')[0], newest: participants.split('.')[1] }]
      : [{ id: 'ev-1', n: exceptions.split('.')[0], newest: exceptions.split('.')[1] }];
  return (await registrationMarkers(q, ['ev-1'])).get('ev-1') as string;
}

const base = {
  title: 'Gala',
  description: '',
  startsAt: '2026-10-06T18:00:00.000Z',
  endsAt: null,
  kind: 'event',
};

describe('deleteCalendarEvent owed-delete guard', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('refuses and deletes nothing when a registration arrived after the base, whatever the device clock', async () => {
    // The base carries NO time: a device clock years ahead cannot hide the new registration.
    const { service, tx, calendarRepo } = makeService({
      participants: '2.2000',
      exceptions: '0.0',
    });
    const err = await service
      .deleteCalendarEvent('asso-1', 'ev-1', {
        base: { ...base, marker: await served('1.1000', '0.0') },
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ code: EVENT_DELETE_STALE });
    expect(tx.delete).not.toHaveBeenCalled();
    expect(calendarRepo.delete).not.toHaveBeenCalled();
  });

  it('takes the event row lock before the check, and deletes when the marker is unchanged', async () => {
    const { service, tx } = makeService({ participants: '1.1000', exceptions: '0.0' });
    await service.deleteCalendarEvent('asso-1', 'ev-1', {
      base: { ...base, marker: await served('1.1000', '0.0') },
    });
    expect((tx.query.mock.calls as unknown as string[][])[0][0]).toContain('FOR UPDATE');
    expect(tx.delete).toHaveBeenCalled();
  });

  it('a direct delete (no base) reads nothing and deletes whatever exists', async () => {
    const { service, calendarRepo, tx } = makeService({ participants: '5.9', exceptions: '5.9' });
    await service.deleteCalendarEvent('asso-1', 'ev-1', {});
    expect(calendarRepo.query).not.toHaveBeenCalled();
    expect(tx.query).not.toHaveBeenCalled();
    expect(calendarRepo.delete).toHaveBeenCalled();
  });
});
