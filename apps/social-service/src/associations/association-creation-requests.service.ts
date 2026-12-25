import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { associationRefusal } from '../common/association-refusal-codes';
import { sanitizeLog, describeError } from '../common/log.utils';
import {
  REQUEST_MAY_DECIDE_SQL as MAY_DECIDE_SQL,
  bdeHasNoAssoManagerSql,
} from './association-request-decision-sql';
import { PLATFORM_ADMINS_SQL } from '../spaces/bde';
import { isReaderSpaceSql } from '../spaces/reader-spaces';
import { PostNotificationsService } from '../posts/post-notifications.service';
import { AssociationsService } from './associations.service';
import {
  ASSOCIATION_REQUEST_PENDING_LIMIT,
  AssociationCreationRequest,
  REQUESTABLE_KINDS,
  type RequestableKind,
} from './entities/association-creation-request.entity';
import { ALL_CORE_FLAGS, AssociationPermissionFlag } from './entities/association-member.entity';
import { assertAssociationImageUrl, publicMediaIdOf } from './association-image-url';
import { AdminQueueSignal } from '../admin-queues/admin-queue-signal.service';
import { refusedPublicMediaOf } from '../internal/public-media-ownership';

/** The notice told to the deciders when a request is filed (a bell row, no push). */
export const ASSOCIATION_REQUEST_PENDING_NOTICE = 'association_request_pending';
/** The notice told to the requester when their request is accepted or refused. */
export const ASSOCIATION_REQUEST_DECIDED_NOTICE = 'association_request_decided';

/** A BDE a requester may address: it governs one of the requester's own spaces. */
export interface RequestableBde {
  id: string;
  name: string;
  slug: string;
}

/** What a request is filed with. `bdeId` may be left out when exactly one BDE governs the requester. */
export interface FileRequestInput {
  name: string;
  description?: string;
  type: string;
  logoUrl?: string;
  bdeId?: string;
}

/** One request as the client reads it, with the names the queue draws. */
export interface AssociationRequestView {
  id: string;
  name: string;
  description: string | null;
  type: RequestableKind;
  logoUrl: string | null;
  status: AssociationCreationRequest['status'];
  bdeId: string;
  bdeName: string;
  requesterId: string;
  requesterName: string;
  refusalReason: string | null;
  createdAssociationId: string | null;
  createdAssociationSlug: string | null;
  createdAt: Date;
}

/** The first admin an accepted request creates: the requester, with the kind's admin preset. */
export const REQUEST_FIRST_ADMIN_PRESET =
  ALL_CORE_FLAGS | AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT;

/** The BDEs governing one of user `$1`'s spaces (`isReaderSpaceSql`, the same spaces the reader sees). */
const REQUESTABLE_BDES_SQL = `SELECT DISTINCT b.id, b.name, b.slug FROM spaces rb_space
  JOIN users rb_user ON rb_user.id = $1
  JOIN associations b ON b.id = rb_space."bdeAssociationId"
  WHERE ${isReaderSpaceSql('rb_space', 'rb_user')} AND b.type = 'association' AND NOT b.archived
  ORDER BY b.name, b.id`;

/** The accounts holding MANAGE_ASSO in BDE `$1`: who a filed request is told to. */
const BDE_ASSO_MANAGERS_SQL = `SELECT DISTINCT rm."userId" FROM association_members rm
  WHERE rm."associationId" = $1 AND (rm.permissions & ${AssociationPermissionFlag.MANAGE_ASSO}) <> 0`;

/** `r`'s BDE has no account holding MANAGE_ASSO (the platform rescue; shared with the bell gate). */
const BDE_HAS_NO_MANAGER_SQL = bdeHasNoAssoManagerSql('r."bdeId"');
/** The columns of {@link AssociationRequestView}, for a `WHERE` the caller appends. */
const VIEW_SQL = `SELECT r.id, r.name, r.description, r.type, r."logoUrl", r.status, r."bdeId",
    b.name AS "bdeName", r."requesterId",
    COALESCE(NULLIF(u."displayName", ''), NULLIF(trim(concat_ws(' ', u."firstName", u."lastName")), ''), '') AS "requesterName",
    r."refusalReason", r."createdAssociationId", ca.slug AS "createdAssociationSlug", r."createdAt"
  FROM association_creation_requests r
  JOIN associations b ON b.id = r."bdeId"
  LEFT JOIN users u ON u.id = r."requesterId"
  LEFT JOIN associations ca ON ca.id = r."createdAssociationId"`;

/**
 * ANY STUDENT ASKS, THE BDE DECIDES (owner, 2026-12-24; docs/wiki/association-creation-requests.md).
 *
 * A request never creates anything by itself: accepting it calls `AssociationsService.createFromRequest` - the
 * ONE creation function, so its parent is the BDE, the audience is copied from the BDE and every rule
 * of a direct create (name uniqueness included, whenever it lands there) applies to a request too.
 * Who decides is `mayAct(user, bde, MANAGE_ASSO)`, the one predicate of association rights.
 */
@Injectable()
export class AssociationCreationRequestsService {
  private readonly logger = new Logger(AssociationCreationRequestsService.name);

  constructor(
    @InjectRepository(AssociationCreationRequest)
    private readonly requests: Repository<AssociationCreationRequest>,
    private readonly associations: AssociationsService,
    private readonly notifications: PostNotificationsService,
    private readonly adminQueues: AdminQueueSignal
  ) {}

  /** The BDEs the requester may address: the governors of their own spaces, by name. */
  async requestableBdes(userId: string): Promise<RequestableBde[]> {
    this.logger.debug(`[REQUEST] bdes of ${sanitizeLog(userId.slice(0, 8))}`);
    return (await this.requests.query(REQUESTABLE_BDES_SQL, [userId])) as RequestableBde[];
  }

  /** How many requests the account holds pending, and the ceiling: what the form says it may still file. */
  async pendingAllowance(userId: string): Promise<{ pending: number; limit: number }> {
    const pending = await this.requests.count({
      where: { requesterId: userId, status: 'pending' },
    });
    return { pending, limit: ASSOCIATION_REQUEST_PENDING_LIMIT };
  }

  /**
   * Files a request. Refused, in this order and each with its own typed code: a kind that is not
   * requestable (an institution), a logo URL outside the allowlist, too many pending requests, a BDE
   * that does not govern the requester's spaces (or none to choose from), a pending twin.
   */
  async file(userId: string, input: FileRequestInput): Promise<AssociationRequestView> {
    this.logger.log(
      `[REQUEST] ${sanitizeLog(userId.slice(0, 8))} files a ${sanitizeLog(input.type)} for bde=${sanitizeLog(input.bdeId ?? 'default')}`
    );
    const type = input.type as RequestableKind;
    if (!REQUESTABLE_KINDS.includes(type)) {
      this.logger.warn(`[REQUEST] refused: kind ${sanitizeLog(input.type)} is not requestable`);
      throw new BadRequestException(associationRefusal('ASSOCIATION_REQUEST_KIND_INVALID'));
    }
    const name = input.name.trim();
    if (name.length === 0) {
      this.logger.warn(`[REQUEST] refused: an empty name`);
      throw new BadRequestException(associationRefusal('ASSOCIATION_REQUEST_NAME_REQUIRED'));
    }
    const logoUrl = input.logoUrl?.trim() ? input.logoUrl.trim() : null;
    if (logoUrl !== null) {
      assertAssociationImageUrl(logoUrl);
      await this.assertLogoIsTheirs(userId, logoUrl);
    }

    const bdeId = await this.chooseBde(userId, input.bdeId);
    // THE LIMIT AND THE INSERT ARE ONE STEP under the requester's advisory lock (a count then an
    // insert, unlocked, lets ten parallel posts with distinct names all pass): the transaction takes
    // `pg_advisory_xact_lock(hashtext(requesterId))`, counts, checks the twin, inserts. Another
    // account's filing never waits on it; the lock is released with the transaction.
    const saved = await this.requests.manager.transaction(async (manager) => {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [userId]);
      const [{ n }] = (await manager.query(
        `SELECT COUNT(*)::int AS n FROM association_creation_requests WHERE "requesterId" = $1 AND status = 'pending'`,
        [userId]
      )) as { n: number }[];
      if (n >= ASSOCIATION_REQUEST_PENDING_LIMIT) {
        this.logger.warn(
          `[REQUEST] refused: ${sanitizeLog(userId.slice(0, 8))} holds ${n} pending`
        );
        throw tooManyPending();
      }
      if (await this.hasPendingTwin(manager, userId, bdeId, name)) {
        this.logger.warn(
          `[REQUEST] refused: ${sanitizeLog(userId.slice(0, 8))} already asked for ${sanitizeLog(name)}`
        );
        throw duplicatePending();
      }
      try {
        return await manager.save(
          this.requests.create({
            requesterId: userId,
            name,
            description: input.description?.trim() ? input.description.trim() : null,
            type,
            logoUrl,
            bdeId,
          })
        );
      } catch (err) {
        // The partial unique index stays the last arbiter of two identical requests.
        if (isUniqueViolation(err)) {
          this.logger.warn(
            `[REQUEST] refused: a pending twin won the race for ${sanitizeLog(name)}`
          );
          throw duplicatePending();
        }
        this.logger.error(`[REQUEST] save failed: ${describeError(err)}`);
        throw err;
      }
    });
    this.logger.log(`[REQUEST] ${saved.id} filed for bde ${bdeId}`);
    await this.tellDeciders(saved);
    await this.adminQueues.changed({ queue: 'association-requests', bdeId });
    return this.viewOf(saved.id);
  }

  /** The requester's own requests, newest first, every status: what they asked and what became of it. */
  async mine(userId: string): Promise<AssociationRequestView[]> {
    return (await this.requests.query(
      `${VIEW_SQL} WHERE r."requesterId" = $1 ORDER BY r."createdAt" DESC LIMIT 50`,
      [userId]
    )) as AssociationRequestView[];
  }

  /**
   * The pending queue of a decider: the requests addressed to a BDE where they hold `MANAGE_ASSO`,
   * plus - for a platform admin - those whose BDE has NO such holder (the rescue). A platform admin
   * is not a decider of every BDE: acting inside an association asks for a seat first (owner,
   * 2026-12-24). Oldest first - the one that waited longest. The SAME predicate as `mayDecide`.
   */
  async pendingFor(userId: string, isGlobalAdmin: boolean): Promise<AssociationRequestView[]> {
    this.logger.debug(
      `[REQUEST] queue of ${sanitizeLog(userId.slice(0, 8))} admin=${isGlobalAdmin}`
    );
    return (await this.requests.query(
      `${VIEW_SQL} WHERE r.status = 'pending' AND ${MAY_DECIDE_SQL}
        ORDER BY r."createdAt" ASC LIMIT 200`,
      [userId, isGlobalAdmin]
    )) as AssociationRequestView[];
  }

  /** Whether the account may open the decision queue: it would hold at least one request to decide. */
  async mayDecideSomething(userId: string, isGlobalAdmin: boolean): Promise<boolean> {
    if (await this.associations.isAssociationSuperAdmin(userId)) return true;
    if (!isGlobalAdmin) return false;
    const rows = (await this.requests.query(
      `SELECT 1 FROM association_creation_requests r WHERE r.status = 'pending' AND ${BDE_HAS_NO_MANAGER_SQL} LIMIT 1`
    )) as unknown[];
    return rows.length > 0;
  }

  /**
   * THE ONE ANSWER to "may this account decide a request for this BDE": it holds `MANAGE_ASSO` there
   * (`mayAct`, with NO admin flag: a bare platform-admin header grants nothing inside an
   * association), or it is a platform admin and the BDE has no `MANAGE_ASSO` holder at all (the
   * platform rescue, so a request never waits for nobody). `pendingFor` asks the same in SQL.
   */
  async mayDecide(userId: string, isGlobalAdmin: boolean, bdeId: string): Promise<boolean> {
    if (await this.associations.mayAct(userId, bdeId, AssociationPermissionFlag.MANAGE_ASSO)) {
      return true;
    }
    if (!isGlobalAdmin) return false;
    const rows = (await this.requests.query(BDE_ASSO_MANAGERS_SQL + ' LIMIT 1', [
      bdeId,
    ])) as unknown[];
    return rows.length === 0;
  }

  /**
   * Accepts a pending request through `AssociationsService.createFromRequest`: the claim, the entity,
   * its audience copied from the BDE and the requester's seat as first admin are ONE transaction, the
   * decider and the BDE judged inside it, so there is nothing to give back when anything refuses (a
   * name already taken, say): the request simply stays pending.
   */
  async accept(
    userId: string,
    isGlobalAdmin: boolean,
    requestId: string
  ): Promise<AssociationRequestView> {
    this.logger.log(
      `[REQUEST] accept ${sanitizeLog(requestId)} by ${sanitizeLog(userId.slice(0, 8))}`
    );
    const request = await this.findOrThrow(requestId);
    await this.assertMayDecide(userId, isGlobalAdmin, request);
    if (request.status !== 'pending') throw alreadyDecided();
    const created = await this.associations.createFromRequest(
      request,
      { userId, isGlobalAdmin },
      REQUEST_FIRST_ADMIN_PRESET
    );
    this.logger.log(`[REQUEST] ${requestId} accepted: ${created.id} created`);
    await this.adminQueues.changed({ queue: 'association-requests', bdeId: request.bdeId });
    await this.tellRequester(request, userId, 'accepted', null, created.id);
    return this.viewOf(requestId);
  }

  /** Refuses a pending request with an optional reason, and tells the requester. */
  async refuse(
    userId: string,
    isGlobalAdmin: boolean,
    requestId: string,
    reason?: string
  ): Promise<AssociationRequestView> {
    this.logger.log(
      `[REQUEST] refuse ${sanitizeLog(requestId)} by ${sanitizeLog(userId.slice(0, 8))}`
    );
    const request = await this.findOrThrow(requestId);
    await this.assertMayDecide(userId, isGlobalAdmin, request);
    const cleaned = reason?.trim() ? reason.trim().slice(0, 500) : null;
    await this.claim(request, userId, 'refused', cleaned);
    await this.tellRequester(request, userId, 'refused', cleaned, null);
    await this.adminQueues.changed({ queue: 'association-requests', bdeId: request.bdeId });
    return this.viewOf(requestId);
  }

  /** The requester withdraws their own pending request (it frees one of their pending places). */
  async withdraw(userId: string, requestId: string): Promise<AssociationRequestView> {
    this.logger.log(
      `[REQUEST] withdraw ${sanitizeLog(requestId)} by ${sanitizeLog(userId.slice(0, 8))}`
    );
    const request = await this.findOrThrow(requestId);
    if (request.requesterId !== userId) {
      this.logger.warn(
        `[REQUEST] withdraw refused: ${requestId} is not ${sanitizeLog(userId.slice(0, 8))}'s`
      );
      throw new NotFoundException(associationRefusal('ASSOCIATION_REQUEST_NOT_FOUND'));
    }
    await this.claim(request, userId, 'withdrawn');
    await this.adminQueues.changed({ queue: 'association-requests', bdeId: request.bdeId });
    return this.viewOf(requestId);
  }

  // -- internals -----------------------------------------------------------------------------

  private async findOrThrow(id: string): Promise<AssociationCreationRequest> {
    // `:id` was judged a uuid by the global route-params guard before any handler ran.
    const found = await this.requests.findOne({ where: { id } });
    if (!found) {
      this.logger.warn(`[REQUEST] ${sanitizeLog(id)} not found`);
      throw new NotFoundException(associationRefusal('ASSOCIATION_REQUEST_NOT_FOUND'));
    }
    return found;
  }

  /** `mayDecide`: a MANAGE_ASSO holder of the request's BDE, or the platform rescue of a BDE nobody manages. */
  private async assertMayDecide(
    userId: string,
    isGlobalAdmin: boolean,
    request: AssociationCreationRequest
  ): Promise<void> {
    if (!(await this.mayDecide(userId, isGlobalAdmin, request.bdeId))) {
      this.logger.warn(
        `[REQUEST] ${request.id} decision refused: ${sanitizeLog(userId.slice(0, 8))} holds no MANAGE_ASSO in ${request.bdeId}`
      );
      throw new ForbiddenException(associationRefusal('ASSOCIATION_REQUEST_DECIDE_FORBIDDEN'));
    }
  }

  /** The one transition out of `pending`: a conditional UPDATE, so a request is decided at most once. */
  private async claim(
    request: AssociationCreationRequest,
    decidedBy: string,
    status: 'accepted' | 'refused' | 'withdrawn',
    refusalReason: string | null = null
  ): Promise<void> {
    // A request that ends without an entity lets go of its logo: the row no longer cites the image,
    // so the daily public-image reclaim collects it (media-reclaim-and-erasure). An accepted one
    // keeps it - the entity cites it from then on.
    const result = await this.requests.update(
      { id: request.id, status: 'pending' },
      { status, decidedBy, decidedAt: new Date(), refusalReason, logoUrl: null }
    );
    if (!result.affected) {
      this.logger.warn(`[REQUEST] ${request.id} already decided: ${status} lost the race`);
      throw alreadyDecided();
    }
  }

  /**
   * A logo that names a public media object must be one THIS account uploaded (ids are not secrets):
   * the same ownership proof every client-named public image goes through. An address outside our
   * own media route (an https URL) names no object of ours and needs none.
   */
  private async assertLogoIsTheirs(userId: string, logoUrl: string): Promise<void> {
    const mediaId = publicMediaIdOf(logoUrl);
    if (mediaId === null) return;
    const refused = await refusedPublicMediaOf([mediaId], userId);
    if (refused.length > 0) {
      this.logger.warn(
        `[REQUEST] refused: logo media ${mediaId.slice(0, 8)} is not ${sanitizeLog(userId.slice(0, 8))}'s upload`
      );
      throw new ForbiddenException(associationRefusal('IMAGE_NOT_YOURS'));
    }
  }

  private async hasPendingTwin(
    manager: EntityManager,
    userId: string,
    bdeId: string,
    name: string
  ): Promise<boolean> {
    const rows = (await manager.query(
      `SELECT 1 FROM association_creation_requests
        WHERE "requesterId" = $1 AND "bdeId" = $2 AND status = 'pending' AND lower(name) = lower($3)`,
      [userId, bdeId, name]
    )) as unknown[];
    return rows.length > 0;
  }

  /** The BDE a request addresses: the one named when it governs the requester's spaces, else the only one. */
  private async chooseBde(userId: string, named?: string): Promise<string> {
    const options = await this.requestableBdes(userId);
    if (options.length === 0) {
      this.logger.warn(
        `[REQUEST] refused: no BDE governs a space of ${sanitizeLog(userId.slice(0, 8))}`
      );
      throw new BadRequestException(associationRefusal('ASSOCIATION_REQUEST_NO_BDE'));
    }
    if (named) {
      if (!options.some((b) => b.id === named)) {
        this.logger.warn(
          `[REQUEST] refused: bde ${sanitizeLog(named)} is not one of the requester's`
        );
        throw new BadRequestException(associationRefusal('ASSOCIATION_REQUEST_BDE_NOT_YOURS'));
      }
      return named;
    }
    if (options.length > 1) {
      this.logger.warn(`[REQUEST] refused: ${options.length} BDEs and none named`);
      throw new BadRequestException(associationRefusal('ASSOCIATION_REQUEST_BDE_CHOICE_REQUIRED'));
    }
    return options[0].id;
  }

  private async viewOf(id: string): Promise<AssociationRequestView> {
    const rows = (await this.requests.query(`${VIEW_SQL} WHERE r.id = $1`, [
      id,
    ])) as AssociationRequestView[];
    return rows[0];
  }

  /**
   * Tells the BDE's MANAGE_ASSO holders a request waits; a BDE with none tells the platform admins
   * instead, so a request never waits for nobody. Never throws: the request is saved.
   */
  private async tellDeciders(request: AssociationCreationRequest): Promise<void> {
    try {
      let recipients = (
        (await this.requests.query(BDE_ASSO_MANAGERS_SQL, [request.bdeId])) as { userId: string }[]
      ).map((r) => r.userId);
      if (recipients.length === 0) {
        recipients = ((await this.requests.query(PLATFORM_ADMINS_SQL)) as { userId: string }[]).map(
          (r) => r.userId
        );
        this.logger.warn(
          `[REQUEST] bde ${request.bdeId} has no MANAGE_ASSO holder: ${recipients.length} platform admin(s) told`
        );
      }
      const told = await this.notifications.createNotifications({
        recipientIds: recipients,
        type: ASSOCIATION_REQUEST_PENDING_NOTICE,
        postId: request.id,
        actorId: request.requesterId,
        text: request.name,
        meta: { kind: request.type },
        skipPush: true,
      });
      this.logger.log(`[REQUEST] ${request.id}: ${told} decider(s) told`);
    } catch (err) {
      this.logger.warn(
        `[REQUEST] ${request.id}: the deciders were not told: ${describeError(err)}`
      );
    }
  }

  /** Tells the requester the outcome, the reason included on a refusal. Never throws. */
  private async tellRequester(
    request: AssociationCreationRequest,
    deciderId: string,
    outcome: 'accepted' | 'refused',
    reason: string | null,
    createdId: string | null
  ): Promise<void> {
    try {
      const told = await this.notifications.createNotifications({
        recipientIds: [request.requesterId],
        type: ASSOCIATION_REQUEST_DECIDED_NOTICE,
        postId: request.id,
        actorId: deciderId,
        text: request.name,
        meta: {
          outcome,
          ...(reason ? { reason } : {}),
          ...(createdId ? { associationId: createdId } : {}),
        },
        skipPush: true,
      });
      this.logger.log(`[REQUEST] ${request.id}: requester told (${outcome}), ${told} row(s)`);
    } catch (err) {
      this.logger.warn(
        `[REQUEST] ${request.id}: the requester was not told: ${describeError(err)}`
      );
    }
  }
}

function alreadyDecided() {
  return new ConflictException(associationRefusal('ASSOCIATION_REQUEST_ALREADY_DECIDED'));
}

function duplicatePending() {
  return new ConflictException(associationRefusal('ASSOCIATION_REQUEST_DUPLICATE_PENDING'));
}

function tooManyPending() {
  return new ConflictException(associationRefusal('ASSOCIATION_REQUEST_TOO_MANY_PENDING'));
}

/** A PostgreSQL unique violation (23505), read from the driver's structured fields, never its message. */
function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; driverError?: { code?: unknown } } | null;
  return (e?.driverError?.code ?? e?.code) === '23505';
}
