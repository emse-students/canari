/**
 * A DESTINATION THAT DIFFERS BETWEEN TWO SURFACES IS A BUG NEITHER OF THEM CAN SEE.
 *
 * The bell dropdown and `/notifications` each carried their own copy of this ternary. These pin the
 * one answer, and in particular the two that are easy to get backwards: a calendar manager goes to
 * the queue where they can ACT, and a proposer goes to the agenda where the answer is already
 * applied. Sending either to the other's page is a reader looking at a screen with nothing to do.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  FOLLOW_REQUESTS_ROUTE,
  KNOWN_NOTIFICATION_TYPES,
  LYDIA_PRO_HELP_ROUTE,
  isKnownNotificationType,
  notificationHref,
  resolveNotificationHref,
} from './notificationTarget';

describe('notificationHref', () => {
  it('gives an unknown type NO link, never /posts/<id>', () => {
    expect(notificationHref({ type: 'booking_full', postId: 'x1' })).toBeNull();
    expect(isKnownNotificationType('booking_full')).toBe(false);
    expect(isKnownNotificationType('comment')).toBe(true);
  });

  it('sends a post notification to its post', () => {
    expect(notificationHref({ type: 'comment', postId: 'p1' })).toBe('/posts/p1');
    expect(notificationHref({ type: 'reaction', postId: 'p1' })).toBe('/posts/p1');
    expect(notificationHref({ type: 'mention', postId: 'p1' })).toBe('/posts/p1');
  });

  it('opens a row a comment wrote AT that comment, as its push does', () => {
    for (const type of ['comment', 'reply', 'mention', 'friend_comment']) {
      expect(notificationHref({ type, postId: 'p1', commentId: 'c 1' }), type).toBe(
        '/posts/p1?comment=c%201'
      );
    }
    // A row written before migration 132 names no comment: the post alone.
    expect(notificationHref({ type: 'comment', postId: 'p1', commentId: null })).toBe('/posts/p1');
  });

  it('sends a form reminder to its form', () => {
    expect(notificationHref({ type: 'form_reminder', postId: 'f1' })).toBe('/forms/f1');
  });

  it('sends a member promoted from the waiting list to the form, where the registration is', () => {
    expect(notificationHref({ type: 'form_waitlist_promoted', postId: 'f1' })).toBe('/forms/f1');
    expect(notificationHref({ type: 'form_waitlist_promoted_payment_due', postId: 'f1' })).toBe(
      '/forms/f1'
    );
  });

  it("sends the organiser of a form paid over capacity to that form's RESPONSES", () => {
    expect(notificationHref({ type: 'form_paid_over_capacity', postId: 'f1' })).toBe(
      '/forms?responses=f1'
    );
  });

  it("sends the managers of a form left open to that form's responses, where the three answers are", () => {
    expect(notificationHref({ type: 'form_stale_open', postId: 'f1' })).toBe('/forms?responses=f1');
  });

  it('sends a calendar manager to the queue, where the event can actually be validated', () => {
    // `postId` is the ASSOCIATION here, not an event, and a pending event has no page of its own.
    expect(notificationHref({ type: 'event_proposed', postId: 'assoc-1' })).toBe('/admin/agenda');
  });

  it('sends the proposer to the agenda, at the event the row names while it still exists', () => {
    // `postId` is the ASSOCIATION here: only `meta.eventId` names the event.
    for (const type of [
      'event_validated',
      'event_updated',
      'event_pending',
      'event_pending_coorganiser',
      'event_pending_spaces',
      'event_coorganiser_accepted',
    ]) {
      expect(
        notificationHref({
          type,
          postId: 'assoc-1',
          meta: { eventId: '00000000-0000-4000-8000-000000000e01' },
        }),
        type
      ).toBe('/calendar?event=00000000-0000-4000-8000-000000000e01');
      // A row stored before the id was written keeps the agenda, never a guess by title.
      expect(notificationHref({ type, postId: 'assoc-1' }), type).toBe('/calendar');
      expect(notificationHref({ type, postId: 'assoc-1', meta: { eventId: 7 } }), type).toBe(
        '/calendar'
      );
      // An id the server could not parse is the plain agenda too, never a 400 on arrival.
      expect(notificationHref({ type, postId: 'assoc-1', meta: { eventId: 'x y' } }), type).toBe(
        '/calendar'
      );
    }
  });

  it('keeps the plain agenda for a refusal or a deletion: no event is left to open', () => {
    for (const type of ['event_rejected', 'event_deleted']) {
      expect(
        notificationHref({
          type,
          postId: 'assoc-1',
          meta: { eventId: '00000000-0000-4000-8000-000000000e01' },
        }),
        type
      ).toBe('/calendar');
    }
  });

  it('sends the validators of a co-organisation acceptance to the validation queue, like a proposal', () => {
    const validators = {
      type: 'event_pending_coorganiser',
      postId: 'assoc-1',
      meta: { reason: 'coorganiser_joined', audience: 'validators' },
    };
    expect(notificationHref(validators)).toBe('/admin/agenda');
    // The organiser and the partners (no audience) keep the agenda.
    expect(
      notificationHref({
        type: 'event_pending_coorganiser',
        postId: 'assoc-1',
        meta: { reason: 'coorganiser_joined' },
      })
    ).toBe('/calendar');
    expect(
      notificationHref({
        type: 'event_pending_coorganiser',
        postId: 'assoc-1',
        meta: { reason: 'coorganiser_joined', eventId: '00000000-0000-4000-8000-000000000e01' },
      })
    ).toBe('/calendar?event=00000000-0000-4000-8000-000000000e01');
  });

  it('sends the answer to a profile correction request to the profile, never to a post of that id', () => {
    // `postId` is the REQUEST's id, which has no page: `/posts/<request id>` would be a 404.
    for (const type of [
      'profile_correction_applied',
      'profile_correction_refused',
      'alumni_merge_done',
    ]) {
      expect(notificationHref({ type, postId: 'req-1' }), type).toBe('/profile');
    }
  });

  it('sends an association request to the queue that decides it, and its answer to the requester page', () => {
    // `postId` is the REQUEST's id, which has no page of its own (owner, 2026-12-24).
    expect(notificationHref({ type: 'association_request_pending', postId: 'req-1' })).toBe(
      '/admin/association-requests'
    );
    expect(notificationHref({ type: 'association_request_decided', postId: 'req-1' })).toBe(
      '/associations/request'
    );
  });

  it("opens the post of a friend's activity (engagement WP-9)", () => {
    expect(notificationHref({ type: 'friend_reaction', postId: 'p1' })).toBe('/posts/p1');
    expect(notificationHref({ type: 'friend_comment', postId: 'p1' })).toBe('/posts/p1');
    expect(notificationHref({ type: 'campus_trend', postId: 'p1' })).toBe('/posts/p1');
  });

  it('gives every known type a destination, bar the two resolved by slug', () => {
    // Compared with a hand-written count so a type removed from the set cannot pass silently.
    expect(KNOWN_NOTIFICATION_TYPES.size).toBe(71);
    // The live moderation notices go nowhere: a cut live is deleted when it ends, and a suspension
    // or a withdrawal has no page. Nor does a community's reported nickname: no route opens its
    // "Modifier les pseudos" (owner, 2026-12-01).
    const liveModeration = ['live_cut', 'live_suspended', 'live_withdrawn', 'live_reinstated'];
    for (const type of KNOWN_NOTIFICATION_TYPES) {
      const noHref =
        type === 'repost_proposed' ||
        type === 'coorganise_proposed' ||
        type === 'lydia_payments_active' ||
        type === 'lydia_payments_paused' ||
        type.startsWith('delegation_') ||
        type === 'form_paid_over_capacity_refund' ||
        type === 'community_nickname_report' ||
        // A moderation notice opens a post only when its `meta` says it is a hidden one.
        type === 'moderation_notice' ||
        liveModeration.includes(type);
      expect(notificationHref({ type, postId: 'x1' }) === null, type).toBe(noHref);
    }
  });

  // The payment queues (owner, 2026-12-01).
  it("opens the form's responses for the cash answers waiting there", () => {
    expect(notificationHref({ type: 'form_cash_pending', postId: 'f1' })).toBe(
      '/forms?responses=f1'
    );
  });

  it("opens a delegation request in the RECEIVER's delegation section", async () => {
    await expect(
      resolveNotificationHref(
        { type: 'delegation_requested', postId: 'receiver-1' },
        async () => 'bde-2027'
      )
    ).resolves.toBe('/associations/bde-2027/edit/collection');
  });

  it("opens a refund owed in the taker's purchases, or its delegation section for a delegate's payment", async () => {
    await expect(
      resolveNotificationHref(
        { type: 'form_paid_over_capacity_refund', postId: 'a1', meta: { delegated: false } },
        async () => 'bde-2027'
      )
    ).resolves.toBe('/associations/bde-2027/edit/sales');
    await expect(
      resolveNotificationHref(
        { type: 'form_paid_over_capacity_refund', postId: 'a1', meta: { delegated: true } },
        async () => 'bde-2027'
      )
    ).resolves.toBe('/associations/bde-2027/edit/collection');
  });

  it("opens the form of a member's cash answer about to expire (owner decision of 2026-11-21)", () => {
    expect(notificationHref({ type: 'form_cash_expiring', postId: 'form-1' })).toBe(
      '/forms/form-1'
    );
  });

  it('opens the queue an admin notice announces an item in (owner, 2026-11-18)', () => {
    expect(notificationHref({ type: 'admin_profile_correction', postId: 'req-1' })).toBe(
      '/admin/profile-corrections'
    );
    expect(notificationHref({ type: 'admin_report', postId: 'rep-1' })).toBe('/admin/moderation');
    // A reported nickname told to its community's moderators: no page, the list (2026-12-01).
    expect(notificationHref({ type: 'community_nickname_report', postId: 'rep-2' })).toBeNull();
    expect(notificationHref({ type: 'admin_alumni_duplicate', postId: 'dup-1' })).toBe(
      '/admin/alumni-duplicates'
    );
    // A stored Lydia credential Lydia refuses (2026-12-23): the credentials screen.
    expect(notificationHref({ type: 'admin_lydia_credential_refused', postId: 'asso-1' })).toBe(
      '/admin/platform/payments/credentials'
    );
  });

  // Owner review of #2967: a delegate (a list) paused or resumed opens its DELEGATION section,
  // where it picks a receiver - reached by slug like the Lydia notices.
  it.each(['delegation_revoked', 'delegation_receiver_not_ready', 'delegation_resumed'])(
    '%s opens the entity delegation section',
    async (type) => {
      await expect(
        resolveNotificationHref({ type, postId: 'list-1' }, async () => 'liste-2027')
      ).resolves.toBe('/associations/liste-2027/edit/collection');
    }
  );

  it.each([
    'booking_cancelled',
    'booking_withdrawn',
    'booking_added',
    'booking_new',
    'booking_reminder',
    'booking_changed',
    'booking_removed',
  ])('%s opens Reservations: its postId is a booking, which has no page (WP-N)', (type) => {
    expect(notificationHref({ type, postId: 'booking-1' })).toBe('/bookings');
  });

  it('opens Reservations for a booking space that opened and the agenda for an event (engagement WP-4)', () => {
    expect(isKnownNotificationType('booking_open')).toBe(true);
    expect(isKnownNotificationType('event_open')).toBe(true);
    expect(notificationHref({ type: 'booking_open', postId: 'space-1' })).toBe('/bookings');
    expect(
      notificationHref({ type: 'event_open', postId: '00000000-0000-4000-8000-000000000e01' })
    ).toBe('/calendar?event=00000000-0000-4000-8000-000000000e01');
  });

  it('opens the event the reminder is about (owner, 2026-12-24)', () => {
    expect(isKnownNotificationType('event_reminder')).toBe(true);
    expect(
      notificationHref({ type: 'event_reminder', postId: '00000000-0000-4000-8000-000000000e02' })
    ).toBe('/calendar?event=00000000-0000-4000-8000-000000000e02');
  });

  it('sends a follow request to the inbox and an acceptance to the person who said yes (WP-F4)', () => {
    // `postId` is the ASKER for the first and the accepter for the second - never a post.
    expect(notificationHref({ type: 'follow_request', postId: 'asker-1' })).toBe(
      FOLLOW_REQUESTS_ROUTE
    );
    expect(notificationHref({ type: 'follow_accepted', postId: 'bob-1' })).toBe('/profile/bob-1');
  });

  it("opens the profile of the person whose birthday it is - `postId` is that person's id", () => {
    expect(isKnownNotificationType('birthday')).toBe(true);
    expect(notificationHref({ type: 'birthday', postId: 'ann-1' })).toBe('/profile/ann-1');
  });

  it('a moderation notice opens a post only when it is a hidden one, read-only (decision 14)', () => {
    expect(isKnownNotificationType('moderation_notice')).toBe(true);
    expect(notificationHref({ type: 'moderation_notice', postId: 'p1' })).toBeNull();
    expect(
      notificationHref({ type: 'moderation_notice', postId: 'p1', meta: { openable: false } })
    ).toBeNull();
    expect(
      notificationHref({ type: 'moderation_notice', postId: 'p1', meta: { openable: true } })
    ).toBe('/posts/p1');
  });

  it.each(['live_cut', 'live_suspended', 'live_withdrawn', 'live_reinstated'])(
    'knows %s and gives it no link, so the row is told and inert rather than a dead /posts/<id>',
    (type) => {
      expect(isKnownNotificationType(type)).toBe(true);
      expect(notificationHref({ type, postId: 'live-1' })).toBeNull();
    }
  );

  it('gives a type it has never heard of NO link, so the row can say so instead of a dead /posts/<id>', () => {
    expect(notificationHref({ type: 'something_new', postId: 'x' })).toBeNull();
  });
});

describe('resolveNotificationHref', () => {
  it('sends a republication proposal to the receiving association queue, by slug', async () => {
    // `postId` is the RECEIVING association's id (D38); its page is reached by slug.
    const lookup = vi.fn(async (id: string) => (id === 'assoc-1' ? 'bde' : 'other'));
    await expect(
      resolveNotificationHref({ type: 'repost_proposed', postId: 'assoc-1' }, lookup)
    ).resolves.toBe('/associations/bde/edit/collaborations');
  });

  it('sends a co-organisation proposal to the same queue (D39)', async () => {
    const lookup = vi.fn(async () => 'club');
    await expect(
      resolveNotificationHref({ type: 'coorganise_proposed', postId: 'assoc-2' }, lookup)
    ).resolves.toBe('/associations/club/edit/collaborations');
    expect(lookup).toHaveBeenCalledWith('assoc-2');
  });

  it('sends a new Lydia cashier to the Lydia Pro help page, with no lookup', async () => {
    const lookup = vi.fn(async () => 'never');
    await expect(
      resolveNotificationHref({ type: 'lydia_cashier_added', postId: 'assoc-9' }, lookup)
    ).resolves.toBe(LYDIA_PRO_HELP_ROUTE);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('sends the heir of a Lydia Responsable hand-over to the same page, with no lookup', async () => {
    const lookup = vi.fn(async () => 'never');
    await expect(
      resolveNotificationHref({ type: 'lydia_responsable_handed_over', postId: 'assoc-9' }, lookup)
    ).resolves.toBe(LYDIA_PRO_HELP_ROUTE);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('a refund opens the purchases of the payer, where the payment reads as refunded', () => {
    // `postId` is the ASSOCIATION's id, which that page does not need.
    expect(notificationHref({ type: 'lydia_refund_issued', postId: 'assoc-9' })).toBe(
      '/account/purchases'
    );
  });

  it.each(['lydia_payments_active', 'lydia_payments_paused'])(
    '%s opens the association payments section, by slug',
    async (type) => {
      // `postId` is the ASSOCIATION's id.
      const lookup = vi.fn(async () => 'bde');
      await expect(resolveNotificationHref({ type, postId: 'assoc-9' }, lookup)).resolves.toBe(
        '/associations/bde/edit/collection'
      );
      expect(lookup).toHaveBeenCalledWith('assoc-9');
    }
  );

  it('sends a republication to the post, with no lookup', async () => {
    const lookup = vi.fn(async () => 'never');
    await expect(
      resolveNotificationHref({ type: 'association_repost', postId: 'p1' }, lookup)
    ).resolves.toBe('/posts/p1');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('sends the author of a personal post to their requests, and the proposer to the post (D38b)', () => {
    expect(notificationHref({ type: 'repost_personal_requested', postId: 'p1' })).toBe(
      '/notifications/requests'
    );
    expect(notificationHref({ type: 'repost_personal_accepted', postId: 'p1' })).toBe('/posts/p1');
    expect(notificationHref({ type: 'repost_personal_refused', postId: 'p1' })).toBe('/posts/p1');
  });

  it('rejects when the association cannot be found, rather than guessing a page', async () => {
    const lookup = vi.fn(async () => {
      throw new Error('404');
    });
    await expect(
      resolveNotificationHref({ type: 'repost_proposed', postId: 'gone' }, lookup)
    ).rejects.toThrow('404');
  });
});

describe('isRepeatNavigationToSamePage', () => {
  const at = (pathname: string) => ({ url: { pathname } });
  it('is false for the navigation that mounts the page (cold start, or from another page)', async () => {
    const { isRepeatNavigationToSamePage } = await import('./notificationTarget');
    expect(isRepeatNavigationToSamePage({ from: null, to: at('/posts/p1') })).toBe(false);
    expect(isRepeatNavigationToSamePage({ from: at('/chats'), to: at('/posts/p1') })).toBe(false);
  });
  it('is true for the same path again, and false for another post', async () => {
    const { isRepeatNavigationToSamePage } = await import('./notificationTarget');
    expect(isRepeatNavigationToSamePage({ from: at('/posts/p1'), to: at('/posts/p1') })).toBe(true);
    expect(isRepeatNavigationToSamePage({ from: at('/posts/p1'), to: at('/posts/p2') })).toBe(
      false
    );
  });
});
