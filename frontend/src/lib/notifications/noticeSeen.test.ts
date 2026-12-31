// @vitest-environment happy-dom
/**
 * EVERY NOTICE KIND IS SEEN, AND ITS BANNER GOES WITH IT (owner, 2026-11-30). A table over
 * `KNOWN_NOTIFICATION_TYPES`, so a NEW kind cannot ship without saying how it is seen: it fails
 * "covers exactly the kinds this build knows" until it is added to `SEEN_ON_PAGE` (it has a page)
 * or `SEEN_ON_THE_LIST` (it has none, so its row is its content).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostNotification } from '$lib/posts/api';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  markIds: vi.fn(),
}));
const shade = vi.hoisted(() => ({
  standing: [] as { deepLink: string; handle: { id: number; tag: string } | null }[],
  withdrawn: [] as string[],
}));

vi.mock('$lib/posts/api', () => ({
  getPostNotifications: api.get,
  markPostNotificationsReadByIds: api.markIds,
  markPostNotificationsReadForPost: vi.fn(),
}));
// The shade's native half is faked; the decision (`bannerRouteKey`, the predicate) stays the real one.
vi.mock('$lib/notifications/noticeShade', async (importActual) => {
  const actual = await importActual<typeof import('$lib/notifications/noticeShade')>();
  return {
    ...actual,
    withdrawSeenNoticeBanners: async (
      seen: (routeKey: string | null, deepLink: string) => boolean
    ) => {
      const gone = shade.standing.filter((b) =>
        seen(actual.bannerRouteKey(b.deepLink), b.deepLink)
      );
      for (const b of gone) shade.withdrawn.push(b.deepLink);
      shade.standing = shade.standing.filter((b) => !gone.includes(b));
      return gone.length;
    },
  };
});

import { KNOWN_NOTIFICATION_TYPES } from '$lib/posts/notificationTarget';
import { postNotifStore } from '$lib/stores/postNotifStore.svelte';
import { bannerRouteKey } from './noticeShade';
import { rowBannerKeys, rowRouteKey } from './noticeSeen';
import { deliverBellRead, OWED_BELL_READ } from './bellReadWritesOwed';
import { registerOwedHandler, resetOwedWritesForTest } from '$lib/utils/chat/owedWrites';

/** Kinds whose tap opens a PAGE: seen the moment that page is. */
const SEEN_ON_PAGE = [
  'comment',
  'reply',
  'reaction',
  'mention',
  'association_post',
  'followed_post',
  'association_repost',
  'member_repost',
  'friend_reaction',
  'friend_comment',
  'campus_trend',
  'repost_personal_accepted',
  'repost_personal_refused',
  'repost_personal_requested',
  'form_reminder',
  'form_cash_expiring',
  'form_balance_due',
  'form_waitlist_promoted',
  'form_waitlist_promoted_payment_due',
  'form_paid_over_capacity',
  'form_stale_open',
  'form_cash_pending',
  'event_proposed',
  'event_validated',
  'event_rejected',
  'event_updated',
  'event_deleted',
  'event_pending',
  'event_pending_coorganiser',
  'event_pending_spaces',
  'event_coorganiser_accepted',
  'event_open',
  'event_reminder',
  'profile_correction_applied',
  'profile_correction_refused',
  'alumni_merge_done',
  'association_request_pending',
  'association_request_decided',
  'follow_request',
  'follow_accepted',
  'birthday',
  'booking_cancelled',
  'booking_withdrawn',
  'booking_added',
  'booking_new',
  'booking_reminder',
  'booking_changed',
  'booking_removed',
  'booking_open',
  'lydia_refund_issued',
  'lydia_cashier_added',
  'lydia_responsable_handed_over',
  'admin_profile_correction',
  'admin_report',
  'admin_alumni_duplicate',
  'admin_lydia_credential_refused',
] as const;

/** Kinds with no page (their row is their content, or their page is reached by slug): seen when the list opens. */
const SEEN_ON_THE_LIST = [
  'repost_proposed',
  'coorganise_proposed',
  'lydia_payments_active',
  'lydia_payments_paused',
  'delegation_revoked',
  'delegation_receiver_not_ready',
  'delegation_resumed',
  'delegation_requested',
  'form_paid_over_capacity_refund',
  'live_cut',
  'live_suspended',
  'live_withdrawn',
  'live_reinstated',
  // A moderation notice's page exists only for a hidden post (`meta.openable`); the row is its content.
  'moderation_notice',
  'community_nickname_report',
] as const;

const ALL_KINDS: string[] = [...SEEN_ON_PAGE, ...SEEN_ON_THE_LIST];

const row = (type: string, i: number): PostNotification =>
  ({
    id: `n-${type}`,
    type,
    read: false,
    postId: `subject-${i}`,
    commentId: null,
    meta: null,
  }) as unknown as PostNotification;

describe('every notice kind has a declared way of being seen', () => {
  it('covers exactly the kinds this build knows, none twice', () => {
    expect(new Set(ALL_KINDS).size).toBe(ALL_KINDS.length);
    expect([...KNOWN_NOTIFICATION_TYPES].filter((t) => !ALL_KINDS.includes(t))).toEqual([]);
    expect(ALL_KINDS.filter((t) => !KNOWN_NOTIFICATION_TYPES.has(t))).toEqual([]);
  });

  it.each(SEEN_ON_PAGE)('%s has a page to be seen on', (type) => {
    expect(rowRouteKey(row(type, 1))).not.toBeNull();
  });

  it.each(SEEN_ON_THE_LIST)('%s has no page, so the list is where it is seen', (type) => {
    expect(rowRouteKey(row(type, 1))).toBeNull();
  });
});

describe('seeing a notice reads its row and takes its banner down - one mechanism for every kind', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    api.get.mockReset();
    localStorage.clear();
    localStorage.setItem('canari_saved_user', 'me');
    resetOwedWritesForTest({ handlers: true });
    registerOwedHandler(OWED_BELL_READ, (entry, userId) => deliverBellRead(entry, userId));
    api.markIds.mockReset().mockResolvedValue({ ok: true });
    shade.standing = [];
    shade.withdrawn = [];
  });

  /** A fresh answered list of one unread row per kind. */
  async function withEveryKindUnread() {
    api.get.mockResolvedValue(ALL_KINDS.map((t, i) => row(t, i)));
    await postNotifStore.load(50);
  }
  const unreadKinds = () => postNotifStore.notifications.filter((n) => !n.read).map((n) => n.type);

  it.each(SEEN_ON_PAGE)('%s: its page being seen reads its row', async (type) => {
    await withEveryKindUnread();
    const key = rowRouteKey(row(type, ALL_KINDS.indexOf(type)))!;
    await postNotifStore.seeRoute(key);
    expect(unreadKinds()).not.toContain(type);
    expect(api.markIds.mock.calls.flatMap((c) => c[0] as string[])).toContain(`n-${type}`);
    // Only the kinds that share this page went with it: a page never reads another's notice.
    for (const other of postNotifStore.notifications.filter((n) => !n.read)) {
      expect(rowRouteKey(other)).not.toBe(key);
    }
  });

  it.each(SEEN_ON_THE_LIST)('%s: no page reads it, the list does', async (type) => {
    await withEveryKindUnread();
    for (const t of SEEN_ON_PAGE) await postNotifStore.seeRoute(rowRouteKey(row(t, 0))!);
    expect(unreadKinds()).toContain(type);
    await postNotifStore.markAllRead();
    expect(unreadKinds()).toEqual([]);
    // One batch naming the rows seen, never a blanket "read all" that a later replay could widen.
    expect(api.markIds).toHaveBeenCalled();
    expect(api.markIds.mock.calls.flatMap((c) => c[0] as string[])).toContain(`n-${type}`);
  });

  it('a banner is taken down when ITS page is seen, and only that one', async () => {
    shade.standing = [
      { deepLink: 'fr.emse.canari://bookings', handle: { id: 1, tag: 'a' } },
      { deepLink: 'fr.emse.canari://follow-requests', handle: { id: 2, tag: 'b' } },
      { deepLink: 'fr.emse.canari://post/p1?comment=c1', handle: { id: 3, tag: 'c' } },
    ];
    await withEveryKindUnread();
    await postNotifStore.seeRoute('/bookings');
    expect(shade.withdrawn).toEqual(['fr.emse.canari://bookings']);
    await postNotifStore.seeRoute('/posts/p1');
    expect(shade.withdrawn).toContain('fr.emse.canari://post/p1?comment=c1');
    expect(shade.standing.map((b) => b.deepLink)).toEqual(['fr.emse.canari://follow-requests']);
  });

  it('opening the list takes down the banner of each notice it shows, and leaves a push with no row (live, join ask)', async () => {
    shade.standing = [
      { deepLink: 'fr.emse.canari://bookings', handle: null },
      { deepLink: 'fr.emse.canari://notifications', handle: null },
      {
        deepLink: 'fr.emse.canari://proposals/subject-' + ALL_KINDS.indexOf('repost_proposed'),
        handle: null,
      },
      { deepLink: 'fr.emse.canari://live/l1', handle: null },
      { deepLink: 'fr.emse.canari://chat/group-1', handle: null },
    ];
    await withEveryKindUnread();
    await postNotifStore.markAllRead();
    expect(shade.standing.map((b) => b.deepLink)).toEqual([
      'fr.emse.canari://live/l1',
      'fr.emse.canari://chat/group-1',
    ]);
  });

  it('opening the list takes the banner down even when every row was already read', async () => {
    shade.standing = [{ deepLink: 'fr.emse.canari://bookings', handle: null }];
    api.get.mockResolvedValue(ALL_KINDS.map((t, i) => ({ ...row(t, i), read: true })));
    await postNotifStore.load(50);
    await postNotifStore.markAllRead();
    expect(api.markIds).not.toHaveBeenCalled();
    expect(shade.standing).toEqual([]);
  });
});

describe('the push link of a kind and its row reach the same page', () => {
  // [kind, the deep link `socialDeepLink` writes for its push, whether a page-seen event matches the banner]
  const PUSHES: [string, string, boolean][] = [
    ['booking_cancelled', 'fr.emse.canari://bookings', true],
    ['booking_reminder', 'fr.emse.canari://bookings', true],
    ['booking_open', 'fr.emse.canari://bookings', true],
    ['follow_request', 'fr.emse.canari://follow-requests', true],
    ['repost_personal_requested', 'fr.emse.canari://republication-requests', true],
    ['form_reminder', 'fr.emse.canari://form/subject-0', true],
    ['form_paid_over_capacity', 'fr.emse.canari://form-responses/subject-0', true],
    ['comment', 'fr.emse.canari://post/subject-0?comment=c1', true],
    ['mention', 'fr.emse.canari://post/subject-0', true],
    ['event_validated', 'fr.emse.canari://calendar', true],
    ['event_proposed', 'fr.emse.canari://admin-agenda', true],
    ['admin_report', 'fr.emse.canari://admin-moderation', true],
    ['admin_profile_correction', 'fr.emse.canari://admin-profile-corrections', true],
    ['admin_alumni_duplicate', 'fr.emse.canari://admin-alumni-duplicates', true],
    // The push names the list, the row opens the person's profile: the banner goes with the LIST.
    ['follow_accepted', 'fr.emse.canari://notifications', false],
    ['birthday', 'fr.emse.canari://notifications', false],
  ];

  it.each(PUSHES)('%s: banner %s', (type, link, sameKey) => {
    const rowKey = rowRouteKey({
      ...row(type, 0),
      postId: 'subject-0',
      commentId: type === 'comment' ? 'c1' : null,
    } as PostNotification);
    expect(rowKey === bannerRouteKey(link)).toBe(sameKey);
  });

  it('a row names its page, its post and (by slug) its proposal queue', () => {
    expect(rowBannerKeys(row('booking_added', 1))).toEqual(['/bookings', '/posts/subject-1']);
    expect(rowBannerKeys(row('repost_proposed', 2))).toContain('proposals:subject-2');
  });
});
