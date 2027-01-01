/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { PostNotificationsService } from './post-notifications.service';
import type { PushContent } from '../push/push-content';
import {
  levelWithholds,
  type BellTarget,
  type StoredBellLevel,
} from '../follows/account-bells.service';
import type { NotificationType, PushOnlyNotificationType } from '../push/notification-client-floor';

/**
 * THE AGENDA'S NOTIFICATIONS ESCAPED THE ONE MAPPING THAT MAKES A PUSH TRANSLATABLE.
 *
 * `push-content.ts` exists because the services are the only layer that cannot know the recipient's
 * language: a push carries a KEY plus untranslatable data, and the device builds the sentence from
 * its own table. `PostNotificationsService.pushContent` is where a type is turned into that key.
 *
 * The association service wrote its event notifications straight to the repository and called
 * `push.notify` with a sentence it had composed itself - `Event "X" has been validated by the BDE.`
 * - so a French member got an English notification and no translation could reach it. It did that
 * to batch: the singular `createNotification` is one name lookup and one round trip per recipient,
 * and an association can have twenty proposers.
 *
 * So batching lives here now, and these pin that going around the mapping is no longer the fast
 * path. The five keys' native resources are pinned separately by
 * `frontend/src/lib/mobile/nativeStrings.test.ts`, which neither this file nor the service can see.
 */
describe('PostNotificationsService.createNotifications', () => {
  const saved: unknown[] = [];
  const updates: unknown[] = [];
  const pushes: { userId: string; content: PushContent; data?: Record<string, string> }[] = [];
  /** Each recipient's stored bell level for whichever account is asked about (none = no row). */
  const levels = new Map<string, StoredBellLevel>();
  /** Which accounts' bells were asked, as `kind:id`. */
  const bellAsks: string[] = [];
  let warn: jest.SpyInstance;

  function service(): PostNotificationsService {
    const notifRepo = {
      create: (row: unknown) => row,
      save: (rows: unknown) => {
        saved.push(...(Array.isArray(rows) ? rows : [rows]));
        return Promise.resolve(rows);
      },
      update: (criteria: unknown, values: unknown) => {
        updates.push({ criteria, values });
        return Promise.resolve();
      },
      // `resolveActorName` reaches the users table through the repository's query runner.
      // The daily cap's claim goes through it too: every reader still has a unit here (the cap
      // itself is proven on PostgreSQL, `engagement-push-cap.integration.spec.ts`).
      // The bell's category read too: every reader has every category on here (the switch itself
      // is proven on PostgreSQL, `notification-category.integration.spec.ts`).
      manager: {
        query: (sql: string, params?: unknown[]) =>
          Promise.resolve(
            sql.includes('engagement_push_days')
              ? (params![0] as string[]).map((userId) => ({
                  userId,
                  off: false,
                  noDevice: false,
                  claimed: true,
                  pushedToday: 1,
                }))
              : sql.includes('unnest($1::varchar[]) r')
                ? (params![0] as string[]).map((r) => ({ r }))
                : [{ displayName: 'Claire' }]
          ),
        // The read writes take the reader's lock in a transaction (`markReadUnderLock`).
        transaction: (work: (tx: { query: (sql: string, p?: unknown[]) => unknown }) => unknown) =>
          work({
            query: (sql: string, params?: unknown[]) => {
              updates.push({ sql, params });
              return Promise.resolve([]);
            },
          }),
      },
    };
    const push = {
      notifyContent: (userId: string, content: PushContent, data?: Record<string, string>) => {
        pushes.push({ userId, content, data });
        return Promise.resolve();
      },
    };
    const bells = {
      withheldAmong: (target: BellTarget, ids: string[]) => {
        bellAsks.push(`${target.kind}:${target.id}`);
        return Promise.resolve(
          new Set(
            ids.filter((id) => {
              const level = levels.get(id);
              return level !== undefined && levelWithholds(level, target.push);
            })
          )
        );
      },
    };
    return new PostNotificationsService(
      notifRepo as never,
      {} as never,
      push as never,
      bells as never
    );
  }

  beforeEach(() => {
    saved.length = 0;
    updates.length = 0;
    pushes.length = 0;
    levels.clear();
    bellAsks.length = 0;
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('writes one row per recipient in a single save', async () => {
    const written = await service().createNotifications({
      recipientIds: ['a', 'b', 'c'],
      type: 'event_proposed',
      postId: 'assoc-1',
      actorId: 'proposer',
      text: 'Soiree BDE',
      actorName: 'Claire',
    });

    expect(written).toBe(3);
    expect(saved).toHaveLength(3);
    expect(saved.map((r) => (r as { recipientId: string }).recipientId)).toEqual(['a', 'b', 'c']);
  });

  it('never notifies the actor about their own action', async () => {
    // The association's proposer list contains the proposer, and the BDE's validator list contains
    // whoever just validated. Filtering at the call sites is filtering in two places.
    const written = await service().createNotifications({
      recipientIds: ['a', 'proposer', 'b'],
      type: 'event_proposed',
      postId: 'assoc-1',
      actorId: 'proposer',
      text: 'Soiree BDE',
      actorName: 'Claire',
    });

    expect(written).toBe(2);
    expect(saved.map((r) => (r as { recipientId: string }).recipientId)).toEqual(['a', 'b']);
  });

  it('sends one notification to someone who is on the list twice', async () => {
    // A person can hold VALIDATE_EVENTS in more than one BDE association.
    await service().createNotifications({
      recipientIds: ['a', 'a', 'b'],
      type: 'event_proposed',
      postId: 'assoc-1',
      actorId: 'x',
      text: 'Soiree BDE',
      actorName: 'Claire',
    });

    expect(saved).toHaveLength(2);
    expect(pushes.map((p) => p.userId)).toEqual(['a', 'b']);
  });

  it('stamps the association identity on every row when given one, defaults to null otherwise', async () => {
    // The fix for a notification showing the PUBLISHING MEMBER's photo instead of the
    // association's logo: `actorId` stays the member (so the exclusion above still works), and
    // the association's own id/logo ride along as separate columns.
    await service().createNotifications({
      recipientIds: ['a', 'b'],
      type: 'association_post',
      postId: 'p1',
      actorId: 'member1',
      actorName: 'BDE',
      text: 'Soiree',
      associationId: 'asso1',
      associationLogoUrl: '/api/media/public/logo1',
    });

    expect(saved).toHaveLength(2);
    for (const row of saved as { associationId: string; associationLogoUrl: string }[]) {
      expect(row.associationId).toBe('asso1');
      expect(row.associationLogoUrl).toBe('/api/media/public/logo1');
    }

    saved.length = 0;
    await service().createNotifications({
      recipientIds: ['a'],
      type: 'event_proposed',
      postId: 'assoc-1',
      actorId: 'x',
      text: 'Soiree BDE',
      actorName: 'Claire',
    });
    expect((saved[0] as { associationId: string | null }).associationId).toBeNull();
    expect((saved[0] as { associationLogoUrl: string | null }).associationLogoUrl).toBeNull();
  });

  it('does nothing at all, and no lookup, when the list is empty after filtering', async () => {
    const written = await service().createNotifications({
      recipientIds: ['solo'],
      type: 'event_proposed',
      postId: 'assoc-1',
      actorId: 'solo',
      text: 'Soiree BDE',
    });

    expect(written).toBe(0);
    expect(saved).toHaveLength(0);
    expect(pushes).toHaveLength(0);
  });

  it.each([
    ['event_proposed', 'event_proposed'],
    ['event_validated', 'event_validated'],
    ['event_rejected', 'event_rejected'],
    ['event_updated', 'event_updated'],
    ['event_deleted', 'event_deleted'],
    ['event_pending', 'event_pending'],
    ['event_pending_coorganiser', 'event_pending_coorganiser'],
    ['event_pending_spaces', 'event_pending_spaces'],
    ['event_coorganiser_accepted', 'event_coorganiser_accepted'],
  ] as const)('%s pushes a CONTENT KEY, never a composed sentence', async (type, expectedKey) => {
    await service().createNotifications({
      recipientIds: ['a'],
      type,
      postId: 'assoc-1',
      actorId: 'x',
      text: 'Soiree BDE',
      actorName: 'Claire',
    });

    expect(pushes).toHaveLength(1);
    expect(pushes[0].content.key).toBe(expectedKey);
    // The event's title travels as data, because a title is not translatable and a verb is.
    expect(pushes[0].content.arg).toBe('Soiree BDE');
    expect(warn).not.toHaveBeenCalled();
  });

  it('writes the in-app row but ACCUSES when a type has no push content', async () => {
    const written = await service().createNotifications({
      recipientIds: ['a'],
      // A type the compiler refuses: only a caller that escapes the type system can reach the accusation.
      type: 'event_postponed_maybe' as NotificationType,
      postId: 'assoc-1',
      actorId: 'x',
      text: 'Soiree BDE',
      actorName: 'Claire',
    });

    // The row is still written - losing the notification would be worse than losing the push.
    expect(written).toBe(1);
    expect(pushes).toHaveLength(0);
    // And the log names the type, because a silent gap here is a notification class nobody misses.
    expect(String(warn.mock.calls[0][0])).toContain('event_postponed_maybe');
  });

  /**
   * AN ASSOCIATION'S POST CARRIES THE ASSOCIATION'S LOGO, AND CARRIED A MEMBER'S FACE.
   *
   * `actorId` on an `association_post` is the member who pressed publish, so the icon has to be
   * told separately - and it was told by parsing `logoUrl`, against a pattern anchored right after
   * the id. Every re-uploaded logo carries the `?v=<updatedAt>` the upload path appends, so the
   * parse produced nothing and the push fell back to the actor: 40 of the 91 associations on
   * production, measured 2026-09-21, and a reader on 0.18.17 is who noticed.
   *
   * What is pinned is that the id is HANDED OVER rather than derived, and that the remaining
   * fallback says so out loud - an association pushing a face is either a broken column or a logo
   * nobody uploaded, and one line has to separate them or it takes a reader again.
   */
  const assoPost = (extra: Record<string, unknown>) => ({
    recipientIds: ['a'],
    type: 'association_post' as const,
    postId: 'p1',
    actorId: 'the-officer',
    associationId: 'asso1',
    text: 'Soiree',
    actorName: 'BDE',
    ...extra,
  });

  it("uses the association's logo, whatever cache-buster its URL happens to carry", async () => {
    await service().createNotifications(
      assoPost({
        associationLogoUrl: '/api/media/public/logo1?v=1781257363644',
        associationLogoMediaId: 'logo1',
      })
    );

    expect(pushes[0].content.icon).toEqual({ kind: 'publicMedia', mediaId: 'logo1' });
    expect(warn).not.toHaveBeenCalled();
  });

  it("shows NO face for an association with no logo - never its writer's - and says nothing", async () => {
    await service().createNotifications(
      assoPost({ associationLogoUrl: null, associationLogoMediaId: null })
    );

    expect(pushes[0].content.icon).toBeUndefined();
    // A logo nobody uploaded is an ordinary state, not a defect: only `present but refused` (a
    // broken column, next test) accuses, so the line does not repeat on every push of such an
    // association.
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses an id that is not one, rather than concatenating it into the route', async () => {
    // The security floor: whatever reaches the device is appended to `/api/media/public/`.
    await service().createNotifications(assoPost({ associationLogoMediaId: '../../etc/passwd' }));

    expect(pushes[0].content.icon).toBeUndefined();
    expect(String(warn.mock.calls[0][0])).toContain('asso1');
    expect(String(warn.mock.calls[0][0])).toContain('present but refused');
  });

  it.each([
    ['its logo', 'logo1', { kind: 'publicMedia', mediaId: 'logo1' }],
    ['no face at all', null, undefined],
  ])(
    "a mention in an association's post pushes %s, never its writer's face",
    async (_case, mediaId, icon) => {
      await service().createNotification({
        recipientId: 'a',
        type: 'mention',
        postId: 'p1',
        actorId: '',
        actorName: 'BDE',
        associationId: 'asso1',
        associationLogoUrl: mediaId ? '/api/media/public/logo1' : null,
        associationLogoMediaId: mediaId,
        text: 'salut',
        meta: { mentionIn: 'post' },
      });
      expect(pushes[0].content.icon).toEqual(icon);
      expect(saved[0]).toMatchObject({
        associationId: 'asso1',
        actorId: '',
        meta: { mentionIn: 'post' },
      });
      expect(saved[0]).not.toHaveProperty('associationLogoMediaId');
    }
  );

  // The opening told to an association's followers (reading of 2026-11-23): the same facts as the
  // form reminder - the association as the actor, its logo as the picture, the title as the text.
  it.each([
    ['booking_open', 'social_booking_open', 'Salle B'],
    ['event_open', 'social_event_open', 'Gala'],
  ] as const)(
    'a %s push carries the association, its logo and the title',
    async (type, key, text) => {
      await service().createNotification({
        recipientId: 'a',
        type,
        postId: 't1',
        actorId: 'system',
        actorName: 'Club photo',
        associationId: 'asso1',
        associationLogoUrl: '/api/media/public/logo1?v=1',
        associationLogoMediaId: 'logo1',
        text,
      });
      expect(pushes[0].content).toMatchObject({
        key,
        actorName: 'Club photo',
        arg: text,
        icon: { kind: 'publicMedia', mediaId: 'logo1' },
      });
    }
  );

  it("never serves the member who published an association's post or republication on a bell row - stored rows included", async () => {
    const svc = service();
    const rows = [
      { id: 'n1', type: 'association_post', actorId: 'the-officer', associationId: 'asso1' },
      { id: 'n2', type: 'association_repost', actorId: 'the-officer', associationId: 'asso2' },
      { id: 'n3', type: 'comment', actorId: 'claire', associationId: null },
    ];
    jest
      .spyOn(svc, 'bellPageQuery')
      .mockReturnValue({ getMany: () => Promise.resolve(rows.map((r) => ({ ...r }))) } as never);
    const served = await svc.getNotifications('reader');
    expect(served.map((r) => r.actorId)).toEqual(['', '', 'claire']);
  });

  it("serves a mention stored BEFORE the fix, on an association's post, as the association - never its writer", async () => {
    const svc = service();
    const P_ASSO = '00000000-0000-4000-8000-0000000000a1';
    const P_PERSONAL = '00000000-0000-4000-8000-0000000000a2';
    const rows = [
      // The old shape: the officer as actor, their name, no association, no comment, no marker.
      {
        id: 'n1',
        type: 'mention',
        postId: P_ASSO,
        actorId: 'the-officer',
        actorName: 'Officer',
        associationId: null,
        associationLogoUrl: null,
        commentId: null,
        meta: null,
      },
      // A comment's mention by the same officer: a person speaking, kept.
      {
        id: 'n2',
        type: 'mention',
        postId: P_ASSO,
        actorId: 'the-officer',
        actorName: 'Officer',
        associationId: null,
        associationLogoUrl: null,
        commentId: 'c1',
        meta: null,
      },
      // A personal post's own mention: its author, kept.
      {
        id: 'n3',
        type: 'mention',
        postId: P_PERSONAL,
        actorId: 'claire',
        actorName: 'Claire',
        associationId: null,
        associationLogoUrl: null,
        commentId: null,
        meta: null,
      },
    ];
    jest
      .spyOn(svc, 'bellPageQuery')
      .mockReturnValue({ getMany: () => Promise.resolve(rows.map((r) => ({ ...r }))) } as never);
    const asked: unknown[][] = [];
    (svc as unknown as { notifRepo: { manager: { query: unknown } } }).notifRepo.manager.query = (
      sql: string,
      params: unknown[] = []
    ) => {
      if (!sql.includes('FROM posts')) return Promise.resolve([]);
      asked.push(params);
      return Promise.resolve([
        {
          postId: P_ASSO,
          authorId: 'the-officer',
          associationId: 'asso1',
          name: 'BDE',
          logoUrl: '/api/media/public/logo1',
        },
      ]);
    };
    const served = await svc.getNotifications('reader');
    expect(served[0]).toMatchObject({
      actorId: '',
      actorName: 'BDE',
      associationId: 'asso1',
      associationLogoUrl: '/api/media/public/logo1',
    });
    expect(served[1]).toMatchObject({ actorId: 'the-officer', associationId: null });
    expect(served[2]).toMatchObject({ actorId: 'claire', associationId: null });
    // One read for the page, asked only of the old-shaped post mentions.
    expect(asked).toEqual([[[P_ASSO, P_PERSONAL]]]);
  });

  it('says nothing for a post no association published - a face is correct there', async () => {
    await service().createNotifications({
      recipientIds: ['a'],
      type: 'followed_post',
      postId: 'p1',
      actorId: 'someone',
      text: 'Coucou',
      actorName: 'Claire',
    });

    expect(pushes[0].content.icon).toEqual({ kind: 'user', userId: 'someone' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('marks only the current user notifications for the opened post as read', async () => {
    await service().markPostRead('reader', 'post-1');

    // Under the reader's lock (the per-post claim reads this state), then ONE update of that post.
    expect(updates).toEqual([
      { sql: expect.stringContaining('pg_advisory_xact_lock'), params: ['reader'] },
      {
        sql: expect.stringMatching(
          /UPDATE post_notifications SET read = true[\s\S]*"postId" = \$2/
        ),
        params: ['reader', 'post-1'],
      },
    ]);
  });

  describe('the bell (engagement WP-3, which replaced the per-association mute)', () => {
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    const base = {
      postId: 'p1',
      actorId: 'member1',
      actorName: 'BDE',
      text: 'Soiree',
      associationId: 'asso1',
    };

    it('writes the in-app row for a reader whose bell is at none and withholds only the push', async () => {
      levels.set('b', 'none');
      const written = await service().createNotifications({
        ...base,
        recipientIds: ['a', 'b', 'c'],
        type: 'association_post',
      });
      await flush();

      expect(written).toBe(3);
      expect(saved.map((r) => (r as { recipientId: string }).recipientId)).toEqual(['a', 'b', 'c']);
      expect(pushes.map((p) => p.userId)).toEqual(['a', 'c']);
      expect(bellAsks).toEqual(['association:asso1']);
    });

    it('applies to a republication as well, at lives too (a post, not a live)', async () => {
      levels.set('a', 'lives');
      await service().createNotifications({
        ...base,
        recipientIds: ['a', 'b'],
        type: 'association_repost',
      });
      await flush();
      expect(pushes.map((p) => p.userId)).toEqual(['b']);
    });

    it('never reaches a manager-side type, whatever the bell', async () => {
      levels.set('a', 'none');
      await service().createNotifications({
        ...base,
        recipientIds: ['a', 'b'],
        type: 'repost_proposed',
      });
      await flush();
      expect(pushes.map((p) => p.userId)).toEqual(['a', 'b']);
      expect(bellAsks).toEqual([]);
    });

    it("asks a PERSON's bell for their post, and lives withholds it", async () => {
      levels.set('a', 'lives');
      await service().createNotifications({
        postId: 'p1',
        actorId: 'author',
        actorName: 'Claire',
        text: 'Hello',
        recipientIds: ['a', 'b'],
        type: 'followed_post',
      });
      await flush();
      expect(bellAsks).toEqual(['user:author']);
      expect(pushes.map((p) => p.userId)).toEqual(['b']);
    });

    it('asks the reposter for a member repost', async () => {
      levels.set('b', 'none');
      await service().createNotifications({
        postId: 'p1',
        actorId: 'reposter',
        actorName: 'Claire',
        text: 'Hello',
        recipientIds: ['a', 'b'],
        type: 'member_repost',
      });
      await flush();
      expect(bellAsks).toEqual(['user:reposter']);
      expect(pushes.map((p) => p.userId)).toEqual(['a']);
    });

    it('never asks a bell about a mention or a reply', async () => {
      levels.set('a', 'none');
      for (const type of ['mention', 'reply'] as const) {
        await service().createNotifications({
          postId: 'p1',
          actorId: 'author',
          actorName: 'Claire',
          text: 'Hello',
          recipientIds: ['a'],
          type,
        });
      }
      await flush();
      expect(bellAsks).toEqual([]);
      expect(pushes.map((p) => p.userId)).toEqual(['a', 'a']);
    });
  });
  /**
   * A LIVE IS ANNOUNCED BY PUSH ONLY (WP-L7): it is deleted when it ends (L3), so a bell row would
   * name a 404 for ever after. Same mapping, same icon rule, same bell as a post - one helper.
   */
  describe('pushNotice', () => {
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    const live = {
      type: 'live_started' as PushOnlyNotificationType,
      actorId: 'broadcaster',
      actorName: 'Claire',
      text: '',
      pushData: { liveId: 'live-1' },
    };

    it('pushes the live key to each recipient but the broadcaster, and writes no row', async () => {
      const addressed = await service().pushNotice({
        ...live,
        recipientIds: ['a', 'broadcaster', 'b', 'a'],
      });
      await flush();
      expect(addressed).toBe(2);
      expect(saved).toEqual([]);
      expect(pushes.map((p) => p.userId)).toEqual(['a', 'b']);
      expect(pushes[0].content).toMatchObject({
        key: 'social_live_started',
        actorName: 'Claire',
        arg: '',
        icon: { kind: 'user', userId: 'broadcaster' },
      });
      expect(pushes[0].data).toEqual({ type: 'social', liveId: 'live-1' });
      expect(bellAsks).toEqual(['user:broadcaster']);
    });

    it("pushes a person's live to a bell at lives, and withholds it at none", async () => {
      levels.set('a', 'lives');
      levels.set('b', 'none');
      await service().pushNotice({ ...live, recipientIds: ['a', 'b'] });
      await flush();
      expect(pushes.map((p) => p.userId)).toEqual(['a']);
    });

    it("withholds an association's live at none, not at lives, with its logo", async () => {
      levels.set('a', 'none');
      levels.set('c', 'lives');
      await service().pushNotice({
        ...live,
        actorName: 'BDE',
        associationId: 'asso1',
        associationLogoMediaId: 'logo1',
        recipientIds: ['a', 'b', 'c'],
      });
      await flush();
      expect(bellAsks).toEqual(['association:asso1']);
      expect(pushes.map((p) => p.userId)).toEqual(['b', 'c']);
      expect(pushes[0].content.icon).toEqual({ kind: 'publicMedia', mediaId: 'logo1' });
    });

    it('addresses nobody when the broadcaster is the only candidate', async () => {
      expect(await service().pushNotice({ ...live, recipientIds: ['broadcaster'] })).toBe(0);
      await flush();
      expect(pushes).toEqual([]);
    });
  });

  /**
   * THE STRIKE LADDER'S THREE NOTICES ARE PUSHED (WP-L8b): the row AND a push the device words, with
   * no actor, no icon and no reason - and a tap that opens the notifications list, never the
   * `post/<id>` link their `postId` (a live, an account) would otherwise build.
   */
  describe('the live moderation notices', () => {
    it.each([
      ['live_cut', 'social_live_cut', 'live-1'],
      ['live_suspended', 'social_live_suspended', 'live-1'],
      ['live_withdrawn', 'social_live_withdrawn', 'broadcaster'],
      ['live_reinstated', 'social_live_reinstated', 'broadcaster'],
    ] as const)('%s writes its row and pushes %s', async (type, key, postId) => {
      await service().createNotification({
        recipientId: 'broadcaster',
        type,
        postId,
        actorId: '',
        actorName: '',
        text: 'harassment',
        pushData: { target: 'notifications' },
      });
      expect(saved).toEqual([
        {
          recipientId: 'broadcaster',
          type,
          postId,
          actorId: '',
          actorName: '',
          text: 'harassment',
        },
      ]);
      expect(pushes).toHaveLength(1);
      expect(pushes[0].userId).toBe('broadcaster');
      expect(pushes[0].content).toMatchObject({ key, actorName: '', arg: '' });
      expect(pushes[0].content.icon).toBeUndefined();
      expect(pushes[0].data).toEqual({ type: 'social', postId, target: 'notifications' });
      expect(warn).not.toHaveBeenCalled();
    });
  });
});

/**
 * A NAME, OR NOTHING: `resolveDisplayName` answers `null` where `resolveActorName` falls back to the
 * id - a live's announcement refuses to title a push with a 64-hex user id (WP-L7). A failed lookup
 * is NOT "no name": it throws, and `resolveActorName` alone turns it into the id, with a warn.
 */
describe('PostNotificationsService.resolveDisplayName', () => {
  const withQuery = (query: () => Promise<unknown>) =>
    new PostNotificationsService(
      {} as never,
      // The users table is read through the POST repository's manager.
      { manager: { query } } as never,
      {} as never,
      {} as never
    );
  const id = 'f'.repeat(64);

  afterEach(() => jest.restoreAllMocks());

  it('names a user with a name, and answers null for a missing row or an empty name', async () => {
    expect(await withQuery(async () => [{ displayName: 'Claire' }]).resolveDisplayName(id)).toBe(
      'Claire'
    );
    expect(await withQuery(async () => []).resolveDisplayName(id)).toBeNull();
    expect(await withQuery(async () => [{}]).resolveDisplayName(id)).toBeNull();
  });

  it('THROWS on a failed lookup; resolveActorName logs it at warn and still falls back to the id', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const broken = withQuery(async () => {
      throw new Error('users down');
    });
    await expect(broken.resolveDisplayName(id)).rejects.toThrow('users down');
    expect(warn).not.toHaveBeenCalled();
    expect(await broken.resolveActorName(id)).toBe(id);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('users down'));
    expect(await withQuery(async () => []).resolveActorName(id)).toBe(id);
  });
});
