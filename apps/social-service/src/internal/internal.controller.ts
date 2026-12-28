import { severMemberRepostsBetween } from '../posts/member-reposts.service';
import { LydiaCashiersService } from '../associations/lydia-cashiers.service';
import { ProductsService } from '../associations/products.service';
import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Headers,
  Logger,
  Post as HttpPost,
  Query,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FOLLOW_REQUEST_NOTIFICATION } from '../follows/follow-requests.service';
import { In, Repository } from 'typeorm';
import { assertInternalSecret } from './internal-secret.util';
import { sanitizeLog } from '../common/log.utils';
import { Post as PostEntity } from '../posts/entities/post.entity';
import { Association } from '../associations/entities/association.entity';
import { AssociationMember } from '../associations/entities/association-member.entity';
import { AssociationRoleHistory } from '../associations/entities/association-role-history.entity';
import { UserFollow } from '../follows/entities/user-follow.entity';
import { short } from '../follows/follows.service';
import { ChannelService } from '../channels/channel.service';
import { RedisService } from '../common/redis/redis.service';
import { invalidatePostListCache, invalidatePostListCacheFor } from '../posts/post-list-cache';
import { PostMediaRetentionService } from '../posts/post-media-retention.service';
import {
  type ErasureDb,
  ERASURE_SUCCESSOR_ERASED_PARAM,
  ERASURE_SUCCESSOR_PARAM,
  eraseSocialRows,
  erasureSuccessor,
  erasureSuccessorErased,
  unknownErasureParams,
  keptPostMediaIds,
} from './account-erasure';
import type { EntityManager } from 'typeorm';
import { RouteParams } from '../common/route-params';
import { internalAreaRefusal } from '../common/internal-refusal-codes';
import { associationNotFoundBody } from '../common/refusal-codes';

/** A membership row of the external profile projection (`GET users/:userId/associations`). */
export interface ProfileAssociationRow {
  type: Association['type'];
  /** Campaign year of a list, null for the other kinds. */
  promo: number | null;
  name: string;
  slug: string;
  role: string;
  logoUrl: string | null;
}

/** A former row: an archived membership (no years) or a role-history entry (years; no slug when the association is gone). */
export interface ProfileFormerAssociationRow extends Omit<ProfileAssociationRow, 'slug'> {
  slug: string | null;
  startYear: number | null;
  endYear: number | null;
}

/**
 * Internal-only user data deletion endpoint - called by core-service during account deletion.
 * NOT exposed through Nginx: only reachable via Docker-internal networking.
 * Auth: X-Internal-Secret header matched against INTERNAL_SECRET env var.
 */
@RouteParams({ associationId: 'uuid', userId: 'opaque', userA: 'opaque', userB: 'opaque' })
@Controller('internal')
export class InternalController {
  private readonly logger = new Logger(InternalController.name);

  constructor(
    @InjectRepository(PostEntity)
    private readonly postRepo: Repository<PostEntity>,
    @InjectRepository(Association)
    private readonly assocRepo: Repository<Association>,
    @InjectRepository(AssociationMember)
    private readonly assocMemberRepo: Repository<AssociationMember>,
    @InjectRepository(AssociationRoleHistory)
    private readonly roleHistoryRepo: Repository<AssociationRoleHistory>,
    @InjectRepository(UserFollow)
    private readonly userFollowRepo: Repository<UserFollow>,
    private readonly channelService: ChannelService,
    private readonly redis: RedisService,
    private readonly postMediaRetention: PostMediaRetentionService,
    private readonly lydiaCashiers: LydiaCashiersService,
    private readonly products: ProductsService
  ) {}

  /**
   * Throws the cached feed pages away, for every reader.
   *
   * Called by core-service when a block is placed OR LIFTED, and the second half is why this is a
   * route of its own rather than a line inside `severFollowsBetween`: lifting a block restores no
   * follow, so the only other internal call a block makes does not fire then. Without it the feed
   * a reader sees for up to the 30-second TTL is the one computed before their own decision - they
   * block somebody, open the feed, and the posts are still there. A control that appears not to
   * have worked is one people press again.
   *
   * It drops the WHOLE keyspace rather than the two readers' own pages, because a key carries the
   * viewer AND the promo filter AND the formation filter AND the page size AND the offset: the
   * pages belonging to one reader cannot be named without enumerating that product, which is the
   * mistake `post-list-cache`'s own docblock records. Blocks are rare and the keyspace is a few
   * hundred entries.
   */
  @HttpPost('posts/list-cache/invalidate')
  async invalidateFeedCache(@Headers('x-internal-secret') headerSecret: string) {
    assertInternalSecret(headerSecret);
    const dropped = await invalidatePostListCache(this.redis);
    this.logger.log(`[INTERNAL_FEED_CACHE_DROP] keys=${dropped}`);
    return { ok: true, dropped };
  }

  /**
   * Throws away the cached feed pages of ONE reader, nobody else's.
   *
   * Called by core-service when an administrator corrects that person's profile
   * (`ProfileEditService`): the campus and the cursus decide which spaces the person reads
   * (`reader-spaces.ts`), so a feed cached under the previous profile answers a question that has
   * changed - the audit of 2026-11-14 left it served for up to the 30 s TTL. What a profile says
   * decides its own reader's pages only, so the per-reader generation moves
   * (`invalidatePostListCacheFor`, as a follow's does) and every other reader keeps their cache.
   * Idempotent; the count is logged either way, because a drop that reports nothing is one nobody
   * can tell ran.
   */
  @HttpPost('users/:userId/feed-pages/invalidate')
  async invalidateReaderFeedPages(
    @Param('userId') userId: string,
    @Headers('x-internal-secret') headerSecret: string
  ) {
    assertInternalSecret(headerSecret);
    const dropped = await invalidatePostListCacheFor(this.redis, [userId]);
    this.logger.log(
      `[INTERNAL_FEED_PAGES_DROP] reader=${sanitizeLog(userId.slice(0, 8))} keys=${dropped}`
    );
    return { ok: true, dropped };
  }

  /**
   * Drops every follow relationship between two accounts, in BOTH directions.
   *
   * Called by core-service when one of them blocks the other: staying subscribed to somebody you
   * have just blocked is a state nobody asked for, and follows live here while blocks live there.
   *
   * A follow REQUEST is a row here too (WP-F2), so it goes the same way, and so does its
   * `follow_request` bell row in either direction: a request that no longer exists is not left
   * in the other person's notifications. An acceptance's bell row is history and stays.
   *
   * Idempotent - two people who never followed each other are a valid, silent zero. The count is
   * logged either way, because a sweep that reports nothing is a sweep nobody can tell ran.
   */
  @Delete('follows/between/:userA/:userB')
  async severFollowsBetween(
    @Param('userA') userA: string,
    @Param('userB') userB: string,
    @Headers('x-internal-secret') headerSecret: string
  ) {
    assertInternalSecret(headerSecret);
    const [forward, backward] = await Promise.all([
      this.userFollowRepo.delete({ followerUserId: userA, followedUserId: userB }),
      this.userFollowRepo.delete({ followerUserId: userB, followedUserId: userA }),
    ]);
    const removed = (forward.affected ?? 0) + (backward.affected ?? 0);
    const bell: unknown = await this.userFollowRepo.query(
      `DELETE FROM post_notifications
        WHERE type = $3
          AND (("recipientId" = $1 AND "actorId" = $2) OR ("recipientId" = $2 AND "actorId" = $1))`,
      [userA, userB, FOLLOW_REQUEST_NOTIFICATION]
    );
    // TypeORM's Postgres driver answers a DELETE with `[rows, rowCount]`.
    const bellRows = Array.isArray(bell) && typeof bell[1] === 'number' ? bell[1] : 0;
    // WP-F6: a block removes the reposts either person made of the other's personal posts (owner,
    // 2026-11-01). The reader predicate checks the same blocks, so a severing that fails opens
    // nothing; the unblock severs again before it lifts the block.
    const reposts = await severMemberRepostsBetween(this.userFollowRepo.manager, userA, userB);
    this.logger.log(
      `[INTERNAL_SEVER_FOLLOWS] a=${short(userA)} b=${short(userB)} removed=${removed} requestNotices=${bellRows} memberReposts=${reposts}`
    );
    return { ok: true, removed };
  }

  /**
   * The payment-account state of an association, for core-service.
   *
   * `GET /api/associations/:id` answers 401 to a caller with no `X-User-Id` since 2026-08-05 (it
   * became "logged-in callers only"), and core-service's connect-status, dashboard-link and Lydia
   * validation all read it server to server - so all three said "Association not found" for ever.
   * Internal secret, never nginx identity, and ONLY the two payment fields: no other column of the
   * association leaves through here.
   */
  @Get('associations/:associationId/payment-account')
  async getPaymentAccount(
    @Param('associationId') associationId: string,
    @Headers('x-internal-secret') headerSecret: string
  ) {
    assertInternalSecret(headerSecret);
    const asso = await this.assocRepo.findOne({
      where: { id: associationId },
      select: {
        id: true,
        lydiaAccountId: true,
        lydiaOnboardingComplete: true,
      },
    });
    if (!asso) {
      this.logger.warn(`[INTERNAL_PAYMENT_ACCOUNT] unknown association ${associationId}`);
      throw new NotFoundException(associationNotFoundBody());
    }
    return {
      lydiaAccountId: asso.lydiaAccountId,
      lydiaOnboardingComplete: asso.lydiaOnboardingComplete,
    };
  }

  /** Returns member user IDs for an association (core-service directory filter). */
  @Get('associations/:associationId/member-user-ids')
  async listMemberUserIds(
    @Param('associationId') associationId: string,
    @Headers('x-internal-secret') headerSecret: string
  ) {
    assertInternalSecret(headerSecret);
    const rows = await this.assocMemberRepo.find({
      where: { associationId },
      select: { userId: true },
    });
    return { userIds: rows.map((r) => r.userId) };
  }

  /**
   * Associations of a user for external profile display (e.g. Sky parrainage app):
   * `current` = memberships in active associations, `former` = memberships in
   * archived associations plus past role-history entries (CV). Read-only projection.
   */
  @Get('users/:userId/associations')
  async listUserAssociations(
    @Param('userId') userId: string,
    @Headers('x-internal-secret') headerSecret: string
  ) {
    assertInternalSecret(headerSecret);

    const members = await this.assocMemberRepo.find({ where: { userId } });
    const history = await this.roleHistoryRepo.find({
      where: { userId },
      order: { sortOrder: 'ASC' },
    });

    // Resolve association names/logos for both memberships and history in one query.
    const ids = Array.from(
      new Set([...members.map((m) => m.associationId), ...history.map((h) => h.associationId)])
    );
    const assocs = ids.length ? await this.assocRepo.find({ where: { id: In(ids) } }) : [];
    const byId = new Map(assocs.map((a) => [a.id, a]));

    const current: ProfileAssociationRow[] = [];
    const former: ProfileFormerAssociationRow[] = [];

    for (const m of members) {
      const a = byId.get(m.associationId);
      if (!a) continue;
      if (a.archived) {
        former.push({
          ...kindOf(a),
          name: a.name,
          slug: a.slug,
          role: m.role,
          logoUrl: a.logoUrl,
          startYear: null,
          endYear: null,
        });
      } else {
        current.push({
          ...kindOf(a),
          name: a.name,
          slug: a.slug,
          role: m.role,
          logoUrl: a.logoUrl,
        });
      }
    }

    for (const h of history) {
      const a = byId.get(h.associationId);
      former.push({
        ...(a ? kindOf(a) : { type: 'association' as const, promo: null }),
        name: a?.name ?? 'Association',
        slug: a?.slug ?? null,
        role: h.roleTitle,
        logoUrl: a?.logoUrl ?? null,
        startYear: h.startYear,
        endYear: h.endYear,
      });
    }

    return { current, former };
  }

  /**
   * What an account holds here, as counts: what an admin is shown BEFORE merging an Alumni duplicate
   * into another account, which erases this one (D48, core-service `AlumniMergeService`). Counts
   * only - nothing nominative leaves - and each one what the erasure would actually take: the
   * PERSONAL posts (a post published as an association stays), the association memberships, the
   * communities, the form submissions. Read-only.
   */
  @Get('users/:userId/holdings')
  async userHoldings(
    @Param('userId') userId: string,
    @Headers('x-internal-secret') headerSecret: string
  ) {
    assertInternalSecret(headerSecret);
    const [row] = (await this.postRepo.manager.query(
      `SELECT
         (SELECT count(*)::int FROM posts WHERE "authorId" = $1 AND "associationId" IS NULL) AS "personalPosts",
         (SELECT count(*)::int FROM association_members WHERE "userId" = $1) AS associations,
         (SELECT count(DISTINCT "workspaceId")::int FROM channel_members WHERE "userId" = $1) AS communities,
         (SELECT count(*)::int FROM submissions WHERE "userId" = $1) AS "formSubmissions"`,
      [userId]
    )) as {
      personalPosts: number;
      associations: number;
      communities: number;
      formSubmissions: number;
    }[];
    this.logger.log(`[INTERNAL_HOLDINGS] user=${userId.slice(0, 8)} ${JSON.stringify(row)}`);
    return row;
  }

  /**
   * Deletes or anonymises all social data for the given user - the social half of an account
   * erasure, called by core-service's durable erasure queue until it answers 2xx, then once more
   * after every token the account held has expired.
   *
   * Three steps, each idempotent:
   *  1. the account leaves every community, each one repaired before the row goes
   *     (`ChannelService.removeAccountFromWorkspaces` - it throws when a community could not be
   *     processed, so the queue retries rather than closing the job);
   *  2. the media of the posts it published AS an association - which stay - are re-classed so
   *     media-service's part keeps them (it throws on failure, so the queue retries);
   *  3. ONE transaction runs `eraseSocialRows`: every statement, and the scrub of what the account
   *     left inside other people's posts (comments, likes, reactions, poll votes) - all or nothing,
   *     so a failure leaves nothing half-done that a retry could miss;
   *  4. the salons whose pinned message was erased are told, and the cached feed pages are dropped,
   *     so a deleted post does not linger for a TTL.
   *
   * What each column gets, and why, is {@link ACCOUNT_ERASURE_COVERAGE}, asserted against the
   * schema. "Preserved" for an anonymised row means the ROW survives the account, not forever: a
   * handled content report is still deleted 90 days after a moderator answered it.
   */
  @Delete('users/:userId')
  async deleteUserData(
    @Param('userId') userId: string,
    @Headers('x-internal-secret') headerSecret: string,
    @Query(ERASURE_SUCCESSOR_PARAM) successorParam?: unknown,
    @Query() query?: unknown,
    @Query(ERASURE_SUCCESSOR_ERASED_PARAM) successorErasedParam?: unknown
  ) {
    assertInternalSecret(headerSecret);
    const who = userId.slice(0, 8);
    const unknown = unknownErasureParams(query);
    if (unknown.length > 0) {
      // Refused before anything is erased: a newer core may carry a promise this build cannot keep.
      this.logger.warn(
        `[INTERNAL_DELETE] refused for user=${who}: unknown parameter(s) ${unknown
          .map((k) => sanitizeLog(k).slice(0, 40))
          .join(',')}`
      );
      throw new BadRequestException(internalAreaRefusal('ERASURE_PARAM_UNKNOWN'));
    }
    const successor = erasureSuccessor(userId, successorParam);
    if (successor === undefined) {
      this.logger.warn(`[INTERNAL_DELETE] refused for user=${who}: a malformed successor`);
      throw new BadRequestException(internalAreaRefusal('SUCCESSOR_INVALID'));
    }
    const successorErased = erasureSuccessorErased(successor, successorErasedParam);
    if (successorErased === undefined) {
      this.logger.warn(
        `[INTERNAL_DELETE] refused for user=${who}: a malformed successorErased (or one without a successor)`
      );
      throw new BadRequestException(internalAreaRefusal('SUCCESSOR_INVALID'));
    }
    this.logger.log(
      `[INTERNAL_DELETE] starting social data for user=${who}` +
        (successor
          ? ` - owed Cercle top-ups follow ${successor.slice(0, 8)}` +
            (successorErased ? ' (already erased: moved rows are closed too)' : '')
          : '')
    );

    const workspaces = await this.channelService.removeAccountFromWorkspaces(userId);

    // The association posts stay; their media must be out of the class media's part deletes
    // BEFORE that part runs (core runs it after this one completes). A failure throws: retried.
    const keptMedia = await keptPostMediaIds(erasureDb(this.postRepo.manager), userId);
    await this.postMediaRetention.keepForAssociation(keptMedia);

    // Lot 3: every number the account's live cashier rows hold is removed at Lydia FIRST, best
    // effort - never a throw, never a wait on a claim; what Lydia did not confirm keeps its ERROR
    // audit line below.
    const removedAtLydia = await this.lydiaCashiers.revokeBeforeErasure(userId);

    // DELIVER FIRST, THEN ERASE (owner, 2026-12-13): a top-up the person paid and Le Cercle has not
    // credited is sent now; what cannot be sent stays owed and is kept by the erasure below until
    // a send settles it. NEVER for an Alumni merge: the owed rows are moved to the successor by the
    // erasure and sent under ITS id, so sending them now would credit the duplicate.
    if (successor) {
      this.logger.log(
        `[INTERNAL_DELETE] user=${who}: merge erasure, owed Cercle top-ups are not delivered first (they follow the successor)`
      );
    } else {
      const topUps = await this.products.deliverOwedTopUpsBeforeErasure(userId);
      this.logger.log(
        `[INTERNAL_DELETE] owed Cercle top-ups of user=${who}: delivered=${topUps.delivered} stillOwed=${topUps.stillOwed ?? 'unknown'}`
      );
    }

    const result = await this.postRepo.manager.transaction((manager) =>
      eraseSocialRows(erasureDb(manager), userId, successor, successorErased)
    );

    if (result.counts.webhook_deliveries_owed_kept) {
      this.logger.warn(
        `[INTERNAL_DELETE] user=${who} erased with ${result.counts.webhook_deliveries_owed_kept} Cercle top-up(s) still owed: ` +
          'kept under the account id for the sweep to deliver; each is anonymised by the send that settles it (erasedAt)'
      );
    }
    for (const cashier of result.liveCashiersErased) {
      if (removedAtLydia.has(`${cashier.associationId}:${cashier.vendorToken}`)) {
        this.logger.log(
          `[AUDIT] [LYDIA] account erasure of user=${who} deleted a cashier row of association ` +
            `${sanitizeLog(cashier.associationId)} whose numbers Lydia confirmed removed`
        );
        continue;
      }
      // Lydia still holds this person as a cashier of that Business; Canari no longer tracks it.
      this.logger.error(
        `[AUDIT] [LYDIA] account erasure of user=${who} deleted a LIVE cashier row: association ` +
          `${sanitizeLog(cashier.associationId)}, Business ${sanitizeLog(cashier.vendorToken)} - ` +
          `Lydia still lists that cashier`
      );
    }
    for (const carte of result.cartesWithheld) {
      // [LEGACY] A line published before rosters were stored prints names and no id, so every one
      // is blanked at the first erasure, whoever it names; that roster stays off the public map
      // until the map is published again. Its removal condition: docs/wiki/legacy-compatibility.md.
      this.logger.warn(
        `[CARTE] account erasure of user=${who} withheld ${carte.lines} legacy directory line(s) ` +
          `of live map ${carte.id} until its next publication`
      );
    }
    const pins = await this.channelService.announceErasedPins(result.pinsRemoved);
    const dropped = await invalidatePostListCache(this.redis);

    this.logger.log(
      `[INTERNAL_DELETE] done social data for user=${who} workspaces=${workspaces} ` +
        `associationMediaKept=${keptMedia.length} pinsAnnounced=${pins}/${result.pinsRemoved.length} ` +
        `postsScrubbed=${result.postsScrubbed} feedKeysDropped=${dropped} ` +
        `rows=${JSON.stringify(result.counts)}`
    );
    // The successor APPLIED, echoed: core fails the job when it sent one and reads none back, so a
    // drift of the parameter is loud rather than a 200 that anonymised the money (D52).
    return {
      ok: true,
      successor,
      successorErased,
      webhookDeliveriesMoved: result.counts.webhook_deliveries_moved ?? 0,
    };
  }
}

/**
 * The kind of an entity and, for a list, its campaign year. ADDITIVE fields of the external profile
 * projection (Sky tells associations, campaign lists and institutions apart with them).
 */
function kindOf(a: Association): Pick<ProfileAssociationRow, 'type' | 'promo'> {
  return { type: a.type, promo: a.promo ?? null };
}

/** The erasure's database port over a TypeORM manager, whose raw `query` answers a write `[rows, count]`. */
function erasureDb(manager: EntityManager): ErasureDb {
  return {
    write: async (sql, params) => ((await manager.query(sql, params)) as [unknown, number])[1],
    read: async <T>(sql: string, params: unknown[]) => (await manager.query(sql, params)) as T[],
  };
}
