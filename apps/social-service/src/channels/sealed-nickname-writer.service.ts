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
import { EntityManager, Repository } from 'typeorm';
import { describeError, sanitizeLog } from '../common/log.utils';
import { isBlockedBetween } from '../common/user-blocks';
import { NOT_A_COMMUNITY_MEMBER, communityRefusal } from './community-refusals';
import {
  NICKNAME_ACTOR_MUTED,
  NICKNAME_REQUIRES_MODERATION,
  NICKNAME_TARGET_NOT_MEMBER,
  mayWriteCommunityNickname,
  mutedActorRefused,
} from './community-nicknames';
import type {
  ConfirmSealedNicknameRecordDto,
  PutSealedNicknameRecordDto,
} from './dto/sealed-nickname-write.dto';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { SealedNicknameRecord } from './entities/sealed-nickname-record.entity';
import { memberCanModerate } from './moderation-grant';
import { RedisService } from '../common/redis';
import { announceNicknameRecordWritten } from './sealed-state-audience';

/** The most a writer may raise a record's counter in one write: a bound on burning the uint32 range. */
/** PostgreSQL SQLSTATE of a foreign-key violation: the member row vanished under the INSERT. */
const PG_FOREIGN_KEY_VIOLATION = '23503';

export const SEALED_NICKNAME_MAX_COUNTER_STEP = 1000;

/** A `pending` row nobody confirmed within this many days is abandoned and swept. */
export const SEALED_NICKNAME_PENDING_MAX_AGE_DAYS = 7;

/** Stable `code`s of the writer's refusals (additive, never renamed; the 409s mirror the names'). */
export const SEALED_NICKNAME_WRITER_OFF = 'sealed_nickname_writer_off';
export const SEALED_NICKNAME_COUNTER_STALE = 'sealed_nickname_counter_stale';
export const SEALED_NICKNAME_COUNTER_JUMP = 'sealed_nickname_counter_jump';
export const SEALED_NICKNAME_NOT_PENDING = 'sealed_nickname_not_pending';
export const SEALED_NICKNAME_PLAIN_MOVED = 'sealed_nickname_plain_moved';
export const SEALED_NICKNAME_BAD_REQUEST = 'sealed_nickname_bad_request';

const NONCE_BYTES = 12;
const SIGNATURE_BYTES = 64;
const CIPHERTEXT_MAX_BYTES = 1024;
const COUNTER_MAX = 4294967295;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * THE DEPLOY LOCK OF THE SEALED NICKNAME WRITER: `SEALED_NICKNAME_WRITER_ENABLED=true`, and nothing
 * else, opens it (the names' switch is a different one). Read on every call so a test can flip it.
 * Off, the PUT and the confirm answer 503 and the list says `writerEnabled: false`, so no client ever
 * learns by failing. Turned on only once `minClientVersion` carries the readers (N1, 1.12.4).
 */
export function isSealedNicknameWriterEnabled(): boolean {
  return process.env.SEALED_NICKNAME_WRITER_ENABLED === 'true';
}

/** One served record: ciphertext and the clear columns a reader orders and checks it by. */
export interface SealedNicknameRecordView {
  memberId: string;
  counter: number;
  sessionId: string;
  minterUserId: string;
  basedOnPlainRev: number;
  isReset: boolean;
  nonce: string;
  ciphertext: string;
  signature: string;
}

/**
 * The write path of the sealed community nicknames (sealed-names, nicknames N2): the PUT of a
 * `pending` record and the confirm that promotes it, the shape of `SealedStateWriterService`.
 *
 * THE PERMISSION IS ENFORCED HERE, from CLEAR columns, never at read time: the plaintext write's rule
 * (`mayWriteCommunityNickname`, the ONE definition) applied with the record's `isReset`, then the mute
 * and the block as on the plaintext write. The body never names the minter: the row's `minterUserId`
 * is the caller. Sealed against the revision the plaintext write answered (`basedOnPlainRev`), which
 * the confirm re-checks under `FOR SHARE` on the member row.
 *
 * LOCK ORDER: the member row first, the records after (the plaintext nickname write locks the member
 * row `FOR UPDATE` before anything else; a member removal deletes the row and cascades to the record).
 */
@Injectable()
export class SealedNicknameWriterService {
  private readonly logger = new Logger(SealedNicknameWriterService.name);

  constructor(
    @InjectRepository(SealedNicknameRecord)
    private readonly records: Repository<SealedNicknameRecord>,
    private readonly redis: RedisService
  ) {}

  /**
   * Stores `dto` as the `pending` record of its member. ONE conditional statement: the counter must be
   * above the current row's (at most {@link SEALED_NICKNAME_MAX_COUNTER_STEP} above), and an existing
   * `pending` row (another session's, or this session's replay) is REPLACED - it was never served.
   */
  async put(workspaceId: string, userId: string, dto: PutSealedNicknameRecordDto) {
    const caller = userId.trim().toLowerCase();
    this.logger.debug(
      `[NICKNAME-STATE] put workspace=${sanitizeLog(workspaceId.slice(0, 8))} member=${sanitizeLog(String(dto?.memberId).slice(0, 8))} counter=${sanitizeLog(String(dto?.counter))} user=${sanitizeLog(caller.slice(0, 8))}`
    );
    this.requireSwitch('put');
    const body = this.parsePut(dto);
    await this.requireWriter(
      this.records.manager,
      workspaceId,
      caller,
      body.memberId,
      body.isReset
    );

    const current = `(SELECT MAX("counter") FROM sealed_nickname_records WHERE "memberId" = $2::uuid AND "status" = 'current')`;
    let rows: { id: string }[];
    try {
      rows = await this.records.manager.query(
        `INSERT INTO sealed_nickname_records
           ("workspaceId", "memberId", "counter", "sessionId", "minterUserId", "basedOnPlainRev",
            "isReset", "nonce", "ciphertext", "signature", "status", "updatedAt")
         SELECT $1::uuid, $2::uuid, $3::bigint, $4::text, $5::text, $6::bigint, $7::boolean,
                $8::bytea, $9::bytea, $10::bytea, 'pending', now()
          WHERE $3::bigint > COALESCE(${current}, 0)
            AND $3::bigint <= COALESCE(${current}, 0) + ${SEALED_NICKNAME_MAX_COUNTER_STEP}
            -- NEVER AHEAD OF THE ROW: stored, such a record would come to mirror it once a later
            -- write (a clear included) moved the revision up. A gone row passes to the foreign key.
            AND $6::bigint <= COALESCE(
              (SELECT "nicknameRev" FROM channel_members WHERE id = $2::uuid), $6::bigint)
         ON CONFLICT ("memberId", "status")
         DO UPDATE SET "counter" = EXCLUDED."counter", "sessionId" = EXCLUDED."sessionId",
           "minterUserId" = EXCLUDED."minterUserId", "basedOnPlainRev" = EXCLUDED."basedOnPlainRev",
           "isReset" = EXCLUDED."isReset", "nonce" = EXCLUDED."nonce",
           "ciphertext" = EXCLUDED."ciphertext", "signature" = EXCLUDED."signature", "updatedAt" = now()
         RETURNING "id"`,
        [
          workspaceId,
          body.memberId,
          body.counter,
          body.sessionId,
          caller,
          body.basedOnPlainRev,
          body.isReset,
          body.nonce,
          body.ciphertext,
          body.signature,
        ]
      );
    } catch (err) {
      const code =
        (err as { driverError?: { code?: string } })?.driverError?.code ??
        (err as { code?: string })?.code;
      if (code === PG_FOREIGN_KEY_VIOLATION) {
        // The member row was deleted between requireWriter and this INSERT (a departure or an erasure).
        this.logger.warn(
          `[NICKNAME-STATE] put REFUSED target left during the write workspace=${workspaceId.slice(0, 8)} member=${body.memberId.slice(0, 8)}`
        );
        throw new NotFoundException({
          statusCode: 404,
          code: NICKNAME_TARGET_NOT_MEMBER,
          message: 'Not a member of this community',
        });
      }
      this.logger.error(`[NICKNAME-STATE] put insert failed: ${describeError(err)}`);
      throw err;
    }
    if (rows.length === 0) {
      await this.refuseAheadOfRow(workspaceId, body.memberId, body.basedOnPlainRev);
      const floor = await this.floorCounter(this.records.manager, body.memberId);
      const jump = body.counter > floor;
      this.logger.warn(
        `[NICKNAME-STATE] put REFUSED ${jump ? 'jump' : 'stale'} workspace=${workspaceId.slice(0, 8)} member=${body.memberId.slice(0, 8)} counter=${body.counter} current=${floor}`
      );
      throw new ConflictException({
        statusCode: 409,
        code: jump ? SEALED_NICKNAME_COUNTER_JUMP : SEALED_NICKNAME_COUNTER_STALE,
        message: jump
          ? `The counter is more than ${SEALED_NICKNAME_MAX_COUNTER_STEP} above the current one.`
          : 'The counter is not above the current one.',
        currentCounter: floor,
      });
    }
    this.logger.log(
      `[NICKNAME-STATE] pending workspace=${workspaceId.slice(0, 8)} member=${body.memberId.slice(0, 8)} counter=${body.counter} session=${body.sessionId.slice(0, 8)} by=${caller.slice(0, 8)}`
    );
    return {
      id: rows[0].id,
      memberId: body.memberId,
      counter: body.counter,
      sessionId: body.sessionId,
      status: 'pending' as const,
    };
  }

  /**
   * Classifies a PUT the insert refused: sealed against a revision the member row has not reached, it
   * is a 409 `plain_moved`; anything else is the counter's refusal, the caller's to word.
   */
  private async refuseAheadOfRow(
    workspaceId: string,
    memberId: string,
    basedOnPlainRev: number
  ): Promise<void> {
    const rows: { nicknameRev: string | null }[] = await this.records.manager.query(
      `SELECT "nicknameRev" FROM channel_members WHERE id = $1::uuid AND "workspaceId" = $2::uuid`,
      [memberId, workspaceId]
    );
    if (rows.length === 0) return;
    const rev = Number(rows[0].nicknameRev ?? 0);
    if (basedOnPlainRev <= rev) return;
    this.logger.warn(
      `[NICKNAME-STATE] put REFUSED ahead of the row workspace=${workspaceId.slice(0, 8)} member=${memberId.slice(0, 8)} based=${basedOnPlainRev} now=${rev}`
    );
    throw new ConflictException({
      statusCode: 409,
      code: SEALED_NICKNAME_PLAIN_MOVED,
      message: 'This record was sealed against a nickname write that has not happened.',
      plainRev: rev,
    });
  }

  /**
   * Promotes the caller's `pending` record of `sessionId` to `current` and deletes the previous
   * current row, in ONE transaction. It RE-CHECKS what the PUT checked and may have moved since: the
   * grant, the mute, the block, and that the clear revision did not pass the record's
   * `basedOnPlainRev`. A lost response is a win: a row no longer pending answers 409 naming the
   * current row's `sessionId`, and a writer whose own session it is goes on.
   */
  async confirm(workspaceId: string, userId: string, dto: ConfirmSealedNicknameRecordDto) {
    const caller = userId.trim().toLowerCase();
    this.logger.debug(
      `[NICKNAME-STATE] confirm workspace=${workspaceId.slice(0, 8)} member=${String(dto?.memberId).slice(0, 8)} user=${caller.slice(0, 8)}`
    );
    this.requireSwitch('confirm');
    const memberId = this.parseMemberId(dto?.memberId);
    const sessionId = this.parseSessionId(dto?.sessionId);

    const result = await this.records.manager.transaction(async (em) => {
      // LOCK ORDER: the member row FOR SHARE (a plaintext nickname write, which bumps the revision,
      // waits for this confirm or lands first), the records after.
      const locked: { nicknameRev: string | null }[] = await em.query(
        `SELECT "nicknameRev" FROM channel_members WHERE id = $1::uuid AND "workspaceId" = $2::uuid FOR SHARE`,
        [memberId, workspaceId]
      );
      if (locked.length === 0) {
        this.logger.warn(
          `[NICKNAME-STATE] confirm REFUSED member gone workspace=${workspaceId.slice(0, 8)} member=${memberId.slice(0, 8)}`
        );
        throw new NotFoundException({
          statusCode: 404,
          code: NICKNAME_TARGET_NOT_MEMBER,
          message: 'Not a member of this community',
        });
      }
      const rev = Number(locked[0].nicknameRev ?? 0);
      const rows = await em.getRepository(SealedNicknameRecord).find({
        where: { memberId },
        lock: { mode: 'pessimistic_write' },
      });
      const pending = rows.find((r) => r.status === 'pending');
      const current = rows.find((r) => r.status === 'current');
      if (!pending || pending.sessionId !== sessionId || pending.minterUserId !== caller) {
        this.logger.warn(
          `[NICKNAME-STATE] confirm REFUSED not pending workspace=${workspaceId.slice(0, 8)} member=${memberId.slice(0, 8)} session=${sessionId.slice(0, 8)} pending=${pending ? 'other' : 'none'}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: SEALED_NICKNAME_NOT_PENDING,
          message: 'That session is not the caller own pending record.',
          currentSessionId: current?.sessionId ?? null,
        });
      }
      await this.requireWriter(em, workspaceId, caller, memberId, pending.isReset);
      const floor = Number(current?.counter ?? 0);
      if (floor >= Number(pending.counter)) {
        // Another writer's record was promoted between this PUT's check and its insert: this pending
        // row can never be served, so it is dropped here (the refusal is thrown after the commit,
        // which would otherwise roll the delete back).
        await em.getRepository(SealedNicknameRecord).delete({ id: pending.id });
        return { staleAgainst: floor, pendingCounter: Number(pending.counter) };
      }
      if (rev !== Number(pending.basedOnPlainRev)) {
        // Passed by a later write, or AHEAD of any write this row has had: neither mirrors it.
        this.logger.warn(
          `[NICKNAME-STATE] confirm REFUSED plaintext moved workspace=${workspaceId.slice(0, 8)} member=${memberId.slice(0, 8)} based=${pending.basedOnPlainRev} now=${rev}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: SEALED_NICKNAME_PLAIN_MOVED,
          message: 'The nickname changed since this record was sealed.',
          plainRev: rev,
        });
      }
      const repo = em.getRepository(SealedNicknameRecord);
      if (current) await repo.delete({ id: current.id });
      await repo.update({ id: pending.id }, { status: 'current' });
      this.logger.log(
        `[NICKNAME-STATE] current workspace=${workspaceId.slice(0, 8)} member=${memberId.slice(0, 8)} counter=${pending.counter} replaced=${current ? current.counter : 'none'}`
      );
      return {
        counter: Number(pending.counter),
        sessionId: pending.sessionId,
        status: 'current' as const,
      };
    });
    if ('staleAgainst' in result) {
      this.logger.warn(
        `[NICKNAME-STATE] confirm REFUSED stale workspace=${workspaceId.slice(0, 8)} member=${memberId.slice(0, 8)} pending=${result.pendingCounter} current=${result.staleAgainst}`
      );
      throw new ConflictException({
        statusCode: 409,
        code: SEALED_NICKNAME_COUNTER_STALE,
        message: 'The counter is not above the current one.',
        currentCounter: result.staleAgainst,
      });
    }
    // THE RECORD WRITE IS THE SIGNAL (N4 preparation): a nickname is sealed AFTER its plaintext write
    // answered, so nothing else tells a peer a record now exists. Ids only, after the commit, to every
    // member; never fails the confirm.
    await announceNicknameRecordWritten(
      this.logger,
      this.redis,
      this.records.manager,
      workspaceId,
      memberId
    );
    return result;
  }

  /**
   * The `current` records of a community, for a member of it (a nickname is read by every member, as
   * the plaintext list is), and the caller's OWN `pending` rows (no ciphertext) as a termination proof.
   * Read in one `REPEATABLE READ` transaction so a confirm committing between the two reads cannot
   * show the old current row and no pending row. A non-member is refused.
   */
  async list(workspaceId: string, userId: string, onlyMemberId?: string) {
    const caller = userId.trim().toLowerCase();
    // A TARGETED READ (the record-written signal names ONE member): only that member's rows, so a
    // write costs one row to every peer, never the community's whole table.
    const only = onlyMemberId === undefined ? undefined : this.parseMemberId(onlyMemberId);
    this.logger.debug(
      `[NICKNAME-STATE] list workspace=${workspaceId.slice(0, 8)} member=${only ? only.slice(0, 8) : 'all'}`
    );
    const out = await this.records.manager.transaction('REPEATABLE READ', async (em) => {
      const member = await em
        .getRepository(ChannelMember)
        .findOne({ where: { workspaceId, userId: caller } });
      if (!member) return null;
      const rows = await em
        .getRepository(SealedNicknameRecord)
        .find({ where: only ? { workspaceId, memberId: only } : { workspaceId } });
      return { rows };
    });
    if (!out) {
      this.logger.warn(
        `[NICKNAME-STATE] list REFUSED not a member workspace=${workspaceId.slice(0, 8)} user=${caller.slice(0, 8)}`
      );
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    const records: SealedNicknameRecordView[] = out.rows
      .filter((r) => r.status === 'current')
      .map((r) => ({
        memberId: r.memberId,
        counter: Number(r.counter),
        sessionId: r.sessionId,
        minterUserId: r.minterUserId,
        basedOnPlainRev: Number(r.basedOnPlainRev),
        isReset: r.isReset,
        nonce: r.nonce.toString('base64'),
        ciphertext: r.ciphertext.toString('base64'),
        signature: r.signature.toString('base64'),
      }));
    const myPending = out.rows
      .filter((r) => r.status === 'pending' && r.minterUserId === caller)
      .map((r) => ({
        memberId: r.memberId,
        counter: Number(r.counter),
        sessionId: r.sessionId,
      }));
    return { writerEnabled: isSealedNicknameWriterEnabled(), records, myPending };
  }

  /**
   * The daily bound (run by the scheduler, never behind the switch): a `pending` row nobody confirmed
   * within {@link SEALED_NICKNAME_PENDING_MAX_AGE_DAYS} was never served and is deleted.
   *
   * @returns how many rows were deleted
   */
  async sweepOnce(): Promise<{ abandonedPending: number }> {
    this.logger.debug('[NICKNAME-STATE] sweep start');
    // A DELETE ... RETURNING answers [rows, affected] through the driver.
    const [gone]: [{ id: string }[], number] = await this.records.manager.query(
      `DELETE FROM sealed_nickname_records
        WHERE "status" = 'pending' AND "updatedAt" < now() - make_interval(days => $1)
        RETURNING "id"`,
      [SEALED_NICKNAME_PENDING_MAX_AGE_DAYS]
    );
    if (gone.length > 0) {
      this.logger.log(
        `[NICKNAME-STATE] sweep: deleted ${gone.length} abandoned pending [${gone.map((r) => r.id.slice(0, 8)).join(',')}]`
      );
    } else {
      this.logger.debug('[NICKNAME-STATE] sweep: nothing due');
    }
    return { abandonedPending: gone.length };
  }

  private requireSwitch(what: string): void {
    if (isSealedNicknameWriterEnabled()) return;
    this.logger.debug(`[NICKNAME-STATE] ${what} refused: the writer switch is off`);
    throw new ServiceUnavailableException({
      statusCode: 503,
      code: SEALED_NICKNAME_WRITER_OFF,
      message: 'The sealed nickname writer is off.',
    });
  }

  private bad(what: string): BadRequestException {
    this.logger.warn(`[NICKNAME-STATE] bad request: ${what}`);
    return new BadRequestException({
      statusCode: 400,
      code: SEALED_NICKNAME_BAD_REQUEST,
      message: what,
    });
  }

  private parseMemberId(memberId: unknown): string {
    if (typeof memberId !== 'string' || !UUID.test(memberId))
      throw this.bad('memberId is not a uuid');
    return memberId.toLowerCase();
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

  private parsePut(dto: PutSealedNicknameRecordDto) {
    if (!dto || typeof dto !== 'object') throw this.bad('no body');
    if (typeof dto.isReset !== 'boolean') throw this.bad('isReset must be a boolean');
    if (!Number.isInteger(dto.counter) || dto.counter < 1 || dto.counter > COUNTER_MAX) {
      throw this.bad('counter must be an integer in 1..4294967295');
    }
    if (!Number.isSafeInteger(dto.basedOnPlainRev) || dto.basedOnPlainRev < 0) {
      throw this.bad('basedOnPlainRev must be a non-negative integer');
    }
    return {
      memberId: this.parseMemberId(dto.memberId),
      sessionId: this.parseSessionId(dto.sessionId),
      counter: dto.counter,
      basedOnPlainRev: dto.basedOnPlainRev,
      isReset: dto.isReset,
      nonce: this.bytes(dto.nonce, 'nonce', NONCE_BYTES, NONCE_BYTES),
      ciphertext: this.bytes(dto.ciphertext, 'ciphertext', 1, CIPHERTEXT_MAX_BYTES),
      signature: this.bytes(dto.signature, 'signature', SIGNATURE_BYTES, SIGNATURE_BYTES),
    };
  }

  /**
   * Refuses unless the caller may write this member's nickname under the plaintext write's rules: the
   * moderation grant (or clearing their own), not muted (except clearing their own), no block between
   * them and the target. The member row must belong to the community. Asked again at the confirm.
   */
  private async requireWriter(
    em: EntityManager,
    workspaceId: string,
    caller: string,
    memberId: string,
    isReset: boolean
  ): Promise<void> {
    const members = em.getRepository(ChannelMember);
    const actor = await members.findOne({ where: { workspaceId, userId: caller } });
    if (!actor) {
      this.logger.warn(
        `[NICKNAME-STATE] REFUSED not a member workspace=${workspaceId.slice(0, 8)} user=${caller.slice(0, 8)}`
      );
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    const target = await members.findOne({ where: { id: memberId, workspaceId } });
    if (!target) {
      this.logger.warn(
        `[NICKNAME-STATE] REFUSED target is not a member workspace=${workspaceId.slice(0, 8)} member=${memberId.slice(0, 8)}`
      );
      throw new NotFoundException({
        statusCode: 404,
        code: NICKNAME_TARGET_NOT_MEMBER,
        message: 'Not a member of this community',
      });
    }
    const actorIsTarget = actor.id === target.id;
    const moderating = await memberCanModerate(em.getRepository(ChannelRole), actor);
    if (!mayWriteCommunityNickname({ actorIsTarget, isReset, actorCanModerate: moderating })) {
      this.logger.warn(
        `[NICKNAME-STATE] REFUSED no moderation grant workspace=${workspaceId.slice(0, 8)} actor=${caller.slice(0, 8)}`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: NICKNAME_REQUIRES_MODERATION,
        message: 'Only a moderator may name a member',
      });
    }
    const muted: { isMuted: boolean }[] = await em.query(
      `SELECT "isMuted" FROM user_moderation WHERE "userId" = $1 LIMIT 1`,
      [caller]
    );
    if (mutedActorRefused({ actorMuted: muted[0]?.isMuted === true, actorIsTarget, isReset })) {
      this.logger.warn(
        `[NICKNAME-STATE] REFUSED muted workspace=${workspaceId.slice(0, 8)} actor=${caller.slice(0, 8)}`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: NICKNAME_ACTOR_MUTED,
        message: 'Your account has been restricted. You cannot name members.',
      });
    }
    if (!actorIsTarget && (await isBlockedBetween(em, caller, target.userId))) {
      this.logger.warn(
        `[NICKNAME-STATE] REFUSED a block stands with the target workspace=${workspaceId.slice(0, 8)} actor=${caller.slice(0, 8)}`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: 'USER_BLOCKED',
        message: 'This person cannot be named by you',
      });
    }
  }

  /** The record's counter floor: its current row's counter, or 0. */
  private async floorCounter(em: EntityManager, memberId: string): Promise<number> {
    const row = await em
      .getRepository(SealedNicknameRecord)
      .findOne({ where: { memberId, status: 'current' } });
    return row ? Number(row.counter) : 0;
  }
}
