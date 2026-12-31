import { lockEventSlices } from '../spaces/event-slices-lock';
import {
  associationNotFoundBody,
  coorganiserAlreadyBody,
  coorganiserIsOwnerBody,
  eventNotFoundBody,
} from '../common/refusal-codes';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type EntityManager } from 'typeorm';
import { AssociationsService } from '../associations/associations.service';
import {
  eventSlices,
  reopenChangedSlices,
  snapshotEventSpaces,
} from '../associations/event-decisions';
import type {
  CoOrganiserAfterCommit,
  CoOrganiserPort,
  CoOrganiserSyncRequest,
} from '../associations/co-organisers.port';
import { coOrganiserCapRefusal, MAX_CO_ORGANISERS } from '../associations/co-organiser-cap';
import { partnerOrganiserOnlyRefusal, type EventWriteSide } from '../associations/event-write-side';
import { AssociationCalendarEventCoOwner } from '../associations/entities/association-calendar-event-co-owner.entity';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { PostNotificationsService } from '../posts/post-notifications.service';
import {
  ProposalsService,
  type AfterCommit,
  type AssociationProposal,
  type ProposalKindHandler,
} from '../proposals/proposals.service';

/** The state of one co-organiser of an event, as the event form draws it. */
export type CoOrganiserStatus = 'accepted' | 'pending' | 'refused';

/** One co-organiser of an event, with its state - what `GET .../co-organisers` returns. */
export interface CoOrganiserView {
  associationId: string;
  name: string;
  slug: string;
  color: string | null;
  logoUrl: string | null;
  status: CoOrganiserStatus;
  /** The proposal behind the state; null for an accepted row with none (should not exist after 074). */
  proposalId: string | null;
}

/** The columns of an event this service decides on. */
interface EventRow {
  id: string;
  associationId: string;
  title: string;
  status: string;
}

/**
 * EVENT CO-ORGANISATION BY PROPOSAL (D39, decided by the user on 2026-10-04).
 *
 * Naming another association as co-organiser ASKS it: a `coorganise` proposal (subject = the event)
 * on the generic proposals of migration 073. Until its publishers (`POST_AS_ASSO`, the repost rule,
 * no new grant) accept, it has NO right on the event and the event does not appear to its audience;
 * accepting writes its `association_calendar_event_co_owners` row, and that row is what both the
 * rights (`findCalendarEventForAssociation`) and the reach (`eventVisibleToUserSql`) read. No
 * expiry; the organiser withdraws a pending one; a refusal is recorded and stands; an accepted one
 * may leave, or be removed by the organiser, and the event's audience is recomputed without it on
 * the next read - the event itself stays with its organiser.
 *
 * Sender flag: `PROPOSE_EVENT` in the organiser, the right that writes its events.
 */
@Injectable()
export class CoorganisationService implements OnModuleInit, ProposalKindHandler, CoOrganiserPort {
  private readonly logger = new Logger(CoorganisationService.name);
  readonly kind = 'coorganise' as const;
  readonly senderFlag = AssociationPermissionFlag.PROPOSE_EVENT;
  readonly acceptorFlag = AssociationPermissionFlag.POST_AS_ASSO;

  constructor(
    @InjectRepository(AssociationCalendarEventCoOwner)
    private readonly coOwnerRepo: Repository<AssociationCalendarEventCoOwner>,
    private readonly associations: AssociationsService,
    private readonly notifications: PostNotificationsService,
    private readonly proposals: ProposalsService
  ) {}

  onModuleInit(): void {
    this.proposals.register(this);
    this.associations.registerCoOrganisers(this);
  }

  // ── The event form's list ──────────────────────────────────────────────────────────────────────

  /**
   * Every co-organiser of `eventId` with its state: accepted (a row), pending or refused (a
   * proposal). A withdrawn proposal is history and is not shown. Oldest first.
   */
  async listStates(eventId: string, manager?: EntityManager): Promise<CoOrganiserView[]> {
    const rows: (Omit<CoOrganiserView, 'status'> & { status: string })[] = await (
      manager ?? this.coOwnerRepo.manager
    ).query(
      `SELECT a.id AS "associationId", a.name, a.slug, a.color, a."logoUrl",
              'accepted'::text AS status, p.id AS "proposalId", 0 AS rank
         FROM association_calendar_event_co_owners co
         JOIN associations a ON a.id = co.association_id
         LEFT JOIN proposals p ON p.kind = 'coorganise' AND p."subjectId" = co.event_id
              AND p."toAssociationId" = co.association_id AND p.status = 'accepted'
        WHERE co.event_id = $1
       UNION ALL
       SELECT a.id, a.name, a.slug, a.color, a."logoUrl", p.status::text, p.id, 1
         FROM proposals p
         JOIN associations a ON a.id = p."toAssociationId"
        WHERE p.kind = 'coorganise' AND p."subjectId" = $1 AND p.status IN ('pending', 'refused')
        ORDER BY rank, name`,
      [eventId]
    );
    return rows.map((r) => ({
      associationId: r.associationId,
      name: r.name,
      slug: r.slug,
      color: r.color ?? null,
      logoUrl: r.logoUrl ?? null,
      status: r.status as CoOrganiserStatus,
      proposalId: r.proposalId ?? null,
    }));
  }

  /**
   * The states of `eventId`'s co-organisers for a caller who may WRITE the event through
   * `associationId` (the same rule as editing it: organiser, accepted co-organiser, BDE governing
   * it, global admin). 404 when the event is not reachable through that association.
   */
  async listStatesFor(
    associationId: string,
    eventId: string,
    actorId: string,
    isGlobalAdmin: boolean
  ): Promise<CoOrganiserView[]> {
    const tier = await this.associations.assertMayRegulateEvent(
      actorId,
      isGlobalAdmin,
      associationId,
      eventId
    );
    const ev = await this.associations.findCalendarEventForAssociation(
      eventId,
      associationId,
      tier.isGlobalAdmin || tier.isBde
    );
    if (!ev) throw new NotFoundException(eventNotFoundBody());
    return this.listStates(eventId);
  }

  /**
   * The side the caller writes event `eventId` from through `associationId` (E2): the event form
   * hides the date and the partner list from a `partner`, and this is what it reads - the server's
   * own answer, from the same rule the write enforces, never a guess from the ids on the client.
   * 404 when the event is not reachable through that association, like `listStatesFor`.
   */
  async writeSideFor(
    associationId: string,
    eventId: string,
    actorId: string,
    isGlobalAdmin: boolean
  ): Promise<{ side: EventWriteSide }> {
    const tier = await this.associations.assertMayRegulateEvent(
      actorId,
      isGlobalAdmin,
      associationId,
      eventId
    );
    const ev = await this.associations.findCalendarEventForAssociation(
      eventId,
      associationId,
      tier.isGlobalAdmin || tier.isBde
    );
    if (!ev) throw new NotFoundException(eventNotFoundBody());
    return { side: tier.side };
  }

  /**
   * THE FORM'S LIST, TURNED INTO PROPOSALS (`CoOrganiserPort`). Computed against the current state,
   * so a form resubmitted unchanged changes nothing:
   * - a name neither accepted, pending nor refused is PROPOSED;
   * - a refused one is NOT proposed again (the refusal stands; logged);
   * - a pending one left out is WITHDRAWN;
   * - an accepted one left out is ENDED: its row (rights, reach) goes, its proposal is moved to
   *   `withdrawn` so the pair may be asked again later.
   * A caller writing through a CO-ORGANISER association may only remove that association itself
   * (leave); anything else is a 403 BEFORE any write.
   *
   * It runs on the CALLER'S connection (`manager`): the endings and the k proposals are written in
   * that transaction, so a refusal or a failure at the k-th leaves none of them (and, in the event
   * edit or creation, none of the event's own writes either). The proposals are announced by the
   * returned function, which the caller runs AFTER its commit - a rolled-back write tells nobody.
   */
  async sync(
    request: CoOrganiserSyncRequest,
    manager: EntityManager
  ): Promise<CoOrganiserAfterCommit> {
    const { eventId, actorId } = request;
    const { toPropose, toEnd, refusedAgain } = await this.plan(request, manager);
    // Logged HERE and not in plan(): the form save runs check() and then sync(), and the same
    // decision must not be written twice.
    this.logger.debug(
      `[COORG] sync ${eventId.slice(0, 8)} by ${actorId.slice(0, 8)} (organiserSide=${request.organiserSide}): ` +
        `propose=${toPropose.length} end=${toEnd.length} refusedAgain=${refusedAgain.length}`
    );
    if (refusedAgain.length > 0) {
      this.logger.log(
        `[COORG] ${eventId.slice(0, 8)}: ${refusedAgain.length} refused co-organiser(s) not asked again`
      );
    }
    for (const state of toEnd) {
      await this.end(manager, eventId, state, actorId);
    }
    const announcements: AfterCommit[] = [];
    for (const toAssociationId of toPropose) {
      // The event write check already established that the actor speaks for the organiser.
      const { announce } = await this.proposals.proposeWithin(
        manager,
        this.kind,
        eventId,
        toAssociationId,
        actorId
      );
      announcements.push(announce);
    }
    return async () => {
      for (const announce of announcements) await announce();
    };
  }

  /** `CoOrganiserPort.check`: every refusal of `sync`, none of its writes. */
  async check(request: CoOrganiserSyncRequest, manager?: EntityManager): Promise<void> {
    await this.plan(request, manager);
  }

  /**
   * What `sync` would do, and every refusal it would give - READ-ONLY. One implementation for
   * `check` and `sync`, so the pre-write check and the write cannot disagree.
   */
  private async plan(
    request: CoOrganiserSyncRequest,
    manager?: EntityManager
  ): Promise<{ toPropose: string[]; toEnd: CoOrganiserView[]; refusedAgain: string[] }> {
    const { eventId, organiserId, actorId } = request;
    const states = await this.listStates(eventId, manager);
    const byId = new Map(states.map((s) => [s.associationId, s]));
    const desired = new Set(request.desiredIds.filter((id) => id && id !== organiserId));
    const toPropose = [...desired].filter((id) => !byId.has(id));
    const refusedAgain = [...desired].filter((id) => byId.get(id)?.status === 'refused');
    const toEnd = states.filter((s) => s.status !== 'refused' && !desired.has(s.associationId));
    // THE CAP (2026-10-10): accepted + pending after this save, a refused one holding nothing. Only
    // an ADDITION is refused, so an event already over the cap may still be edited and shrunk
    // (none exists on prod, measured 2026-10-10; the rule is cheap and never destroys).
    if (toPropose.length > 0) {
      const held = [...desired].filter((id) => byId.get(id)?.status !== 'refused').length;
      if (held > MAX_CO_ORGANISERS) {
        this.logger.warn(
          `[COORG] ${eventId.slice(0, 8)}: ${held} co-organisers asked, cap ${MAX_CO_ORGANISERS}`
        );
        throw coOrganiserCapRefusal(held);
      }
    }
    if (!request.organiserSide) {
      const onlyLeaving =
        toPropose.length === 0 && toEnd.every((s) => s.associationId === request.viaAssociationId);
      if (!onlyLeaving) {
        this.logger.debug(
          `[COORG] ${actorId.slice(0, 8)} via co-organiser ${request.viaAssociationId.slice(0, 8)} may only leave`
        );
        throw partnerOrganiserOnlyRefusal('coOwnerIds');
      }
    }
    return { toPropose, toEnd, refusedAgain };
  }

  /** Withdraws a pending co-organiser, or ends an accepted one, inside `manager`'s transaction. */
  private async end(
    manager: EntityManager,
    eventId: string,
    state: CoOrganiserView,
    actorId: string
  ): Promise<void> {
    if (state.status === 'pending') {
      await this.proposals.withdrawBySubject(
        manager,
        this.kind,
        eventId,
        state.associationId,
        'pending',
        actorId
      );
      return;
    }
    await manager.query(
      `DELETE FROM association_calendar_event_co_owners WHERE event_id = $1 AND association_id = $2`,
      [eventId, state.associationId]
    );
    const ended = await this.proposals.withdrawBySubject(
      manager,
      this.kind,
      eventId,
      state.associationId,
      'accepted',
      actorId
    );
    if (!ended) {
      // Every row has a proposal after migration 074; one without means a row written by a path
      // that skipped the proposal, and that is what this line accuses.
      this.logger.warn(
        `[COORG] co-owner ${state.associationId} of ${eventId} ended with no accepted proposal behind it`
      );
    }
    this.logger.log(
      `[COORG] ${state.associationId.slice(0, 8)} no longer co-organises ${eventId.slice(0, 8)} (by ${actorId.slice(0, 8)})`
    );
  }

  // ── The `coorganise` proposal kind ─────────────────────────────────────────────────────────────

  async resolveSender(
    eventId: string,
    toAssociationId: string,
    manager?: EntityManager
  ): Promise<string> {
    const db = manager ?? this.coOwnerRepo.manager;
    const ev = await this.loadEvent(eventId, manager);
    if (!ev) {
      this.logger.debug(`[COORG] ${eventId.slice(0, 8)} refused: no such event`);
      throw new NotFoundException(eventNotFoundBody());
    }
    if (ev.associationId === toAssociationId) {
      throw new BadRequestException(coorganiserIsOwnerBody());
    }
    const target: unknown[] = await db.query(`SELECT 1 FROM associations WHERE id = $1`, [
      toAssociationId,
    ]);
    if (target.length === 0) throw new NotFoundException(associationNotFoundBody());
    const existing: unknown[] = await db.query(
      `SELECT 1 FROM association_calendar_event_co_owners WHERE event_id = $1 AND association_id = $2`,
      [eventId, toAssociationId]
    );
    if (existing.length > 0) {
      throw new ConflictException(coorganiserAlreadyBody());
    }
    return ev.associationId;
  }

  /**
   * The event row, `FOR NO KEY UPDATE`, taken by every decision on a `coorganise` proposal AFTER its
   * associations and BEFORE the proposal itself: the order of an event edit (`withEventLock`), so an
   * acceptance - which may return a validated event to pending - is serialised with an edit, a
   * validation and a rejection of the same event instead of racing their status columns.
   */
  /** The event-slices lock, the FIRST statement of every decision on a `coorganise` proposal (`ProposalsService.lockInOrder`). */
  async lockFirst(manager: EntityManager): Promise<void> {
    await lockEventSlices(manager);
  }

  async lockSubject(manager: EntityManager, eventId: string): Promise<void> {
    await manager.query(
      `SELECT id FROM association_calendar_events WHERE id = $1 FOR NO KEY UPDATE`,
      [eventId]
    );
  }

  async apply(
    manager: EntityManager,
    proposal: AssociationProposal,
    actorId: string
  ): Promise<AfterCommit> {
    const ev = await this.loadEvent(proposal.subjectId, manager);
    if (!ev) {
      // The trigger of 074 removes the proposals of a deleted event, so this is a race lost to a
      // deletion; the acceptance rolls back with the transaction.
      throw new NotFoundException(eventNotFoundBody());
    }
    // The event's spaces BEFORE the partner row, to re-ask exactly the governors the union moves.
    const before = await snapshotEventSpaces(manager, ev.id);
    const inserted: unknown[] = await manager.query(
      `INSERT INTO association_calendar_event_co_owners (id, event_id, association_id)
         VALUES (gen_random_uuid(), $1, $2) ON CONFLICT (event_id, association_id) DO NOTHING
         RETURNING id`,
      [ev.id, proposal.toAssociationId]
    );
    this.logger.log(
      `[COORG] ${proposal.toAssociationId.slice(0, 8)} now co-organises ${ev.id.slice(0, 8)} (accepted by ${actorId.slice(0, 8)})`
    );
    if (inserted.length === 0) return () => Promise.resolve();
    // WP-E (reform 4.2, 5.2; closes P13): the acceptance WIDENS the event's spaces (the union), and
    // nobody validated the new part. Only the governors whose SET of spaces in the event changed are
    // asked again - a governor newly reached has no decision, so it is pending by construction; the
    // others stand - in THIS transaction: the partner row and the re-opening commit together or not at
    // all. (WP-Q2's whole-event demotion is gone.)
    const { changed, removed } = await reopenChangedSlices(
      manager,
      ev.id,
      before,
      'coorganiser_joined'
    );
    const waiting = (await eventSlices(manager, ev.id)).some(
      (slice) => slice.verdict === 'pending'
    );
    if (ev.status === 'pending') {
      // Nothing was decided yet, so nothing went back to the queue. The event still changed under its
      // organiser's feet (a new party holds a right on it): say who joined, after the commit.
      return () => this.associations.announceCoorganiserAccepted(ev, actorId);
    }
    if (changed.length === 0 || !waiting) {
      // The partner's spaces were all already reached (or already decided): no slice was re-asked, so
      // the reopening's notice is not owed; the parties still learn who joined. A rejected event is the
      // organiser's closed matter - logged, not announced.
      this.logger.debug(
        `[COORG] ${ev.id.slice(0, 8)} is ${ev.status}: no slice moved by the acceptance of ${proposal.toAssociationId.slice(0, 8)}`
      );
      return ev.status === 'validated'
        ? () => this.associations.announceCoorganiserAccepted(ev, actorId)
        : () => Promise.resolve();
    }
    this.logger.log(
      `[COORG] ${ev.id.slice(0, 8)}: a partner (${proposal.toAssociationId.slice(0, 8)}) joined it, ${changed.length} slice(s) re-asked (${removed.length} decision(s) dropped)`
    );
    // AFTER COMMIT, through the one announcement every return to the queue shares.
    return () => this.associations.announceEventReopened(ev, 'coorganiser_joined', actorId);
  }

  async announce(proposal: AssociationProposal, acceptorIds: string[]): Promise<void> {
    const [from, ev] = await Promise.all([
      this.loadAssociation(proposal.fromAssociationId),
      this.loadEvent(proposal.subjectId),
    ]);
    if (!from || !ev) {
      this.logger.warn(
        `[COORG] proposal ${proposal.id} cannot be announced: association or event gone`
      );
      return;
    }
    // `postId` CARRIES THE RECEIVING ASSOCIATION, as `repost_proposed` does: the acceptor opens its
    // queue, and a pending co-organisation gives them nothing to open on the agenda yet.
    const count = await this.notifications.createNotifications({
      recipientIds: acceptorIds,
      type: 'coorganise_proposed',
      postId: proposal.toAssociationId,
      actorId: proposal.proposedBy,
      actorName: from.name,
      associationId: from.id,
      associationLogoUrl: from.logoUrl,
      associationLogoMediaId: from.logoMediaId,
      text: ev.title,
      // The tap opens the receiving association's queue, not the feed.
      pushData: { queueAssociationId: proposal.toAssociationId },
    });
    this.logger.log(`[COORG] proposal ${proposal.id.slice(0, 8)} announced to ${count}`);
  }

  async describe(eventIds: string[]): Promise<Map<string, Record<string, unknown>>> {
    if (eventIds.length === 0) return new Map();
    const rows: {
      id: string;
      title: string;
      startsAt: Date;
      endsAt: Date | null;
      associationName: string | null;
    }[] = await this.coOwnerRepo.manager.query(
      `SELECT e.id, e.title, e."startsAt", e."endsAt", a.name AS "associationName"
         FROM association_calendar_events e LEFT JOIN associations a ON a.id = e."associationId"
        WHERE e.id = ANY($1::uuid[])`,
      [eventIds]
    );
    return new Map(
      rows.map((r) => [
        r.id,
        {
          title: r.title,
          startsAt: r.startsAt,
          endsAt: r.endsAt,
          associationName: r.associationName,
        },
      ])
    );
  }

  // ── Reads ──────────────────────────────────────────────────────────────────────────────────────

  private async loadEvent(eventId: string, manager?: EntityManager): Promise<EventRow | null> {
    const rows: EventRow[] = await (manager ?? this.coOwnerRepo.manager).query(
      `SELECT id, "associationId", title, status FROM association_calendar_events WHERE id = $1`,
      [eventId]
    );
    return rows[0] ?? null;
  }

  private async loadAssociation(id: string) {
    const rows: { id: string; name: string; logoUrl: string | null; logoMediaId: string | null }[] =
      await this.coOwnerRepo.manager.query(
        `SELECT id, name, "logoUrl", "logoMediaId" FROM associations WHERE id = $1`,
        [id]
      );
    return rows[0] ?? null;
  }
}
