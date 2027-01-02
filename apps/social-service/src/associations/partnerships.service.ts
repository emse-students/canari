import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { PartnershipCard, PartnershipClaimMode } from './entities/partnership-card.entity';
import { PartnershipCode } from './entities/partnership-code.entity';
import { Association } from './entities/association.entity';
import { assertMembersOnlyGateable, lockAndAssertMembersOnlyGateable } from './members-only-gate';
import {
  assertReviewerReachesAssociation,
  associationsReachedByReviewer,
} from './review-cohort-reach';
import { ProductsService } from './products.service';
import { AssociationsService } from './associations.service';
import { isUniqueViolation } from '../common/pg-errors';
import { associationVisibleToViewerSql } from '../spaces/reader-spaces';
import { associationVisibleTo } from '../spaces/viewer-visibility';
import {
  AddPartnershipCodesDto,
  CreatePartnershipCardDto,
  UpdatePartnershipCardDto,
} from './dto/partnership.dto';
import { associationRefusal } from '../common/association-refusal-codes';

/** Same limits as the association logo upload (`AssociationsService.setLogoFromUpload`). */
const ICON_MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED_ICON_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** A partnership card annotated with the requesting user's cotisation status, for gating/labeling. */
export type PartnershipCardView = PartnershipCard & { viewerIsCotisant: boolean };

/** A partnership card as the manage view sees it: claim-pool stock alongside the card itself. */
export type ManagedPartnershipCard = PartnershipCard & { claimedCount: number; totalCodes: number };

/** What a student receives on a successful claim - shape depends on the card's `claimMode`. */
export interface PartnershipClaimResult {
  mode: PartnershipClaimMode;
  code?: string;
  staticText?: string;
}

/** A claimed code as the admin claims view sees it, with the claimant's display name. */
export interface PartnershipClaimRow {
  userId: string;
  firstName: string | null;
  lastName: string | null;
  code: string;
  claimedAt: string;
}

/**
 * CRUD for association partnership cards and the concurrency-safe claiming of their codes.
 *
 * `code_pool` claiming has two guarantees to keep under concurrent requests: a student never
 * gets a code twice for the same card (idempotent revisit), and two students never get the same
 * code. See `claimPoolCode` for how the partial unique index on `(cardId, claimedByUserId)`
 * (migration 047) and `FOR UPDATE SKIP LOCKED` combine to provide both.
 */
/**
 * THE REFUSALS THIS SERVICE MAKES, AS CODES A CLIENT CAN ACT ON.
 *
 * The claim path used to throw four English sentences and nothing else, and the shop rendered
 * whichever one came back verbatim - so a student out of luck read "No codes left for this
 * partnership" in the middle of a French page (user, 2026-09-10). A sentence is for a developer
 * reading a log; a CODE is what a client translates, and the two must not be the same string.
 *
 * Same convention as the delivery service's `DEVICE_REVOKED` / `DEVICE_LIMIT_REACHED`, which
 * exists for the same reason and is the precedent here: the discriminator is the code in the
 * body, never the prose beside it.
 */
export const PARTNERSHIP_ERROR_CODES = {
  NOT_FOUND: 'PARTNERSHIP_NOT_FOUND',
  ASSOCIATION_NOT_FOUND: 'ASSOCIATION_NOT_FOUND',
  MEMBERS_ONLY: 'PARTNERSHIP_MEMBERS_ONLY',
  NO_CODES_LEFT: 'PARTNERSHIP_NO_CODES_LEFT',
} as const;

/**
 * One refusal for "no such partnership", built once rather than at each of its SEVEN call sites.
 * Seven copies of a code is seven chances for one of them to drift, which is the defect this
 * whole change is about wearing a different hat.
 */
function partnershipNotFound(): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    code: PARTNERSHIP_ERROR_CODES.NOT_FOUND,
    message: 'Partnership not found',
  });
}

@Injectable()
export class PartnershipsService {
  private readonly logger = new Logger(PartnershipsService.name);

  constructor(
    @InjectRepository(PartnershipCard)
    private readonly cardRepo: Repository<PartnershipCard>,
    @InjectRepository(PartnershipCode)
    private readonly codeRepo: Repository<PartnershipCode>,
    @InjectRepository(Association)
    private readonly assoRepo: Repository<Association>,
    private readonly productsService: ProductsService,
    private readonly associationsService: AssociationsService
  ) {}

  // ── Student-facing reads ─────────────────────────────────────────────────

  /**
   * Active partnership cards for one association, shown on its own page - only when that
   * association is visible to the reader (`activeCardsVisibleTo`): the page stays reachable by its
   * link (D37), its partnerships do not, since claiming one is refused the same way.
   */
  async listActiveByAssoc(associationId: string, userId: string): Promise<PartnershipCardView[]> {
    const cards = await this.activeCardsVisibleTo(userId, associationId);
    return this.annotateViewerCotisant(cards, userId);
  }

  /** Active partnership cards across every association visible to the reader, shown on the shop page. */
  async listAllActive(userId: string): Promise<PartnershipCardView[]> {
    const all = await this.activeCardsVisibleTo(userId);
    // A review account sees only the cards of associations it is a member of (review-cohort-reach.ts).
    // Already implied by the space predicate (a review account has no real space), kept as the
    // cohort's own stated boundary.
    const reached = await associationsReachedByReviewer(
      this.cardRepo.manager,
      userId,
      all.map((c) => c.associationId)
    );
    const cards = reached === null ? all : all.filter((c) => reached.has(c.associationId));
    return this.annotateViewerCotisant(cards, userId);
  }

  /**
   * The active cards whose OWNING association is visible to `userId`
   * (`associationVisibleToViewerSql`: a member of it, D21, its rules reach one of the reader's
   * spaces, or a nominative read grant of the reader reaches it - owner, 2026-11-14) - the
   * directory's predicate, so a partnership of another campus is no more listed than its
   * association is. `associationId` narrows to one association.
   */
  private async activeCardsVisibleTo(
    userId: string,
    associationId?: string
  ): Promise<PartnershipCard[]> {
    const qb = this.cardRepo
      .createQueryBuilder('c')
      .where('c.isActive = true')
      .andWhere(associationVisibleToViewerSql('"c"."associationId"', ':viewerId'), {
        viewerId: userId,
      })
      .orderBy('c.associationId', 'ASC')
      .addOrderBy('c.createdAt', 'ASC');
    if (associationId !== undefined) {
      qb.andWhere('c.associationId = :associationId', { associationId });
    }
    const cards = await qb.getMany();
    this.logger.debug(
      `[PARTNERSHIP] ${cards.length} active card(s) visible to ${userId.slice(0, 8)}` +
        (associationId ? ` in association=${associationId.slice(0, 8)}` : '')
    );
    return cards;
  }

  /**
   * Strips `sharedCode` before a card leaves the service on a listing route: revealing it is what
   * `claimCard` is FOR, gated on `membersOnly` there. Returning it here would let anyone read a
   * `shared_code` card's code straight off the list response, bypassing that gate entirely -
   * the same shape of leak `toSafeProduct`/`toAssociationView` close for other secrets.
   */
  private toStudentCard<T extends PartnershipCard>(card: T): T {
    return { ...card, sharedCode: null };
  }

  /** Annotates each card with whether `userId` is a cotisant of its owning association. */
  private async annotateViewerCotisant(
    cards: PartnershipCard[],
    userId: string
  ): Promise<PartnershipCardView[]> {
    const assocIds = [...new Set(cards.map((c) => c.associationId))];
    if (assocIds.length === 0) return [];
    const assos = await this.assoRepo.find({ where: { id: In(assocIds) } });
    const entries = await Promise.all(
      assos.map(async (a) => [a.id, await this.productsService.isBuyerCotisant(a, userId)] as const)
    );
    const cotisantByAssoc = new Map(entries);
    return cards.map((c) => ({
      ...this.toStudentCard(c),
      viewerIsCotisant: cotisantByAssoc.get(c.associationId) ?? false,
    }));
  }

  // ── Admin CRUD ────────────────────────────────────────────────────────────

  /** All cards for an association including inactive ones, with claim-pool stock counts. Requires MANAGE_PARTNERSHIPS. */
  async listAllForManage(associationId: string): Promise<ManagedPartnershipCard[]> {
    const cards = await this.cardRepo.find({
      where: { associationId },
      order: { createdAt: 'ASC' },
    });
    const codePoolIds = cards.filter((c) => c.claimMode === 'code_pool').map((c) => c.id);
    const counts = new Map<string, { claimed: number; total: number }>();
    if (codePoolIds.length > 0) {
      const rows: { cardId: string; claimed: string; total: string }[] =
        await this.codeRepo.manager.query(
          `SELECT "cardId",
                COUNT(*) FILTER (WHERE "claimedByUserId" IS NOT NULL) AS claimed,
                COUNT(*) AS total
         FROM partnership_codes
         WHERE "cardId" = ANY($1)
         GROUP BY "cardId"`,
          [codePoolIds]
        );
      rows.forEach((r) =>
        counts.set(r.cardId, { claimed: Number(r.claimed), total: Number(r.total) })
      );
    }
    return cards.map((c) => ({
      ...c,
      claimedCount: counts.get(c.id)?.claimed ?? 0,
      totalCodes: counts.get(c.id)?.total ?? 0,
    }));
  }

  /** Creates a partnership card. Requires MANAGE_PARTNERSHIPS. */
  async create(associationId: string, dto: CreatePartnershipCardDto): Promise<PartnershipCard> {
    this.assertModeShape(dto.claimMode, dto);
    this.logger.debug(
      `[PARTNERSHIP] create card: association=${associationId.slice(0, 8)} mode=${dto.claimMode}`
    );
    if (dto.membersOnly) await this.assertMembersOnlyGateable(associationId, true);
    const card = this.cardRepo.create({
      associationId,
      title: dto.title,
      description: dto.description ?? null,
      link: dto.link ?? null,
      claimMode: dto.claimMode,
      sharedCode: dto.claimMode === 'shared_code' ? (dto.sharedCode ?? null) : null,
      staticText: dto.claimMode === 'text' ? (dto.staticText ?? null) : null,
      membersOnly: dto.membersOnly ?? false,
      badgeText: dto.badgeText?.trim() || null,
    });
    if (card.membersOnly) return this.saveGated(card);
    return this.cardRepo.save(card);
  }

  /**
   * Saves a members-only card judged AGAIN under the association row's SHARE lock, in the same
   * transaction: a clear of the cotisation mode cannot slip between the gate and the write
   * (`assertCotisationModeClearable`, the other half of the order).
   */
  private saveGated(card: PartnershipCard): Promise<PartnershipCard> {
    return this.cardRepo.manager.transaction(async (manager) => {
      const asso = await lockAndAssertMembersOnlyGateable(
        manager,
        card.associationId,
        true,
        null,
        this.logger,
        'partnership card'
      );
      if (!asso) {
        throw new NotFoundException({
          statusCode: 404,
          code: PARTNERSHIP_ERROR_CODES.ASSOCIATION_NOT_FOUND,
          message: 'Association not found',
        });
      }
      return manager.save(PartnershipCard, card);
    });
  }

  /** Updates a partnership card's mutable fields. `claimMode` cannot change - see the DTO's doc comment. Requires MANAGE_PARTNERSHIPS. */
  async update(
    associationId: string,
    cardId: string,
    dto: UpdatePartnershipCardDto
  ): Promise<PartnershipCard> {
    const card = await this.cardRepo.findOne({ where: { id: cardId, associationId } });
    if (!card) throw partnershipNotFound();
    this.assertUpdateModeShape(card.claimMode, dto);
    // Only a TRANSITION to members-only is asked, not a save that repeats it: the editor sends
    // `membersOnly` on every update, so an old card left ticked by a since-cleared mode can still be
    // renamed, and unticking it is what clears it.
    const turnsGateOn = dto.membersOnly === true && !card.membersOnly;
    if (turnsGateOn) await this.assertMembersOnlyGateable(associationId, true);
    Object.assign(card, dto);
    return turnsGateOn ? this.saveGated(card) : this.cardRepo.save(card);
  }

  /** The shared members-only rule (`members-only-gate.ts`), on the card's association re-read. */
  private async assertMembersOnlyGateable(associationId: string, membersOnly: boolean) {
    const asso = await this.assoRepo.findOne({ where: { id: associationId } });
    if (!asso) {
      throw new NotFoundException({
        statusCode: 404,
        code: PARTNERSHIP_ERROR_CODES.ASSOCIATION_NOT_FOUND,
        message: 'Association not found',
      });
    }
    assertMembersOnlyGateable(asso, membersOnly, null, this.logger, 'partnership card');
  }

  /** Deletes a partnership card. Its codes cascade-delete (FK, migration 047). Requires MANAGE_PARTNERSHIPS. */
  async delete(associationId: string, cardId: string): Promise<void> {
    const card = await this.cardRepo.findOne({ where: { id: cardId, associationId } });
    if (!card) throw partnershipNotFound();
    await this.cardRepo.remove(card);
  }

  /**
   * Uploads a decorative icon for a partnership card (e.g. the partner brand's logo), replacing
   * any existing one. Same validation and media-service delegation as
   * `AssociationsService.setLogoFromUpload`.
   */
  async setCardIcon(
    associationId: string,
    cardId: string,
    file: { buffer: Buffer; mimetype: string; size: number },
    authorization: string | undefined
  ): Promise<PartnershipCard> {
    const card = await this.cardRepo.findOne({ where: { id: cardId, associationId } });
    if (!card) throw partnershipNotFound();
    if (!authorization?.startsWith('Bearer ')) {
      throw new BadRequestException(associationRefusal('AUTHORIZATION_HEADER_MISSING'));
    }
    if (file.size > ICON_MAX_BYTES) {
      throw new BadRequestException(
        associationRefusal('ICON_TOO_LARGE', `Icon must be at most ${ICON_MAX_BYTES} bytes`)
      );
    }
    if (!ALLOWED_ICON_MIMES.has(file.mimetype?.toLowerCase() ?? '')) {
      throw new BadRequestException(associationRefusal('ICON_TYPE_UNSUPPORTED'));
    }

    const oldMediaId = card.iconMediaId;
    const mediaId = await this.associationsService.uploadPublicImage(file, authorization);
    card.iconMediaId = mediaId;
    card.iconUrl = `/api/media/public/${mediaId}?v=${Date.now()}`;
    const saved = await this.cardRepo.save(card);

    if (oldMediaId && oldMediaId !== mediaId) {
      await this.associationsService.releaseMedia(
        oldMediaId,
        'replaced',
        'a partner icon was replaced'
      );
    }
    return saved;
  }

  /** Removes a partnership card's decorative icon, reverting it to the Handshake fallback. */
  async clearCardIcon(associationId: string, cardId: string): Promise<PartnershipCard> {
    const card = await this.cardRepo.findOne({ where: { id: cardId, associationId } });
    if (!card) throw partnershipNotFound();
    const oldMediaId = card.iconMediaId;
    card.iconMediaId = null;
    card.iconUrl = null;
    const saved = await this.cardRepo.save(card);

    if (oldMediaId) {
      await this.associationsService.releaseMedia(
        oldMediaId,
        'removed',
        'a partner icon was removed'
      );
    }
    return saved;
  }

  /**
   * Rejects a mode/field mismatch `@ValidateIf` can't express on its own: `@ValidateIf` skips
   * validating a field entirely when its condition is false, so e.g. a `text` DTO that also
   * carries `sharedCode` would otherwise pass DTO validation silently.
   */
  private assertModeShape(
    claimMode: PartnershipClaimMode,
    fields: { sharedCode?: string; staticText?: string }
  ): void {
    if (claimMode !== 'shared_code' && fields.sharedCode) {
      throw new BadRequestException(associationRefusal('PARTNERSHIP_SHARED_CODE_MISPLACED'));
    }
    if (claimMode !== 'text' && fields.staticText) {
      throw new BadRequestException(associationRefusal('PARTNERSHIP_STATIC_TEXT_MISPLACED'));
    }
    if (claimMode === 'shared_code' && !fields.sharedCode) {
      throw new BadRequestException(associationRefusal('PARTNERSHIP_SHARED_CODE_REQUIRED'));
    }
    if (claimMode === 'text' && !fields.staticText) {
      throw new BadRequestException(associationRefusal('PARTNERSHIP_STATIC_TEXT_REQUIRED'));
    }
  }

  /** Same check as `assertModeShape`, but against an EXISTING card's mode - only touched fields are validated. */
  private assertUpdateModeShape(
    claimMode: PartnershipClaimMode,
    dto: UpdatePartnershipCardDto
  ): void {
    if (dto.sharedCode !== undefined && claimMode !== 'shared_code') {
      throw new BadRequestException(associationRefusal('PARTNERSHIP_SHARED_CODE_MISPLACED'));
    }
    if (dto.staticText !== undefined && claimMode !== 'text') {
      throw new BadRequestException(associationRefusal('PARTNERSHIP_STATIC_TEXT_MISPLACED'));
    }
  }

  // ── Codes ────────────────────────────────────────────────────────────────

  /** Adds codes to a `code_pool` card's stock, skipping any already present. Requires MANAGE_PARTNERSHIPS. */
  async addCodes(
    associationId: string,
    cardId: string,
    dto: AddPartnershipCodesDto
  ): Promise<{ added: number; totalCodes: number }> {
    const card = await this.cardRepo.findOne({ where: { id: cardId, associationId } });
    if (!card) throw partnershipNotFound();
    if (card.claimMode !== 'code_pool') {
      throw new BadRequestException(associationRefusal('PARTNERSHIP_NOT_CODE_POOL'));
    }

    const existing = await this.codeRepo.find({ where: { cardId }, select: { code: true } });
    const existingCodes = new Set(existing.map((c) => c.code));
    const seen = new Set<string>();
    const toInsert: string[] = [];
    for (const raw of dto.codes) {
      const code = raw.trim();
      if (!code || existingCodes.has(code) || seen.has(code)) continue;
      seen.add(code);
      toInsert.push(code);
    }

    if (toInsert.length > 0) {
      await this.codeRepo.save(toInsert.map((code) => this.codeRepo.create({ cardId, code })));
      this.logger.log(
        `[PARTNERSHIP] added ${toInsert.length} code(s) to card=${cardId.slice(0, 8)}, ${dto.codes.length - toInsert.length} skipped as duplicates`
      );
    }

    return { added: toInsert.length, totalCodes: existingCodes.size + toInsert.length };
  }

  /** Lists claimed codes for a `code_pool` card with claimant display names. Requires MANAGE_PARTNERSHIPS. */
  async listClaims(associationId: string, cardId: string): Promise<PartnershipClaimRow[]> {
    const card = await this.cardRepo.findOne({ where: { id: cardId, associationId } });
    if (!card) throw partnershipNotFound();

    const claims = await this.codeRepo.find({
      where: { cardId, claimedByUserId: Not(IsNull()) },
      order: { claimedAt: 'ASC' },
    });
    if (claims.length === 0) return [];

    const userIds = [...new Set(claims.map((c) => c.claimedByUserId as string))];
    const rows: { id: string; firstName: string | null; lastName: string | null }[] =
      await this.codeRepo.manager.query(
        `SELECT id, "firstName", "lastName" FROM users WHERE id = ANY($1)`,
        [userIds]
      );
    const names = new Map(rows.map((r) => [r.id, r]));

    return claims.map((c) => ({
      userId: c.claimedByUserId as string,
      firstName: names.get(c.claimedByUserId as string)?.firstName ?? null,
      lastName: names.get(c.claimedByUserId as string)?.lastName ?? null,
      code: c.code,
      claimedAt: (c.claimedAt as Date).toISOString(),
    }));
  }

  // ── Claiming ──────────────────────────────────────────────────────────────

  /**
   * Claims a partnership card for a student: anyone its association is visible to (404 otherwise,
   * as for a card that does not exist), then gated on `membersOnly`.
   */
  async claimCard(cardId: string, userId: string): Promise<PartnershipClaimResult> {
    const card = await this.cardRepo.findOne({ where: { id: cardId, isActive: true } });
    if (!card) throw partnershipNotFound();
    await assertReviewerReachesAssociation(
      this.cardRepo.manager,
      userId,
      card.associationId,
      'partnership claim'
    );
    // Asked AFTER the review cohort's own refusal, which keeps its typed 403: a card whose
    // association the claimant cannot see answers exactly like a card that does not exist.
    // Read grants count, as in the listing: a card a named reader is shown is one they may claim.
    if (!(await associationVisibleTo(this.cardRepo.manager, card.associationId, userId))) {
      this.logger.log(
        `[PARTNERSHIP] claim refused: card=${cardId.slice(0, 8)} - association ` +
          `${card.associationId.slice(0, 8)} is not visible to ${userId.slice(0, 8)}`
      );
      throw partnershipNotFound();
    }

    if (card.membersOnly) {
      const asso = await this.assoRepo.findOne({ where: { id: card.associationId } });
      if (!asso) {
        throw new NotFoundException({
          statusCode: 404,
          code: PARTNERSHIP_ERROR_CODES.ASSOCIATION_NOT_FOUND,
          message: 'Association not found',
        });
      }
      const isCotisant = await this.productsService.isBuyerCotisant(asso, userId);
      this.logger.debug(
        `[PARTNERSHIP] claim gate: card=${cardId.slice(0, 8)} user=${userId.slice(0, 8)} isCotisant=${isCotisant}`
      );
      if (!isCotisant) {
        throw new ForbiddenException({
          statusCode: 403,
          code: PARTNERSHIP_ERROR_CODES.MEMBERS_ONLY,
          message: "This partnership is reserved to the association's cotisants",
        });
      }
    }

    if (card.claimMode === 'shared_code') {
      return { mode: 'shared_code', code: card.sharedCode ?? undefined };
    }
    if (card.claimMode === 'text') {
      return { mode: 'text', staticText: card.staticText ?? undefined };
    }
    return this.claimPoolCode(cardId, userId);
  }

  /**
   * Assigns a student their code for a `code_pool` card, idempotently.
   *
   * 1. If this student already holds a code for this card, return it unchanged - a revisit must
   *    never consume a second one.
   * 2. Otherwise, inside a transaction: lock and take the oldest unclaimed row with
   *    `FOR UPDATE SKIP LOCKED` (so concurrent claimants never block on each other or receive the
   *    same row) and mark it claimed.
   * 3. The partial unique index on `(cardId, claimedByUserId)` (migration 047) is the second,
   *    cheaper guarantee: it catches the narrow race where the SAME user's two concurrent
   *    first-visits both pass step 1 before either commits step 2, each locking a DIFFERENT
   *    unclaimed row - one of the two UPDATEs then violates the index, and on that conflict we
   *    re-read step 1's result rather than erroring, since by then the other request has committed
   *    the row this user should see.
   */
  private async claimPoolCode(cardId: string, userId: string): Promise<PartnershipClaimResult> {
    const existing = await this.findClaimedCode(cardId, userId);
    if (existing) return { mode: 'code_pool', code: existing.code };

    try {
      const code = await this.codeRepo.manager.transaction(async (manager) => {
        const locked: { id: string }[] = await manager.query(
          `SELECT id FROM partnership_codes
           WHERE "cardId" = $1 AND "claimedByUserId" IS NULL
           ORDER BY "createdAt" ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED`,
          [cardId]
        );
        const row = locked[0];
        if (!row) {
          throw new BadRequestException({
            statusCode: 400,
            code: PARTNERSHIP_ERROR_CODES.NO_CODES_LEFT,
            message: 'No codes left for this partnership',
          });
        }

        /**
         * A TUPLE, NOT ROWS - and reading it as rows is what handed a student a code they never saw.
         *
         * TypeORM's Postgres driver answers an UPDATE or a DELETE with `[rows, rowCount]`, and only
         * a SELECT with the rows themselves (`PostgresQueryRunner.query`, its `case "UPDATE"`
         * branch - the SELECT above is correctly shaped for exactly that reason). Indexing `[0]`
         * therefore took the ROWS ARRAY, whose `.code` is `undefined`: the first claim consumed a
         * pool row and answered `{"mode":"code_pool"}` with no code at all, while every revisit was
         * served by `findClaimedCode` - a repository read, correctly shaped - and carried the code.
         * Measured in prod's nginx log as a 20-byte first answer against 39 bytes on each revisit.
         * Destructured rather than indexed so the shape is stated where it is read.
         */
        const [updatedRows]: [{ code: string }[], number] = await manager.query(
          `UPDATE partnership_codes
           SET "claimedByUserId" = $1, "claimedAt" = now()
           WHERE id = $2
           RETURNING code`,
          [userId, row.id]
        );
        const claimed = updatedRows[0];
        // This transaction holds the row's lock, so the UPDATE cannot have missed it. Saying so is
        // what `[0].code` did not: an unexpected shape left here as `undefined` and reached the
        // screen as an empty code panel, which is a defect nobody can report.
        if (!claimed) {
          throw new Error(
            `[PARTNERSHIP] claim UPDATE matched no row: card=${cardId} codeRow=${row.id}`
          );
        }
        return claimed.code;
      });
      this.logger.log(
        `[PARTNERSHIP] claimed: card=${cardId.slice(0, 8)} user=${userId.slice(0, 8)}`
      );
      return { mode: 'code_pool', code };
    } catch (err) {
      if (isUniqueViolation(err)) {
        const afterRace = await this.findClaimedCode(cardId, userId);
        if (afterRace) return { mode: 'code_pool', code: afterRace.code };
      }
      throw err;
    }
  }

  private async findClaimedCode(cardId: string, userId: string): Promise<PartnershipCode | null> {
    return this.codeRepo.findOne({ where: { cardId, claimedByUserId: userId } });
  }
}
