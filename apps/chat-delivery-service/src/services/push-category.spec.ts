/// <reference types="jest" />

import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  CATEGORY_MIN_CLIENT,
  categoriesNameableBy,
  categoryOfDataPush,
  effectiveDisabledCategories,
  isNotificationCategory,
  NOTIFICATION_CATEGORIES,
  OPT_IN_CATEGORIES,
  pushKindOf,
  storedSwitches,
} from './push-category';
import { appVersionAtLeast, HEADERLESS_CLIENT_VERSION } from '../utils/app-version';

/**
 * The map from a push's own fields to the switch that governs it. Every kind of server push that
 * exists is listed here, so adding one without filing it is a visible choice and not an accident.
 */
describe('categoryOfDataPush', () => {
  it.each([
    ['social_mention', 'mentions'],
    ['social_reply', 'comments'],
    ['social_comment', 'comments'],
    ['social_reaction', 'reactions'],
    ['social_association_post', 'posts'],
    ['social_followed_post', 'posts'],
    ['social_association_repost', 'posts'],
    ['social_member_repost', 'posts'],
    ['social_repost_proposed', 'posts'],
    ['social_repost_personal_requested', 'posts'],
    ['social_coorganise_proposed', 'events'],
    ['social_live_started', 'posts'],
    ['social_friend_reaction', 'posts'],
    ['social_friend_comment', 'posts'],
    // A campus trend is a suggestion, its own switch independent of posts (owner, 2026-11-10).
    ['social_campus_trend', 'suggestions'],
    ['social_campus_trend_photo', 'suggestions'],
    ['social_campus_trend_video', 'suggestions'],
    ['social_live_mention', 'mentions'],
    ['social_follow_request', 'follows'],
    ['social_follow_accepted', 'follows'],
    ['social_birthday', 'birthdays'],
    ['chat_join_ask', 'messages'],
    ['form_opening_soon', 'forms'],
    ['form_open', 'forms'],
    ['form_paid_over_capacity', 'forms'],
    ['form_paid_over_capacity_waitlisted', 'forms'],
    ['form_waitlist_promoted', 'forms'],
    ['form_waitlist_promoted_payment_due', 'forms'],
    ['lydia_payments_active', 'forms'],
    ['lydia_payments_paused', 'forms'],
    ['lydia_refund_issued', 'forms'],
    ['event_proposed', 'events'],
    ['event_validated', 'events'],
    ['event_rejected', 'events'],
    ['event_updated', 'events'],
    ['event_deleted', 'events'],
    ['event_pending', 'events'],
    ['event_pending_coorganiser', 'events'],
    ['event_pending_spaces', 'events'],
    ['event_coorganiser_accepted', 'events'],
    ['social_booking_cancelled', 'bookings'],
    ['social_booking_withdrawn', 'bookings'],
    ['social_booking_added', 'bookings'],
    ['social_booking_reminder', 'bookings'],
    ['social_event_reminder', 'events'],
    ['social_booking_changed', 'bookings'],
    ['social_booking_removed', 'bookings'],
    ['social_booking_new', 'booking_managers'],
    ['social_quiet_activity', 'referent_activity'],
    ['social_gallery_new_photos', 'gallery'],
    ['social_booking_open', 'bookings'],
    ['social_event_open', 'events'],
  ])('files contentKey %s under %s', (contentKey, expected) => {
    expect(categoryOfDataPush({ type: 'social', contentKey })).toBe(expected);
  });

  it('files a community salon message under channels', () => {
    expect(categoryOfDataPush({ type: 'channel', channelId: 'c1', mentioned: 'true' })).toBe(
      'channels'
    );
  });

  it('files a direct-message reaction under reactions', () => {
    expect(categoryOfDataPush({ type: 'social', reaction: 'true', groupId: 'g' })).toBe(
      'reactions'
    );
  });

  it('files the legacy form reminder type under forms', () => {
    expect(categoryOfDataPush({ type: 'form_reminder' })).toBe('forms');
  });

  it.each(['channel_read', 'call_ring', 'call_ring_end', 'welcome_request', 'device_revoked'])(
    'never files %s: it must always go out',
    (type) => {
      expect(categoryOfDataPush({ type })).toBeNull();
    }
  );

  /**
   * The live moderation keys, as social-service SENDS them: read out of its `PushContentKey` union
   * (the service boundary has no shared import), so a key renamed or misspelled there fails here
   * rather than reaching a category by accident.
   */
  const LIVE_MODERATION_KEYS = [
    'social_live_cut',
    'social_live_suspended',
    'social_live_withdrawn',
    'social_live_reinstated',
  ];

  it('names the live moderation keys exactly as social-service declares them', () => {
    const source = readFileSync(
      resolve(__dirname, '../../../social-service/src/push/push-content.ts'),
      'utf8'
    );
    const union = source.match(/export type PushContentKey =([\s\S]*?);/);
    const declared = [...(union?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(
      declared.filter(
        (k) =>
          k.startsWith('social_live_') && k !== 'social_live_started' && k !== 'social_live_mention'
      )
    ).toEqual(LIVE_MODERATION_KEYS);
  });

  it.each(LIVE_MODERATION_KEYS)(
    'never files %s: a sanction on the reader own account always goes out',
    (contentKey) => {
      expect(categoryOfDataPush({ type: 'social', contentKey })).toBeNull();
    }
  );

  // A new item in a global admin's queue (owner, 2026-11-18): operational, no switch silences it.
  it.each([
    'social_admin_profile_correction',
    'social_admin_report',
    'social_admin_alumni_duplicate',
    // The merged alumnus's one push (2026-12-26): about their own account, no switch governs it.
    'social_alumni_merge_done',
    'social_community_nickname_report',
  ])('never files %s: an item waiting for the admins always goes out', (contentKey) => {
    expect(categoryOfDataPush({ type: 'social', contentKey })).toBeNull();
  });

  it('never files an explicitly silent frame, whatever it is', () => {
    expect(categoryOfDataPush({ type: 'channel', silent: 'true' })).toBeNull();
  });

  it('knows exactly the ids it lists', () => {
    for (const id of NOTIFICATION_CATEGORIES) expect(isNotificationCategory(id)).toBe(true);
    expect(isNotificationCategory('calls')).toBe(false);
    expect(isNotificationCategory(undefined)).toBe(false);
  });
});

/**
 * THE FLOOR OF EVERY CATEGORY: a save from a build that cannot name a category keeps its stored
 * choice. A new category whose floor does not sit above every headerless build would let a `1.6.9`
 * phone's save switch it back on - so the table is pinned here.
 */
describe('CATEGORY_MIN_CLIENT', () => {
  it('declares a floor for every category and for no other', () => {
    expect(Object.keys(CATEGORY_MIN_CLIENT).sort()).toEqual([...NOTIFICATION_CATEGORIES].sort());
  });

  it('writes every floor as a version or null', () => {
    const unreadable = Object.values(CATEGORY_MIN_CLIENT).filter(
      (floor) => floor !== null && appVersionAtLeast('1.0.0', floor) === null
    );
    expect(unreadable).toEqual([]);
  });

  it('puts suggestions above every headerless build, and lets 1.6.10 name everything', () => {
    expect(appVersionAtLeast(HEADERLESS_CLIENT_VERSION, CATEGORY_MIN_CLIENT.suggestions!)).toBe(
      false
    );
    expect(categoriesNameableBy(undefined)).not.toContain('suggestions');
    // Moderation notices (decision 14) have their switch from 1.9.0: 1.6.10 names all the others.
    expect(categoriesNameableBy('1.6.10')).toEqual(
      NOTIFICATION_CATEGORIES.filter(
        (c) =>
          c !== 'moderation' &&
          c !== 'booking_managers' &&
          c !== 'referent_activity' &&
          c !== 'gallery'
      )
    );
    expect(categoriesNameableBy('1.9.0')).toEqual(
      NOTIFICATION_CATEGORIES.filter(
        (c) => c !== 'booking_managers' && c !== 'referent_activity' && c !== 'gallery'
      )
    );
    // The managers' booking switch (decision 2026-12-13) is drawn from 1.10.2.
    expect(categoriesNameableBy('1.10.2')).toEqual(
      NOTIFICATION_CATEGORIES.filter((c) => c !== 'referent_activity' && c !== 'gallery')
    );
    // The referents' neutral push (owner, 2026-12-19) is switched from 1.12.0, on their home page.
    expect(categoriesNameableBy('1.12.0')).toEqual(
      NOTIFICATION_CATEGORIES.filter((c) => c !== 'gallery')
    );
    // The MiGallery photos notice (N1) is switched from 1.12.1.
    expect(categoriesNameableBy('1.12.1')).toEqual([...NOTIFICATION_CATEGORIES]);
  });

  it('gives the moderation notices a switch and NO push: no content key files under it', () => {
    expect(NOTIFICATION_CATEGORIES).toContain('moderation');
    expect(OPT_IN_CATEGORIES).not.toContain('moderation');
    expect(effectiveDisabledCategories(null)).not.toContain('moderation');
  });

  it('names for each build what its settings screen drew (read from the release tags)', () => {
    expect(categoriesNameableBy('1.5.0')).toEqual([
      'messages',
      'channels',
      'posts',
      'comments',
      'mentions',
      'reactions',
      'events',
      'forms',
    ]);
    expect(categoriesNameableBy('1.6.8')).not.toContain('birthdays');
    expect(categoriesNameableBy('1.6.9')).toContain('birthdays');
  });
});

/** "Nos principes" (owner, 2026-11-10): a suggestion is something the reader asks for. */
describe('effectiveDisabledCategories', () => {
  it('names suggestions and the managers booking switch as the opt-in categories', () => {
    expect(OPT_IN_CATEGORIES).toEqual(['suggestions', 'booking_managers', 'gallery']);
  });

  it('leaves the referents push ON for an account with no row, and off only once it says so (2026-12-23)', () => {
    expect(OPT_IN_CATEGORIES).not.toContain('referent_activity');
    expect(effectiveDisabledCategories(null)).not.toContain('referent_activity');
    expect(effectiveDisabledCategories({ disabledCategories: ['referent_activity'] })).toContain(
      'referent_activity'
    );
  });

  it('answers the opt-in categories off, and nothing else, for an account with no row', () => {
    expect(effectiveDisabledCategories(null)).toEqual([
      'suggestions',
      'booking_managers',
      'gallery',
    ]);
  });

  it('files the new-booking push under the managers switch, off by default (2026-12-13)', () => {
    expect(categoryOfDataPush({ contentKey: 'social_booking_new' })).toBe('booking_managers');
    expect(
      effectiveDisabledCategories({
        disabledCategories: [],
        enabledCategories: ['booking_managers'],
      })
    ).toEqual(['suggestions', 'gallery']);
  });

  it('files the neutral referent push under its own switch, ON by default (2026-12-23)', () => {
    expect(categoryOfDataPush({ contentKey: 'social_quiet_activity' })).toBe('referent_activity');
    expect(effectiveDisabledCategories(null)).not.toContain('referent_activity');
    expect(
      effectiveDisabledCategories({
        disabledCategories: ['referent_activity'],
        enabledCategories: [],
      })
    ).toContain('referent_activity');
  });

  it('turns an opt-in category on only from the enabled set, never from its absence', () => {
    expect(effectiveDisabledCategories({ disabledCategories: [] })).toEqual([
      'suggestions',
      'booking_managers',
      'gallery',
    ]);
    expect(
      effectiveDisabledCategories({
        disabledCategories: ['posts'],
        enabledCategories: ['suggestions'],
      })
    ).toEqual(['posts', 'booking_managers', 'gallery']);
  });

  it('pushes an opt-in category only when it is on in the app AND its push is on ("Deux niveaux")', () => {
    expect(
      effectiveDisabledCategories({
        disabledCategories: ['suggestions', 'retired'],
        enabledCategories: ['suggestions', 'retired'],
      })
    ).toEqual(['suggestions', 'booking_managers', 'gallery']);
  });
});

describe('storedSwitches', () => {
  it('answers the two sets as stored, unknown ids dropped and only opt-in ids enabled', () => {
    expect(storedSwitches(null)).toEqual({ disabled: [], enabled: [] });
    expect(
      storedSwitches({
        disabledCategories: ['posts', 'retired'],
        enabledCategories: ['suggestions', 'posts'],
      })
    ).toEqual({ disabled: ['posts'], enabled: ['suggestions'] });
  });
});

/**
 * The kind a `[SOCIAL_PUSH] sent` line names (2026-11-17): what makes the reactions SENT countable
 * against the reactions a device draws, which no line said before.
 */
describe('pushKindOf', () => {
  it('names a reaction to a MESSAGE apart from its `social` type and from a post reaction', () => {
    expect(
      pushKindOf({ type: 'social', reaction: 'true', groupId: 'g', emoji: 'x', senderId: 'u' })
    ).toBe('message_reaction');
    expect(pushKindOf({ type: 'social', contentKey: 'social_reaction' })).toBe('social_reaction');
  });

  it('falls back to the content key, then the type, then says none', () => {
    expect(pushKindOf({ type: 'social', contentKey: 'social_mention' })).toBe('social_mention');
    expect(pushKindOf({ type: 'channel' })).toBe('channel');
    expect(pushKindOf({})).toBe('none');
  });

  it('is what both sent lines print', () => {
    const service = readFileSync(resolve(__dirname, 'messaging.service.ts'), 'utf8');
    const sentLines = service.match(/\[SOCIAL_PUSH\]\[\$\{traceId\}\] sent [^;]*/g) ?? [];
    expect(sentLines.length).toBe(2);
    for (const line of sentLines) expect(line).toContain('kind=${pushKindOf(data)}');
  });
});
