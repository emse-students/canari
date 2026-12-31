import { EVENT_REOPEN_NOTIFICATION_TYPE, type EventReopenReason } from './event-reopen';
import {
  EVENT_PENDING_SPACES_MIN_CLIENT_VERSION,
  NOTIFICATION_TYPE_MIN_CLIENT,
  PUSH_KEY_MIN_CLIENT,
} from '../push/notification-client-floor';

/**
 * Which cause tells the event's PARTIES why it went back to the queue (reform F7). A cause that
 * returns slices to pending owns a typed sentence; `coorganiser_left` re-asks nothing (a set that
 * only shrank keeps its validation, owner 2026-12-28), so it owns none, and that is deliberate.
 */
describe('EVENT_REOPEN_NOTIFICATION_TYPE', () => {
  const reopening: EventReopenReason[] = [
    'date_moved',
    'coorganiser_joined',
    'audience_changed',
    'reach_changed',
    'governor_changed',
    'space_added',
  ];

  it.each(reopening)('%s tells the parties with a typed notice', (reason) => {
    expect(EVENT_REOPEN_NOTIFICATION_TYPE[reason]).toBeDefined();
  });

  it('a partner leaving re-asks nothing, so it tells nobody', () => {
    expect(EVENT_REOPEN_NOTIFICATION_TYPE.coorganiser_left).toBeUndefined();
  });

  it('the four space causes share one sentence, floored at the build that draws it', () => {
    for (const reason of [
      'audience_changed',
      'reach_changed',
      'governor_changed',
      'space_added',
    ] as const) {
      expect(EVENT_REOPEN_NOTIFICATION_TYPE[reason]).toBe('event_pending_spaces');
    }
    expect(NOTIFICATION_TYPE_MIN_CLIENT.event_pending_spaces).toBe(
      EVENT_PENDING_SPACES_MIN_CLIENT_VERSION
    );
    expect(PUSH_KEY_MIN_CLIENT.event_pending_spaces).toBe(EVENT_PENDING_SPACES_MIN_CLIENT_VERSION);
  });
});
