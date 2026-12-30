import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import {
  CHANNEL_NOT_FOUND,
  NOT_A_COMMUNITY_MEMBER,
  communityRefusal,
  permissionMissingRefusal,
} from './community-refusals';
import { channelIsListedFor, rolesGrantManageWorkspace } from './channel.service';
import type { SealedStateRecordView, SealedStateTombstoneView } from './sealed-state.service';
import type {
  ConfirmSealedStateRecordDto,
  PutSealedStateRecordDto,
} from './dto/sealed-state-write.dto';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { Channel } from './entities/channel.entity';
import { SealedStateRecord, type SealedStateKind } from './entities/sealed-state-record.entity';
import { Workspace } from './entities/workspace.entity';
import { CHANNEL_PERMISSIONS, roleGrantsChannelManagement } from './permissions';
import { RedisService } from '../common/redis';
import { announceStateRecordWritten } from './sealed-state-audience';

/** The most a writer may raise a record's counter in one write: a bound on burning the uint32 range. */
export const SEALED_STATE_MAX_COUNTER_STEP = 1000;

/** A `pending` row nobody confirmed within this many days is abandoned and swept. */
export const SEALED_STATE_PENDING_MAX_AGE_DAYS = 7;

/**
 * An erased minter's record is ERASED (turned into a counter-only tombstone) this many days after
 * the erasure, unless a present permission holder re-sealed it first. The tombstone keeps the
 * counter and nothing else, so the record's counter floor never resets: every device that noted a
 * higher counter refuses an "older" record, so a restart from 1 would be the deadlock the design
 * rejected. A tombstone with no live row stays (at most one per record, a few bytes, no id and no
 * content) until a new record is confirmed over it or its community or salon is deleted.
 */
export const SEALED_STATE_ERASED_MINTER_DAYS = 30;

/** Stable `code`s of the writer's refusals (additive, never renamed). */
export const SEALED_STATE_WRITER_OFF = 'sealed_state_writer_off';
export const SEALED_STATE_COUNTER_STALE = 'sealed_state_counter_stale';
export const SEALED_STATE_COUNTER_JUMP = 'sealed_state_counter_jump';
export const SEALED_STATE_NOT_PENDING = 'sealed_state_not_pending';
export const SEALED_STATE_PLAIN_MOVED = 'sealed_state_plain_moved';
export const SEALED_STATE_BAD_REQUEST = 'sealed_state_bad_request';
/** A PUT refused because a pending row at a NEWER plaintext revision holds the scope (two renames raced). */
export const SEALED_STATE_SUPERSEDED_PENDING = 'sealed_state_superseded_pending';
/** A `mirrored` record refused because an `authored` one (current or pending) holds the scope. */
export const SEALED_STATE_MIRRORED_OVER_AUTHORED = 'sealed_state_mirrored_over_authored';

const NONCE_BYTES = 12;
const SIGNATURE_BYTES = 64;
const CIPHERTEXT_MAX_BYTES = 4096;
const COUNTER_MAX = 4294967295;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * THE DEPLOY LOCK OF THE SEALED STATE WRITER: `SEALED_STATE_WRITER_ENABLED=true`, and nothing else,
 * opens it. Read on every call so a test can flip it. Off, the PUT and the confirm answer 503 and
 * the list says `writerEnabled: false`, so no client ever learns by failing. The readers (E1a) are
 * not behind it. It is turned on only once `minClientVersion` carries E1a, on dev first
 * (docs/wiki/decisions/2026-12-20/).
 */
export function isSealedStateWriterEnabled(): boolean {
  return process.env.SEALED_STATE_WRITER_ENABLED === 'true';
}

/** What a writer may do under the rule of the plaintext write it mirrors. */
export interface PlainRevs {
  community: number;
  roles: number;
  salons: Record<string, number>;
}

/**
 * The SQL of the plaintext revision a PUT compares an authored record against (a scalar subquery on
 * the same parameters as the insert: `$1` the community, `$2` the salon). A scope that is gone reads
 * 0, which no record is behind.
 */
function plainRevSql(kind: SealedStateKind): string {
  if (kind === 'salon') {
    return `COALESCE((SELECT "plainRev" FROM channels WHERE "id" = $2::uuid), 0)`;
  }
  const column = kind === 'community' ? 'plainRevState' : 'plainRevRoles';
  return `COALESCE((SELECT "${column}" FROM channel_workspaces WHERE "id" = $1::uuid), 0)`;
}

/**
 * The write path of the sealed community state (sealed-names, slice E1b): the PUT of a `pending`
 * record, and the confirm that promotes it. See `docs/wiki/protocols/sealed-names-slice-e1-protocol.md`,
 * section 5.
 *
 * THE PERMISSION IS ENFORCED HERE, never at read time: `workspace.manage` for the community's and
 * the roles' records, `channel.manage` for a salon's (no need to have joined the salon, as the
 * plaintext rename). The body never names the minter: the row's `minterUserId` is the caller.
 */
@Injectable()
export class SealedStateWriterService {
  private readonly logger = new Logger(SealedStateWriterService.name);

  constructor(
    @InjectRepository(SealedStateRecord) private readonly records: Repository<SealedStateRecord>,
    private readonly redis: RedisService
  ) {}

  /**
   * Stores `dto` as the `pending` record of its scope. ONE conditional statement: the counter must
   * be above the current row's (and at most {@link SEALED_STATE_MAX_COUNTER_STEP} above), and an
   * existing `pending` row (another session's, or this session's own replay) is REPLACED - it was
   * never served, so nothing a reader holds is taken.
   */
  async put(workspaceId: string, userId: string, dto: PutSealedStateRecordDto) {
    const caller = userId.trim().toLowerCase();
    this.logger.debug(
      `[STATE] put workspace=${workspaceId.slice(0, 8)} kind=${dto?.kind} counter=${dto?.counter} user=${caller.slice(0, 8)}`
    );
    this.requireSwitch('put');
    const body = this.parsePut(dto);
    await this.requireWriter(this.records.manager, workspaceId, caller, body.kind, body.channelId);

    const shape =
      body.kind === 'salon'
        ? {
            scope: `"channelId" = $2::uuid AND "kind" = 'salon'`,
            conflict: `ON CONFLICT ("channelId", "status") WHERE "kind" = 'salon'`,
          }
        : {
            scope: `"workspaceId" = $1::uuid AND "kind" = $3::text AND "channelId" IS NULL`,
            conflict: `ON CONFLICT ("workspaceId", "kind", "status") WHERE "channelId" IS NULL`,
          };
    // THE FLOOR is the highest counter ever served for the record: the current row's, or the
    // tombstone an erasure left (never reset to 0 by the sweep).
    const current = `(SELECT MAX("counter") FROM sealed_state_records WHERE ${shape.scope} AND "status" IN ('current', 'erased'))`;
    // A `mirrored` record (the heal's: the server's plaintext re-sealed by a holder) never takes the
    // place of an `authored` one that is CURRENT against the plaintext, or PENDING (a deliberate
    // write in flight): it would bring an older name back at E3. An authored CURRENT record whose
    // `basedOnPlainRev` is BEHIND the scope's plaintext revision (an old client or a stale tab
    // renamed the plaintext after it) no longer says what the community is called, and may be
    // re-sealed by the heal (owner, 2026-12-30). Decided in the SAME statement, twice: the NOT EXISTS
    // below refuses it against what the statement's snapshot sees, and the guard of the DO UPDATE
    // refuses it against a PENDING authored row inserted and committed while this one waited on the
    // unique index (READ COMMITTED: the NOT EXISTS cannot see an uncommitted insert, the conflict
    // re-reads the row once it commits). A pending row also never goes BACKWARDS in plaintext
    // revision: two administrators renaming at once, the one that sealed the older revision cannot
    // replace the pending row of the newer one.
    const authoredHolding = `SELECT 1 FROM sealed_state_records WHERE ${shape.scope} AND "originHint" = 'authored' AND ("status" = 'pending' OR ("status" = 'current' AND "basedOnPlainRev" >= ${plainRevSql(body.kind)}))`;
    const rows: { id: string }[] = await this.records.manager.query(
      `INSERT INTO sealed_state_records
         ("kind", "workspaceId", "channelId", "counter", "sessionId", "minterUserId",
          "basedOnPlainRev", "originHint", "nonce", "ciphertext", "signature", "status", "updatedAt")
       SELECT $3::text, $1::uuid, $2::uuid, $4::bigint, $5::text, $6::text, $7::bigint, $8::text,
              $9::bytea, $10::bytea, $11::bytea, 'pending', now()
        WHERE $4::bigint > COALESCE(${current}, 0)
          AND $4::bigint <= COALESCE(${current}, 0) + ${SEALED_STATE_MAX_COUNTER_STEP}
          AND ($8::text <> 'mirrored' OR NOT EXISTS (${authoredHolding}))
       ${shape.conflict}
       DO UPDATE SET "counter" = EXCLUDED."counter", "sessionId" = EXCLUDED."sessionId",
         "minterUserId" = EXCLUDED."minterUserId", "basedOnPlainRev" = EXCLUDED."basedOnPlainRev",
         "originHint" = EXCLUDED."originHint", "nonce" = EXCLUDED."nonce",
         "ciphertext" = EXCLUDED."ciphertext", "signature" = EXCLUDED."signature",
         "minterErasedAt" = NULL, "updatedAt" = now()
       WHERE NOT (EXCLUDED."originHint" = 'mirrored' AND sealed_state_records."originHint" = 'authored')
         AND EXCLUDED."basedOnPlainRev" >= sealed_state_records."basedOnPlainRev"
       RETURNING "id"`,
      [
        workspaceId,
        body.channelId,
        body.kind,
        body.counter,
        body.sessionId,
        caller,
        body.basedOnPlainRev,
        body.originHint,
        body.nonce,
        body.ciphertext,
        body.signature,
      ]
    );
    if (rows.length === 0) {
      if (body.originHint === 'mirrored' && (await this.authoredHolds(workspaceId, body))) {
        this.logger.warn(
          `[STATE] put REFUSED mirrored over authored workspace=${workspaceId.slice(0, 8)} kind=${body.kind} counter=${body.counter}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: SEALED_STATE_MIRRORED_OVER_AUTHORED,
          message: 'An authored record holds this scope: a mirrored one never replaces it.',
        });
      }
      if (await this.newerPendingHolds(workspaceId, body)) {
        this.logger.warn(
          `[STATE] put SUPERSEDED by a newer pending revision workspace=${workspaceId.slice(0, 8)} kind=${body.kind} based=${body.basedOnPlainRev}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: SEALED_STATE_SUPERSEDED_PENDING,
          message: 'A pending record sealed against a newer plaintext revision holds this scope.',
        });
      }
      const currentCounter = await this.floorCounter(
        this.records.manager,
        workspaceId,
        body.kind,
        body.channelId
      );
      const jump = body.counter > currentCounter;
      this.logger.warn(
        `[STATE] put REFUSED ${jump ? 'jump' : 'stale'} workspace=${workspaceId.slice(0, 8)} kind=${body.kind} counter=${body.counter} current=${currentCounter}`
      );
      throw new ConflictException({
        statusCode: 409,
        code: jump ? SEALED_STATE_COUNTER_JUMP : SEALED_STATE_COUNTER_STALE,
        message: jump
          ? `The counter is more than ${SEALED_STATE_MAX_COUNTER_STEP} above the current one.`
          : 'The counter is not above the current one.',
        currentCounter,
      });
    }
    this.logger.log(
      `[STATE] pending kind=${body.kind} workspace=${workspaceId.slice(0, 8)} counter=${body.counter} session=${body.sessionId.slice(0, 8)} by=${caller.slice(0, 8)}`
    );
    return {
      id: rows[0].id,
      kind: body.kind,
      counter: body.counter,
      sessionId: body.sessionId,
      status: 'pending' as const,
    };
  }

  /**
   * Promotes the caller's `pending` record of `sessionId` to `current` and deletes the previous
   * current row, in ONE transaction. It RE-CHECKS everything the PUT checked and may have moved
   * since: the permission, the salon access, and that the plaintext revision did not pass the
   * record's `basedOnPlainRev`. A lost response is a win: when the row is no longer pending, the 409
   * names the current row's `sessionId`, and a writer whose own session it is goes on.
   */
  async confirm(workspaceId: string, userId: string, dto: ConfirmSealedStateRecordDto) {
    const caller = userId.trim().toLowerCase();
    this.logger.debug(
      `[STATE] confirm workspace=${workspaceId.slice(0, 8)} kind=${dto?.kind} user=${caller.slice(0, 8)}`
    );
    this.requireSwitch('confirm');
    const kind = this.parseKind(dto?.kind);
    const channelId = this.parseScope(kind, dto?.channelId);
    const sessionId = this.parseSessionId(dto?.sessionId);

    const result = await this.records.manager.transaction(async (em) => {
      await this.requireWriter(em, workspaceId, caller, kind, channelId);
      // LOCK ORDER, the one of the whole feature: the PLAINTEXT row (the workspace or the salon) FOR
      // SHARE first, the sealed_state_records rows after. An account erasure updates the workspace row
      // and then stamps the records, and a community or salon deletion locks the plaintext rows before
      // deleting the records: the reverse order here was a 40P01 cycle.
      const plainRev = await this.plainRevOf(em, workspaceId, kind, channelId);
      if (plainRev === null) {
        throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Record scope is gone'));
      }
      const rows = await em.getRepository(SealedStateRecord).find({
        where:
          kind === 'salon'
            ? { workspaceId, kind, channelId: channelId! }
            : { workspaceId, kind, channelId: IsNull() },
        lock: { mode: 'pessimistic_write' },
      });
      const pending = rows.find((r) => r.status === 'pending');
      const current = rows.find((r) => r.status === 'current');
      const tombstone = rows.find((r) => r.status === 'erased');
      if (!pending || pending.sessionId !== sessionId) {
        this.logger.warn(
          `[STATE] confirm REFUSED not pending workspace=${workspaceId.slice(0, 8)} kind=${kind} session=${sessionId.slice(0, 8)} pending=${pending ? 'other' : 'none'}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: SEALED_STATE_NOT_PENDING,
          message: 'That session is not the pending record.',
          currentSessionId: current?.sessionId ?? null,
        });
      }
      if (pending.minterUserId !== caller) {
        this.logger.warn(
          `[STATE] confirm REFUSED another writer's pending row workspace=${workspaceId.slice(0, 8)} kind=${kind}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: SEALED_STATE_NOT_PENDING,
          message: 'That pending record is not the caller own.',
          currentSessionId: current?.sessionId ?? null,
        });
      }
      const floor = Math.max(Number(current?.counter ?? 0), Number(tombstone?.counter ?? 0));
      if (floor >= Number(pending.counter)) {
        // Another writer's record was promoted between this PUT's check and its insert: this
        // pending row can never be served, so it is dropped here (the refusal is thrown after the
        // commit, which would otherwise roll the delete back).
        await em.getRepository(SealedStateRecord).delete({ id: pending.id });
        return { staleAgainst: floor, pendingCounter: Number(pending.counter) };
      }
      if (
        pending.originHint === 'mirrored' &&
        current?.originHint === 'authored' &&
        Number(current.basedOnPlainRev) >= plainRev
      ) {
        // Defence in depth: the PUT refuses it, and an authored record promoted since (or one the
        // plaintext has not passed) must win. An authored record BEHIND the plaintext may be replaced.
        this.logger.warn(
          `[STATE] confirm REFUSED mirrored over authored workspace=${workspaceId.slice(0, 8)} kind=${kind}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: SEALED_STATE_MIRRORED_OVER_AUTHORED,
          message: 'An authored record holds this scope: a mirrored one never replaces it.',
        });
      }
      if (plainRev > Number(pending.basedOnPlainRev)) {
        this.logger.warn(
          `[STATE] confirm REFUSED plaintext moved workspace=${workspaceId.slice(0, 8)} kind=${kind} based=${pending.basedOnPlainRev} now=${plainRev}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: SEALED_STATE_PLAIN_MOVED,
          message: 'The plaintext changed since this record was sealed.',
          plainRev,
        });
      }
      const repo = em.getRepository(SealedStateRecord);
      if (current) await repo.delete({ id: current.id });
      if (tombstone) await repo.delete({ id: tombstone.id });
      await repo.update({ id: pending.id }, { status: 'current' });
      this.logger.log(
        `[STATE] current kind=${kind} workspace=${workspaceId.slice(0, 8)} counter=${pending.counter} replaced=${current ? current.counter : 'none'}`
      );
      return {
        counter: Number(pending.counter),
        sessionId: pending.sessionId,
        status: 'current' as const,
      };
    });
    if ('staleAgainst' in result) {
      this.logger.warn(
        `[STATE] confirm REFUSED stale workspace=${workspaceId.slice(0, 8)} kind=${kind} pending=${result.pendingCounter} current=${result.staleAgainst}`
      );
      throw new ConflictException({
        statusCode: 409,
        code: SEALED_STATE_COUNTER_STALE,
        message: 'The counter is not above the current one.',
        currentCounter: result.staleAgainst,
      });
    }
    // THE RECORD WRITE IS THE TRIGGER of a peer's re-read (sealed-names E2): a rename's own event is
    // published before its record exists, so this announces the record, after the commit that made
    // it servable. Ids only, to the audience it is served to; never fails the confirm.
    await announceStateRecordWritten(
      this.logger,
      this.redis,
      this.records.manager,
      workspaceId,
      kind,
      channelId
    );
    return result;
  }

  /**
   * The plaintext revisions a writer seals against: the community's and the roles', and each
   * salon LISTED to the caller (the same rule as the list of records).
   */
  async plainRevsFor(workspaceId: string, userId: string, em?: EntityManager): Promise<PlainRevs> {
    const listed = await this.listedTo(workspaceId, userId, em);
    if (!listed) return { community: 0, roles: 0, salons: {} };
    const out: Record<string, number> = {};
    for (const salon of listed.salons) out[salon.id] = Number(salon.plainRev ?? 0);
    return {
      community: Number(listed.ws.plainRevState ?? 0),
      roles: Number(listed.ws.plainRevRoles ?? 0),
      salons: out,
    };
  }

  /**
   * The caller's OWN `pending` records in a community (a client's termination proof: a write it
   * started and has not confirmed). Only rows the caller minted, no ciphertext, and a salon's row
   * only while the salon is still listed to the caller (the same rule as the list of records).
   */
  async myPendingFor(
    workspaceId: string,
    userId: string,
    em?: EntityManager
  ): Promise<{ kind: string; channelId: string | null; counter: number; sessionId: string }[]> {
    const caller = userId.trim().toLowerCase();
    const listed = await this.listedTo(workspaceId, caller, em);
    if (!listed) {
      this.logger.debug(
        `[STATE] myPending: no community access workspace=${workspaceId.slice(0, 8)}`
      );
      return [];
    }
    const salonIds = new Set(listed.salons.map((s) => s.id));
    const mine = await (em ? em.getRepository(SealedStateRecord) : this.records).find({
      where: { workspaceId, minterUserId: caller, status: 'pending' },
      order: { kind: 'ASC', counter: 'ASC' },
    });
    return mine
      .filter((r) => r.kind !== 'salon' || (r.channelId !== null && salonIds.has(r.channelId)))
      .map((r) => ({
        kind: r.kind,
        channelId: r.channelId ?? null,
        counter: Number(r.counter),
        sessionId: r.sessionId,
      }));
  }

  /**
   * The three things a list answer carries - the served records, the caller's own pending rows and the
   * plaintext revisions - read in ONE `REPEATABLE READ` transaction, so they are ONE snapshot. Read
   * one after the other, a confirm committing between two reads gave "the old current row and no
   * pending row" (the write looked unfinished and was replayed, or the revision a client sealed
   * against no longer matched the record it held).
   *
   * @param listRecords the served records, read on the snapshot's manager (E1a's `listForUser`)
   */
  async readSnapshot(
    workspaceId: string,
    userId: string,
    listRecords: (em: EntityManager) => Promise<SealedStateRecordView[]>,
    listErased: (em: EntityManager) => Promise<SealedStateTombstoneView[]>
  ): Promise<{
    records: SealedStateRecordView[];
    erasedScopes: SealedStateTombstoneView[];
    myPending: Awaited<ReturnType<SealedStateWriterService['myPendingFor']>>;
    plainRevs: PlainRevs;
  }> {
    this.logger.debug(`[STATE] snapshot read workspace=${workspaceId.slice(0, 8)}`);
    return this.records.manager.transaction('REPEATABLE READ', async (em) => {
      // The records first: the snapshot is taken by this first statement.
      const records = await listRecords(em);
      const erasedScopes = await listErased(em);
      const myPending = await this.myPendingFor(workspaceId, userId, em);
      const plainRevs = await this.plainRevsFor(workspaceId, userId, em);
      return { records, erasedScopes, myPending, plainRevs };
    });
  }

  /** The community and the salons LISTED to a member, or null when the caller is no member. */
  private async listedTo(
    workspaceId: string,
    userId: string,
    manager?: EntityManager
  ): Promise<{ ws: Workspace; salons: Channel[] } | null> {
    const caller = userId.trim().toLowerCase();
    const em = manager ?? this.records.manager;
    const ws = await em.getRepository(Workspace).findOne({ where: { id: workspaceId } });
    const member = await em
      .getRepository(ChannelMember)
      .findOne({ where: { workspaceId, userId: caller } });
    if (!ws || !member) return null;
    const roles = member.roleIds?.length
      ? await em.getRepository(ChannelRole).find({ where: { workspaceId } })
      : [];
    const manages = rolesGrantManageWorkspace(member.roleIds, roles);
    const salons = (await em.getRepository(Channel).find({ where: { workspaceId } })).filter((s) =>
      channelIsListedFor(s, caller, manages)
    );
    return { ws, salons };
  }

  /**
   * The daily bound (run by the scheduler, never behind the switch: a promise of erasure does not
   * depend on it):
   *  - a `current` record of an erased minter, 30 days after the erasure, becomes a TOMBSTONE
   *    (`erased`: the counter kept as the record's floor; session, minter, nonce, ciphertext and
   *    signature blanked), never served, never counted live;
   *  - a `pending` row of an erased minter goes at the same age (it was never served);
   *  - any other `pending` row older than {@link SEALED_STATE_PENDING_MAX_AGE_DAYS} is deleted.
   *
   * Per row, so one refusal costs one row and is logged; the ids are logged when something moved.
   *
   * @returns how many rows moved, by reason
   */
  async sweepOnce(): Promise<{ erasedMinter: number; abandonedPending: number }> {
    this.logger.debug('[STATE] sweep start');
    const due: { id: string }[] = await this.records.manager.query(
      `SELECT "id" FROM sealed_state_records
        WHERE "status" = 'current' AND "minterErasedAt" IS NOT NULL
          AND "minterErasedAt" < now() - make_interval(days => $1)`,
      [SEALED_STATE_ERASED_MINTER_DAYS]
    );
    const erasedIds: string[] = [];
    for (const { id } of due) {
      try {
        // An UPDATE ... RETURNING answers [rows, affected]: an id counts only when a row moved (a
        // re-seal or a delete may have taken it since the SELECT).
        const [moved]: [{ id: string }[], number] = await this.records.manager.query(
          `UPDATE sealed_state_records
              SET "status" = 'erased', "sessionId" = '', "minterUserId" = '',
                  "nonce" = '\\x'::bytea, "ciphertext" = '\\x'::bytea, "signature" = '\\x'::bytea,
                  "updatedAt" = now()
            WHERE "id" = $1 AND "status" = 'current' AND "minterErasedAt" IS NOT NULL
          RETURNING "id"`,
          [id]
        );
        if (moved.length > 0) erasedIds.push(id);
        else
          this.logger.debug(`[STATE] sweep: record ${id.slice(0, 8)} moved since it was selected`);
      } catch (e) {
        this.logger.error(
          `[STATE] sweep could not erase record ${id.slice(0, 8)}: ${e instanceof Error ? e.message : String(e)}`
        );
      }
    }
    // A DELETE ... RETURNING answers [rows, affected] through the driver, unlike an INSERT.
    const [pending]: [{ id: string }[], number] = await this.records.manager.query(
      `DELETE FROM sealed_state_records
        WHERE "status" = 'pending'
          AND (("minterErasedAt" IS NOT NULL
                AND "minterErasedAt" < now() - make_interval(days => $1))
               OR "updatedAt" < now() - make_interval(days => $2))
        RETURNING "id"`,
      [SEALED_STATE_ERASED_MINTER_DAYS, SEALED_STATE_PENDING_MAX_AGE_DAYS]
    );
    if (erasedIds.length + pending.length > 0) {
      this.logger.log(
        `[STATE] sweep: erased ${erasedIds.length} record(s) to a tombstone [${erasedIds.map((i) => i.slice(0, 8)).join(',')}], deleted ${pending.length} pending [${pending.map((r) => r.id.slice(0, 8)).join(',')}]`
      );
    } else {
      this.logger.debug('[STATE] sweep: nothing due');
    }
    return { erasedMinter: erasedIds.length, abandonedPending: pending.length };
  }

  private requireSwitch(what: string): void {
    if (isSealedStateWriterEnabled()) return;
    this.logger.debug(`[STATE] ${what} refused: the writer switch is off`);
    throw new ServiceUnavailableException({
      statusCode: 503,
      code: SEALED_STATE_WRITER_OFF,
      message: 'The sealed state writer is off.',
    });
  }

  private bad(what: string): BadRequestException {
    this.logger.warn(`[STATE] bad request: ${what}`);
    return new BadRequestException({
      statusCode: 400,
      code: SEALED_STATE_BAD_REQUEST,
      message: what,
    });
  }

  private parseKind(kind: unknown): SealedStateKind {
    if (kind === 'community' || kind === 'salon' || kind === 'roles') return kind;
    throw this.bad('unknown kind');
  }

  private parseScope(kind: SealedStateKind, channelId: unknown): string | null {
    if (kind === 'salon') {
      if (typeof channelId !== 'string' || !UUID.test(channelId)) {
        throw this.bad('a salon record needs a salon id');
      }
      return channelId.toLowerCase();
    }
    if (channelId !== undefined && channelId !== null) {
      throw this.bad('only a salon record names a salon');
    }
    return null;
  }

  private parseSessionId(sessionId: unknown): string {
    if (typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 64) {
      throw this.bad('sessionId must be 1 to 64 characters');
    }
    return sessionId;
  }

  private bytes(value: unknown, name: string, min: number, max: number): Buffer {
    if (typeof value !== 'string' || !BASE64.test(value)) throw this.bad(`${name} is not base64`);
    const buf = Buffer.from(value, 'base64');
    if (buf.length < min || buf.length > max) throw this.bad(`${name} has a wrong size`);
    return buf;
  }

  private parsePut(dto: PutSealedStateRecordDto) {
    if (!dto || typeof dto !== 'object') throw this.bad('no body');
    const kind = this.parseKind(dto.kind);
    const channelId = this.parseScope(kind, dto.channelId);
    const sessionId = this.parseSessionId(dto.sessionId);
    if (!Number.isInteger(dto.counter) || dto.counter < 1 || dto.counter > COUNTER_MAX) {
      throw this.bad('counter must be an integer in 1..4294967295');
    }
    if (!Number.isSafeInteger(dto.basedOnPlainRev) || dto.basedOnPlainRev < 0) {
      throw this.bad('basedOnPlainRev must be a non-negative integer');
    }
    if (dto.originHint !== 'authored' && dto.originHint !== 'mirrored') {
      throw this.bad('unknown originHint');
    }
    return {
      kind,
      channelId,
      sessionId,
      counter: dto.counter,
      basedOnPlainRev: dto.basedOnPlainRev,
      originHint: dto.originHint,
      nonce: this.bytes(dto.nonce, 'nonce', NONCE_BYTES, NONCE_BYTES),
      ciphertext: this.bytes(dto.ciphertext, 'ciphertext', 1, CIPHERTEXT_MAX_BYTES),
      signature: this.bytes(dto.signature, 'signature', SIGNATURE_BYTES, SIGNATURE_BYTES),
    };
  }

  /**
   * Refuses unless the caller holds the permission of the plaintext write this record mirrors
   * (and, for a salon, the salon belongs to the community). Asked again at the confirm.
   */
  private async requireWriter(
    em: EntityManager,
    workspaceId: string,
    userId: string,
    kind: SealedStateKind,
    channelId: string | null
  ): Promise<void> {
    const member = await em
      .getRepository(ChannelMember)
      .findOne({ where: { workspaceId, userId } });
    if (!member) {
      this.logger.warn(
        `[STATE] REFUSED not a member workspace=${workspaceId.slice(0, 8)} user=${userId.slice(0, 8)}`
      );
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    const roles = member.roleIds?.length
      ? await em.getRepository(ChannelRole).find({ where: { id: In(member.roleIds), workspaceId } })
      : [];
    if (kind === 'salon') {
      const salon = await em.getRepository(Channel).findOne({ where: { id: channelId! } });
      if (!salon || salon.workspaceId !== workspaceId) {
        this.logger.warn(
          `[STATE] REFUSED salon is not of the community workspace=${workspaceId.slice(0, 8)}`
        );
        throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
      }
      if (!roles.some((r) => roleGrantsChannelManagement(r.permissions))) {
        this.logger.warn(
          `[STATE] REFUSED missing channel.manage workspace=${workspaceId.slice(0, 8)} user=${userId.slice(0, 8)}`
        );
        throw new ForbiddenException(
          permissionMissingRefusal(
            CHANNEL_PERMISSIONS.MANAGE_CHANNEL,
            'Missing MANAGE_CHANNEL permission'
          )
        );
      }
      // The salon must still be listed to the caller (the same rule as the list).
      const manages = rolesGrantManageWorkspace(member.roleIds, roles);
      if (!channelIsListedFor(salon, userId, manages)) {
        this.logger.warn(
          `[STATE] REFUSED salon not listed to the caller workspace=${workspaceId.slice(0, 8)}`
        );
        throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
      }
      return;
    }
    if (!rolesGrantManageWorkspace(member.roleIds, roles)) {
      this.logger.warn(
        `[STATE] REFUSED missing workspace.manage workspace=${workspaceId.slice(0, 8)} user=${userId.slice(0, 8)}`
      );
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_WORKSPACE,
          'Missing MANAGE_WORKSPACE permission'
        )
      );
    }
  }

  /**
   * Whether a `pending` row of the scope was sealed against a plaintext revision NEWER than the PUT's
   * (two renames raced and this one is the older), read AFTER the statement returned no row: it
   * classifies the refusal so the log and the client do not blame the counter. Read outside the
   * INSERT's statement: a confirm or a PUT racing in between can only change the refusal's LABEL
   * (superseded or counter), never whether the write was refused.
   */
  private async newerPendingHolds(
    workspaceId: string,
    body: { kind: SealedStateKind; channelId: string | null; basedOnPlainRev: number }
  ): Promise<boolean> {
    const rows = await this.records.find({
      where:
        body.kind === 'salon'
          ? { channelId: body.channelId!, kind: body.kind, status: 'pending' }
          : { workspaceId, kind: body.kind, channelId: IsNull(), status: 'pending' },
    });
    return rows.some((r) => Number(r.basedOnPlainRev) > body.basedOnPlainRev);
  }

  /**
   * Whether an `authored` record HOLDS the scope a PUT names (pending, or current and not behind the
   * plaintext revision), read AFTER the statement returned no row: it classifies that refusal
   * (mirrored over authored, against a stale or jumping counter) and decides nothing, so the log
   * never claims more than this read saw. An authored row that vanished in between falls through to
   * the counter answer.
   */
  private async authoredHolds(
    workspaceId: string,
    body: { kind: SealedStateKind; channelId: string | null }
  ): Promise<boolean> {
    const status = In(['current', 'pending']);
    const rows = await this.records.find({
      where:
        body.kind === 'salon'
          ? { channelId: body.channelId!, kind: body.kind, originHint: 'authored', status }
          : {
              workspaceId,
              kind: body.kind,
              channelId: IsNull(),
              originHint: 'authored',
              status,
            },
    });
    if (rows.length === 0) return false;
    if (rows.some((r) => r.status === 'pending')) return true;
    // Classification only: read without the share lock, which needs the confirm's transaction.
    const plainRev = await this.plainRevOf(
      this.records.manager,
      workspaceId,
      body.kind,
      body.channelId,
      false
    );
    return rows.some((r) => Number(r.basedOnPlainRev) >= (plainRev ?? 0));
  }

  /** The record's counter floor: the highest counter of its current row or its erased tombstone, or 0. */
  private async floorCounter(
    em: EntityManager,
    workspaceId: string,
    kind: SealedStateKind,
    channelId: string | null
  ): Promise<number> {
    const rows = await em.getRepository(SealedStateRecord).find({
      where:
        kind === 'salon'
          ? { channelId: channelId!, kind, status: In(['current', 'erased']) }
          : { workspaceId, kind, channelId: IsNull(), status: In(['current', 'erased']) },
    });
    return rows.reduce((max, r) => Math.max(max, Number(r.counter)), 0);
  }

  /**
   * The plaintext revision of a kind, or null when its community or salon is gone. Read under
   * SELECT ... FOR SHARE (the caller is inside the confirm transaction): a plaintext write that
   * bumps the revision waits for the confirm to commit or lands first, so the comparison with
   * `basedOnPlainRev` is never made against a row a writer is half way through. `lock` is false only
   * for a read that decides nothing (the log's classification of a refused PUT, outside any transaction).
   */
  private async plainRevOf(
    em: EntityManager,
    workspaceId: string,
    kind: SealedStateKind,
    channelId: string | null,
    lock = true
  ): Promise<number | null> {
    const lockOption = lock ? { lock: { mode: 'pessimistic_read' as const } } : {};
    if (kind === 'salon') {
      const salon = await em
        .getRepository(Channel)
        .findOne({ where: { id: channelId! }, ...lockOption });
      return salon ? Number(salon.plainRev ?? 0) : null;
    }
    const ws = await em
      .getRepository(Workspace)
      .findOne({ where: { id: workspaceId }, ...lockOption });
    if (!ws) return null;
    return Number(kind === 'community' ? ws.plainRevState : ws.plainRevRoles);
  }
}
