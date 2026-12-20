import { ReviewCohortBoundaryException, sameSideOfReviewCohort } from '../review-cohort';
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { RedisService } from '../common/redis/redis.service';
import { invalidatePostListCache } from '../posts/post-list-cache';
import { PostNotificationsService } from '../posts/post-notifications.service';
import { FOLLOW_REQUESTS_TARGET, NOTIFICATIONS_TARGET } from '../push/push-target';
import { dropFeedPagesOfReader } from './follow-feed-cache';
import { FOLLOW_ACCEPTED, FOLLOW_PENDING, type FollowStatus } from './follow-status';
import type { FollowNoticeKind } from './entities/user-follow-notice.entity';
import { FOLLOW_CODES, FollowsService, short } from './follows.service';
import { refusalBody } from '../common/refusal-body';
import { LiveListSignal } from '../lives/live-list-signal';
import { resetBellOnNewFollowSql } from './account-bells.service';
import { decodeFollowCursor, encodeFollowCursor } from './follow-cursor';
import { sameSideOfReviewCohortSql } from '../spaces/reader-spaces';

/** The bell row a request writes for the person asked, and the one an acceptance writes back. */
export const FOLLOW_REQUEST_NOTIFICATION = 'follow_request';
export const FOLLOW_ACCEPTED_NOTIFICATION = 'follow_accepted';

/** The largest page any follow list answers, whatever the caller asks for. */
export const FOLLOW_PAGE_MAX = 100;

/** Which `user_follow_notices` kind records that each bell row type was already sent for a pair. */
const NOTICE_KIND: Record<string, FollowNoticeKind> = {
  [FOLLOW_REQUEST_NOTIFICATION]: 'request',
  [FOLLOW_ACCEPTED_NOTIFICATION]: 'accepted',
};

/**
 * One person in a follow list: who, and since when. `createdAt` is when the request was made in
 * the inbox and the sent list, and when it was ACCEPTED in the followers list - since when that
 * person follows. `cursor` names this row's place in its list: passed back as `after`, the next
 * page starts right after it (`follow-cursor.ts`).
 */
export interface FollowListEntry {
  userId: string;
  createdAt: Date;
  cursor: string;
}

/** One follow list, as `listPage` reads it: whose rows, of which status, sorted on which column. */
interface FollowListShape {
  /** The column naming the CALLER: whose list it is. */
  owner: '"followedUserId"' | '"followerUserId"';
  /** The column naming the person each row shows. */
  other: '"followedUserId"' | '"followerUserId"';
  status: FollowStatus;
  /** The instant the list is sorted on, and its SQL type, so the cursor casts back exactly. */
  sortColumn: '"createdAt"' | '"acceptedAt"';
  sortType: 'timestamp' | 'timestamptz';
  /** For the debug line. */
  label: string;
}

/**
 * The SQL condition: no block stands between `a` and `b`, whichever of them asked for it - the
 * symmetric rule of `isBlockedBetween`, as a fragment for a statement that must decide atomically.
 */
const NO_BLOCK_BETWEEN = (a: string, b: string) => `NOT EXISTS (SELECT 1 FROM user_blocks blk
  WHERE (blk."blockerId" = ${a} AND blk."blockedId" = ${b})
     OR (blk."blockerId" = ${b} AND blk."blockedId" = ${a}))`;

/**
 * TypeORM's Postgres driver answers an UPDATE or a DELETE with `[rows, rowCount]` and anything else
 * with the rows alone; this reads the rows out of either shape.
 */
function returnedRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && result.length === 2 && Array.isArray(result[0])) {
    return result[0] as T[];
  }
  return Array.isArray(result) ? (result as T[]) : [];
}

/**
 * FOLLOW REQUESTS (WP-F2): every personal account is private (user, 2026-10-25, Q1), so following a
 * person writes a `pending` row that the person accepts or refuses.
 *
 * - ASK: one idempotent `INSERT ... SELECT` (`FollowsService.recordFollowRequest`) that writes only
 *   for a PERSON with no block between the two (404 FOLLOW_TARGET_NOT_FOUND, 403 FOLLOW_BLOCKED).
 * - PUSH ONCE PER PAIR AND KIND, FROM DURABLE STATE: ask -> withdraw -> ask would otherwise send a
 *   push per loop. The first call that inserts the `user_follow_notices` row for (asker, person,
 *   kind) pushes; a later request only rewrites its bell row, without a push. Never a clock: the
 *   row is the "have I already told them". The ask route is throttled per user
 *   (FollowRequestsController), and the ask itself is capped per asker (`FollowsService`).
 * - ACCEPT: ONE conditional `UPDATE ... WHERE status = 'pending'` that also dates `acceptedAt`, and
 *   takes the row lock: a
 *   withdraw racing it either deletes the row first (the accept finds nothing, 404) or waits and
 *   deletes the follow after (the follower left, which they may). The asker is told
 *   (`follow_accepted`, decided 2026-10-27).
 * - REFUSE: the row is DELETED and nobody is told; the asker may ask again. The bell row of the
 *   request goes with it, as it does when the asker withdraws.
 */
@Injectable()
export class FollowRequestsService {
  private readonly logger = new Logger(FollowRequestsService.name);

  /**
   * The live card's signal, injected by PROPERTY so the specs that build this service by hand need no
   * new argument. NOT optional: Nest refuses to boot without it (a global module provides it;
   * `live-list-signal.wiring.spec` asserts it), so it is absent only in a hand-built spec.
   */
  @Inject(LiveListSignal) private readonly liveListSignal?: LiveListSignal;

  constructor(
    private readonly follows: FollowsService,
    private readonly notifications: PostNotificationsService,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly redis: RedisService
  ) {}

  /** Asks to follow `followedUserId`; see the class docblock for the refusals and the notice. */
  async ask(
    followerUserId: string,
    followedUserId: string
  ): Promise<{ ok: boolean; status: FollowStatus }> {
    const { status, created, noticeClaimed } = await this.follows.recordFollowRequest(
      followerUserId,
      followedUserId
    );
    if (created) {
      await this.notifyQuietly(
        followedUserId,
        followerUserId,
        FOLLOW_REQUEST_NOTIFICATION,
        noticeClaimed
      );
    }
    return { ok: true, status };
  }

  /**
   * Unfollows, or withdraws a request not answered yet - and a withdrawn request's bell row goes
   * with it, so the person asked is not left reading an ask that no longer exists.
   */
  async leave(followerUserId: string, followedUserId: string): Promise<{ ok: boolean }> {
    const { removed } = await this.follows.unfollowUser(followerUserId, followedUserId);
    if (removed === FOLLOW_PENDING) {
      await this.dropRequestNotification(followedUserId, followerUserId);
    } else {
      // An ACCEPTED follow opened the person's posts in the leaver's Suivis (WP-F5): drop the
      // cached pages, as a removal and a block do, or they keep serving them for the TTL.
      await this.dropFeedCache('an unfollow');
    }
    return { ok: true };
  }

  /**
   * Withdraws a request not answered yet and nothing else ({@link FollowsService.withdrawRequest}):
   * its bell row goes with it, as in {@link leave}. An accepted follow is a 409, never removed here.
   */
  async withdraw(followerUserId: string, followedUserId: string): Promise<{ ok: boolean }> {
    await this.follows.withdrawRequest(followerUserId, followedUserId);
    await this.dropRequestNotification(followedUserId, followerUserId);
    return { ok: true };
  }

  /** The requests waiting for `userId`'s answer, newest first - their own inbox and nobody else's. */
  async incoming(userId: string, limit: number, after?: string): Promise<FollowListEntry[]> {
    return this.listPage(
      {
        owner: '"followedUserId"',
        other: '"followerUserId"',
        status: FOLLOW_PENDING,
        sortColumn: '"createdAt"',
        sortType: 'timestamp',
        label: 'inbox',
      },
      userId,
      limit,
      after
    );
  }

  /** How many requests wait for `userId`'s answer - one count on the partial index of 114. */
  async incomingCount(userId: string): Promise<{ pending: number }> {
    const rows: { n: string }[] = await this.dataSource.query(
      `SELECT count(*) AS n FROM user_follows f
        WHERE f."followedUserId" = $1 AND f.status = $2
          AND ${NO_BLOCK_BETWEEN('f."followerUserId"', 'f."followedUserId"')}
          AND ${sameSideOfReviewCohortSql('f."followerUserId"', 'f."followedUserId"')}`,
      [userId, FOLLOW_PENDING]
    );
    return { pending: Number(rows[0]?.n ?? 0) };
  }

  /**
   * `userId` accepts `followerUserId`'s request. 404 when there is no pending request - never
   * asked, already answered, withdrawn, or a block standing between them (whose severing is a
   * best-effort cross-service call, so the statement does not trust it to have run).
   */
  async accept(userId: string, followerUserId: string): Promise<{ ok: boolean }> {
    // A request recorded across the review cohort's boundary before the rule existed is never
    // accepted (review-cohort.ts).
    if (!sameSideOfReviewCohort(userId, followerUserId)) {
      this.logger.log(
        `[FOLLOW-REQ] ${short(userId)} accept of ${short(followerUserId)}: refused, across the review cohort's boundary`
      );
      throw new ReviewCohortBoundaryException();
    }
    // THE BELL RIDES ON THE ACCEPTANCE (L3, engagement WP-3): this is the write that makes the
    // follow come into being, so the new follower's bell on this person is deleted from the row it
    // RETURNED - posts and lives again. A re-sent acceptance updates nothing and resets nothing.
    const updated = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `WITH accepted AS (
           UPDATE user_follows f SET status = $3, "acceptedAt" = now()
            WHERE f."followedUserId" = $1 AND f."followerUserId" = $2 AND f.status = $4
              AND ${NO_BLOCK_BETWEEN('$1', '$2')}
            RETURNING f.id, f."followerUserId" AS reader, f."followedUserId" AS target
         ), reset AS (${resetBellOnNewFollowSql('accepted', 'user')})
         SELECT id FROM accepted`,
        [userId, followerUserId, FOLLOW_ACCEPTED, FOLLOW_PENDING]
      )
    );
    if (updated.length === 0) {
      this.logger.debug(
        `[FOLLOW-REQ] ${short(userId)} accept of ${short(followerUserId)}: no pending request`
      );
      throw new NotFoundException(
        refusalBody(404, FOLLOW_CODES.requestNotFound, 'Follow request not found')
      );
    }
    this.logger.log(`[FOLLOW-REQ] ${short(userId)} accepted ${short(followerUserId)}`);
    // The follow exists from this write: the new follower's pages were computed without it.
    await dropFeedPagesOfReader(this.redis, this.logger, followerUserId, 'an acceptance');
    await this.notifyQuietly(followerUserId, userId, FOLLOW_ACCEPTED_NOTIFICATION);
    // The new follower may now watch a live this person has on air: its card is told, not left to
    // its next feed load.
    await this.liveListSignal?.toAccount(followerUserId, userId);
    return { ok: true };
  }

  /** `userId` refuses `followerUserId`'s request: the row is deleted and nobody is told. */
  async refuse(userId: string, followerUserId: string): Promise<{ ok: boolean }> {
    const deleted = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `DELETE FROM user_follows f
          WHERE f."followedUserId" = $1 AND f."followerUserId" = $2 AND f.status = $3
          RETURNING f.id`,
        [userId, followerUserId, FOLLOW_PENDING]
      )
    );
    if (deleted.length === 0) {
      this.logger.debug(
        `[FOLLOW-REQ] ${short(userId)} refusal of ${short(followerUserId)}: no pending request`
      );
      throw new NotFoundException(
        refusalBody(404, FOLLOW_CODES.requestNotFound, 'Follow request not found')
      );
    }
    this.logger.log(`[FOLLOW-REQ] ${short(userId)} refused ${short(followerUserId)}`);
    await this.dropRequestNotification(userId, followerUserId);
    return { ok: true };
  }

  // --- The caller's own lists (WP-F3) ---

  /**
   * `userId`'s ACCEPTED followers, the most recently accepted first, each dated by `acceptedAt`
   * (migration 114; a follow older than the requests is dated by its creation). Only the caller's
   * own list exists as a route: no one reads another person's followers (no list-visibility rule
   * has been decided, so none is open). A pair a block stands between is left out, as everywhere a
   * follow is read.
   */
  async followers(userId: string, limit: number, after?: string): Promise<FollowListEntry[]> {
    // `acceptedAt` is set on every accepted row (the CHECK of migration 114), so it is a total sort.
    return this.listPage(
      {
        owner: '"followedUserId"',
        other: '"followerUserId"',
        status: FOLLOW_ACCEPTED,
        sortColumn: '"acceptedAt"',
        sortType: 'timestamptz',
        label: 'followers',
      },
      userId,
      limit,
      after
    );
  }

  /**
   * `userId` removes `followerUserId` from their followers: the row is deleted and NOBODY is told
   * (decision 3); the removed person may ask again, which is a new request. 404 when that person
   * does not follow them - a pending request is refused, not removed.
   */
  async removeFollower(userId: string, followerUserId: string): Promise<{ ok: boolean }> {
    const deleted = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `DELETE FROM user_follows f
          WHERE f."followedUserId" = $1 AND f."followerUserId" = $2 AND f.status = $3
          RETURNING f.id`,
        [userId, followerUserId, FOLLOW_ACCEPTED]
      )
    );
    if (deleted.length === 0) {
      this.logger.debug(
        `[FOLLOW-REQ] ${short(userId)} removal of ${short(followerUserId)}: not a follower`
      );
      throw new NotFoundException(
        refusalBody(404, FOLLOW_CODES.followerNotFound, 'Follower not found')
      );
    }
    this.logger.log(`[FOLLOW-REQ] ${short(userId)} removed follower ${short(followerUserId)}`);
    // The removed follower's Suivis page is cached with their id in its key: drop the keyspace, as
    // the block path does, or it keeps showing this person's posts until the TTL runs out.
    await this.dropFeedCache('a removal');
    return { ok: true };
  }

  /**
   * Drops every cached feed page after a follow ENDED (`reason`, for the log line). Best-effort and
   * loud: the row is already gone and every by-id read already refuses; a cache that could not be
   * dropped serves a stale page for its 30 s TTL, which failing the write would not fix.
   */
  private async dropFeedCache(reason: string): Promise<void> {
    try {
      const dropped = await invalidatePostListCache(this.redis);
      this.logger.debug(`[FOLLOW-REQ] feed cache dropped after ${reason}: ${dropped} key(s)`);
    } catch (e) {
      this.logger.warn(
        `[FOLLOW-REQ] feed cache not dropped after ${reason}: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  /**
   * The requests `userId` SENT that nobody has answered yet, newest first - so each can be
   * withdrawn from a list (`DELETE users/:userId/follow`). An ask across a block is refused before
   * anything is written, but a request made BEFORE a block outlives it when the cross-service
   * severing did not run, so a pair a block stands between is left out here as in the inbox.
   */
  async outgoing(userId: string, limit: number, after?: string): Promise<FollowListEntry[]> {
    return this.listPage(
      {
        owner: '"followerUserId"',
        other: '"followedUserId"',
        status: FOLLOW_PENDING,
        sortColumn: '"createdAt"',
        sortType: 'timestamp',
        label: 'sent requests',
      },
      userId,
      limit,
      after
    );
  }

  /**
   * ONE PAGE OF ONE FOLLOW LIST, the newest first, starting right after the row `after` names
   * (`follow-cursor.ts`: keyset on `(instant, id)`, never an offset, so a list of any length is
   * reachable whole and a row added or removed while it is read shifts nothing). A pair a block
   * stands between, or one across the review cohort's boundary, is left out as everywhere a follow
   * is read. A malformed `after` is a 400, decided before any query.
   */
  private async listPage(
    shape: FollowListShape,
    userId: string,
    limit: number,
    after: string | undefined
  ): Promise<FollowListEntry[]> {
    const cursor = decodeFollowCursor(after);
    const params: unknown[] = [userId, shape.status, clampLimit(limit)];
    const sort = `f.${shape.sortColumn}`;
    const afterClause = cursor
      ? `AND (${sort}, f.id) < ($${params.push(cursor.at)}::${shape.sortType}, $${params.push(cursor.id)}::uuid)`
      : '';
    const rows: { userId: string; createdAt: Date; sortKey: string; rowId: string }[] =
      await this.dataSource.query(
        `SELECT f.${shape.other} AS "userId", ${sort} AS "createdAt",
                ${sort}::text AS "sortKey", f.id::text AS "rowId"
           FROM user_follows f
          WHERE f.${shape.owner} = $1 AND f.status = $2
            AND ${NO_BLOCK_BETWEEN('f."followerUserId"', 'f."followedUserId"')}
            AND ${sameSideOfReviewCohortSql('f."followerUserId"', 'f."followedUserId"')}
            ${afterClause}
          ORDER BY ${sort} DESC, f.id DESC
          LIMIT $3`,
        params
      );
    this.logger.debug(
      `[FOLLOW-REQ] ${shape.label} of ${short(userId)}: ${rows.length} row(s)${cursor ? ' after a cursor' : ''}`
    );
    return rows.map(({ userId: other, createdAt, sortKey, rowId }) => ({
      userId: other,
      createdAt,
      cursor: encodeFollowCursor(sortKey, rowId),
    }));
  }

  /**
   * Writes the bell row and its push - the PUSH ONCE per (asker, person, kind): the
   * `user_follow_notices` row is claimed first, and a call that finds it already there pushes
   * nothing. A REQUEST's notice is claimed by the ask itself, in the transaction that wrote the
   * request (`requestClaimed`), because the daily cap counts those rows and must count them
   * exactly; an acceptance's is claimed here. A re-asked request still gets its bell row back (no
   * push, one per pair), since the request is real again; an acceptance already told stays silent.
   * Nothing is sent across a block that committed since the row was written. BEST-EFFORT AND
   * LOUD: the row of `user_follows` is the durable fact and is already committed, so a
   * notification that fails is logged and the answer stands - failing the request would make the
   * asker try again for a request that exists.
   *
   * A CLAIM STANDS ONLY FOR A NOTICE SENT: when this call holds the claim and then sends nothing -
   * a block now stands, or writing the notification throws - the claim is released
   * ({@link releaseClaim}), as the retracted ask releases its own. Otherwise the pair would read as
   * told when nobody was: a slot of the daily cap spent, and a later legitimate ask silenced. A
   * release does not loop: the next push for the pair needs a NEW ask, which the per-minute
   * throttle and the two caps bound.
   */
  private async notifyQuietly(
    recipientId: string,
    actorId: string,
    type: typeof FOLLOW_REQUEST_NOTIFICATION | typeof FOLLOW_ACCEPTED_NOTIFICATION,
    requestClaimed?: boolean
  ): Promise<void> {
    // The notice is keyed by the FOLLOW pair, whichever side is told.
    const [follower, followed] =
      type === FOLLOW_REQUEST_NOTIFICATION ? [actorId, recipientId] : [recipientId, actorId];
    const notification = {
      recipientId,
      type,
      // A follow notice has no post: the ACTOR's id stands in the required column, and the push
      // carries a typed target so no `post/<id>` link is ever built from it - the request inbox for
      // a request (WP-F4), the notifications list for an acceptance (its row opens the profile).
      postId: actorId,
      actorId,
      text: '',
      pushData: {
        target:
          type === FOLLOW_REQUEST_NOTIFICATION ? FOLLOW_REQUESTS_TARGET : NOTIFICATIONS_TARGET,
      },
    };
    try {
      // Re-read just before telling anyone: a block that committed after the request or the
      // acceptance was written must not still deliver a push naming the person blocked.
      const [between]: { blocked: boolean }[] = await this.dataSource.query(
        `SELECT NOT ${NO_BLOCK_BETWEEN('$1', '$2')} AS blocked`,
        [recipientId, actorId]
      );
      if (between?.blocked) {
        this.logger.warn(
          `[FOLLOW-REQ] ${type} to ${short(recipientId)} not sent: a block now stands between them`
        );
        if (requestClaimed === true) await this.releaseClaim(follower, followed, 'request');
        return;
      }
      const claimed =
        type === FOLLOW_REQUEST_NOTIFICATION
          ? requestClaimed === true
          : (
              (await this.dataSource.query(
                `INSERT INTO user_follow_notices ("followerUserId", "followedUserId", kind)
                 VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING kind`,
                [follower, followed, NOTICE_KIND[type]]
              )) as unknown[]
            ).length > 0;
      if (claimed) {
        try {
          await this.notifications.createNotification(notification);
        } catch (e) {
          await this.releaseClaim(follower, followed, NOTICE_KIND[type]);
          throw e;
        }
        return;
      }
      if (type !== FOLLOW_REQUEST_NOTIFICATION) {
        this.logger.debug(
          `[FOLLOW-REQ] ${type} to ${short(recipientId)} already sent once for this pair: silent`
        );
        return;
      }
      // A RE-ASK: the push was sent once and is not sent again, but the request exists again, so
      // its bell row does - written without a push, and never twice for one pair.
      await this.dropRequestNotification(recipientId, actorId);
      await this.notifications.createNotification({ ...notification, skipPush: true });
      this.logger.debug(
        `[FOLLOW-REQ] re-ask of ${short(actorId)} to ${short(recipientId)}: bell row only, no push`
      );
    } catch (e) {
      this.logger.warn(
        `[FOLLOW-REQ] ${type} to ${short(recipientId)} not written: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  /**
   * Gives back a `user_follow_notices` claim whose notice was never sent, so the pair does not read
   * as told. Logged either way; a failed release leaves one claim with nobody told, said so here.
   */
  private async releaseClaim(
    followerUserId: string,
    followedUserId: string,
    kind: FollowNoticeKind
  ): Promise<void> {
    try {
      await this.dataSource.query(
        `DELETE FROM user_follow_notices
          WHERE "followerUserId" = $1 AND "followedUserId" = $2 AND kind = $3`,
        [followerUserId, followedUserId, kind]
      );
      this.logger.log(
        `[FOLLOW-REQ] ${kind} notice of ${short(followerUserId)} -> ${short(followedUserId)} released: nothing was sent`
      );
    } catch (e) {
      this.logger.warn(
        `[FOLLOW-REQ] ${kind} notice of ${short(followerUserId)} -> ${short(followedUserId)} NOT released, nobody was told: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  /** Deletes the bell row of a request that no longer exists (refused or withdrawn). */
  private async dropRequestNotification(recipientId: string, askerId: string): Promise<void> {
    try {
      await this.dataSource.query(
        `DELETE FROM post_notifications WHERE "recipientId" = $1 AND "actorId" = $2 AND type = $3`,
        [recipientId, askerId, FOLLOW_REQUEST_NOTIFICATION]
      );
    } catch (e) {
      this.logger.warn(
        `[FOLLOW-REQ] request bell row of ${short(askerId)} for ${short(recipientId)} not dropped: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }
}

/** A page size the caller asked for, held to 1..{@link FOLLOW_PAGE_MAX}. */
export function clampLimit(limit: number): number {
  if (!Number.isFinite(limit)) return FOLLOW_PAGE_MAX;
  return Math.min(FOLLOW_PAGE_MAX, Math.max(1, Math.trunc(limit)));
}
