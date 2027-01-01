import { AssociationsService } from './associations.service';
import { PostNotificationsService } from '../posts/post-notifications.service';

/**
 * WHAT THE PARTIES ARE ACTUALLY TOLD for the space causes (reform F7), not only which key a cause maps
 * to: the row `notifyEventReopenedParties` writes, and the replay of a validator's row as the party
 * notice it replaced once the validator's right is gone.
 */
describe("a change of an event's spaces tells its parties", () => {
  const ev = { id: 'ev-12345678', associationId: 'asso-1', title: 'Gala' };

  it.each(['audience_changed', 'reach_changed', 'governor_changed', 'space_added'] as const)(
    '%s writes one event_pending_spaces row per party, the validators left out',
    async (reason) => {
      const createNotifications = jest.fn().mockResolvedValue(1);
      const service = Object.create(AssociationsService.prototype) as Record<string, unknown>;
      Object.assign(service, {
        logger: { log: jest.fn(), warn: jest.fn(), debug: jest.fn() },
        notifications: { createNotifications },
      });

      await (
        service as never as {
          notifyEventReopenedParties: (...a: unknown[]) => Promise<void>;
        }
      ).notifyEventReopenedParties(
        ev,
        reason,
        'actor-1',
        new Set(['p1', 'p2', 'v1']),
        new Set(['v1'])
      );

      expect(createNotifications).toHaveBeenCalledTimes(1);
      expect(createNotifications).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientIds: ['p1', 'p2'],
          type: 'event_pending_spaces',
          postId: 'asso-1',
          text: 'Gala',
          meta: { reason, eventId: 'ev-12345678' },
        })
      );
    }
  );

  it('a partner leaving writes nothing and says so', async () => {
    const createNotifications = jest.fn();
    const log = jest.fn();
    const service = Object.create(AssociationsService.prototype) as Record<string, unknown>;
    Object.assign(service, {
      logger: { log, warn: jest.fn(), debug: jest.fn() },
      notifications: { createNotifications },
    });
    await (
      service as never as {
        notifyEventReopenedParties: (...a: unknown[]) => Promise<void>;
      }
    ).notifyEventReopenedParties(ev, 'coorganiser_left', 'actor-1', new Set(['p1']), new Set());
    expect(createNotifications).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
  });

  it.each(['audience_changed', 'reach_changed', 'governor_changed', 'space_added'] as const)(
    'a validator row that is now only a party row replays as event_pending_spaces (%s)',
    async (reason) => {
      const row = {
        id: 'row-1',
        type: 'event_proposed',
        meta: { reason, audience: 'validators', toldAsParty: true, eventId: 'ev-1' },
      };
      const service = Object.create(PostNotificationsService.prototype) as Record<string, unknown>;
      Object.assign(service, {
        logger: { log: jest.fn(), warn: jest.fn(), debug: jest.fn() },
        notifRepo: { manager: { query: jest.fn().mockResolvedValue([{ id: 'row-1' }]) } },
      });

      await (
        service as never as {
          serveReplacedPartyNotices: (rows: unknown[]) => Promise<void>;
        }
      ).serveReplacedPartyNotices([row]);

      expect(row.type).toBe('event_pending_spaces');
      expect(row.meta).toEqual({ reason, eventId: 'ev-1' });
    }
  );
});
