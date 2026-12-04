import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, LessThan, Repository } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { AuthSession } from './entities/auth-session.entity';
import { DeviceRevokedSession } from './entities/device-revoked-session.entity';
import { CREDENTIAL_SKEW_SECONDS } from './token-lifetimes';
import { EndedSession, SessionEndCause, SessionPushEndService } from './session-push-end.service';

/** Idle lifetime of a session. Every successful refresh pushes the deadline forward. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * Which rule answers the previous token, decided by what the CLIENT declares on its refresh - never by
 * a version it is guessed to run (docs/wiki/sessions.md, "A client that does not declare the receipt
 * keeps the 60 s clock").
 *
 * - `receipt`: the client publishes its access token only once the rotated refresh token is durable,
 *   and its web tabs refresh one at a time under a Web Lock, so the use of that access token PROVES
 *   the receipt, and the previous token is answered until then, and never for less than the clock
 *   ({@link isPreviousTokenAnswerable}).
 * - `clock`: a client that does not declare it - a web tab still running the bundle loaded before the
 *   deploy, which is never reloaded on its own, or a native build older than the protocol. It neither
 *   holds the lock nor waits for its write, so a receipt proven by a sibling tab says nothing about
 *   it: it keeps the rule it was built against, EXACTLY - the previous token answered for
 *   {@link LEGACY_ROTATION_GRACE_SECONDS} after the rotation, whatever the receipt, and never longer.
 */
export type RefreshProtocol = 'receipt' | 'clock';

/**
 * The window a `clock` client's previous token is answered for after the rotation: the rule every
 * release before the receipt protocol applied to every client, kept for those that do not declare it.
 * Not a timer on the receipt path - the receipt rule never reads it.
 */
export const LEGACY_ROTATION_GRACE_SECONDS = 60;

/**
 * Whether `presented` is the `jti` the session's last rotation replaced AND is still answered under
 * the rule the client declared ({@link RefreshProtocol}). ONE predicate for every caller that accepts
 * that token: the refresh itself, and a restore-key registration racing it (docs/wiki/account-restore.md).
 *
 * NEVER WIDER THAN EITHER RULE, so dropping or adding the declaration buys a holder of a stolen
 * previous token nothing beyond what that rule gives the legitimate client: without it, at most the
 * 60 s every release gave; with it, until the current token is used (which the owner's next request
 * does) and never less than those same 60 s - the union of two rules anyone may already pick.
 *
 * THE GRACE ENDS ON A FACT, NEVER ON A CLOCK (docs/wiki/sessions.md, "The previous token is answered
 * until the current one is proven received"). A rotation's answer can be lost - a phone suspended with
 * the request in flight, a deadline that abandoned it - and the client then comes back, minutes or days
 * later, with the token it sent. Until the token that rotation issued has been USED
 * ({@link AuthSession.tokenReceivedAt}, written by {@link AuthSessionsService.isLive} from the access
 * token minted beside it), nobody is known to hold it, and the previous token's holder is answered with
 * it. From that use on - and once the 60 s every release answered have passed - a second holder of
 * the previous token is a fork, and a replay as before.
 */
export function isPreviousTokenAnswerable(
  row: Pick<AuthSession, 'previousTokenId' | 'tokenReceivedAt' | 'rotatedAt'>,
  presented: string,
  protocol: RefreshProtocol,
  now: Date
): boolean {
  if (row.previousTokenId === null || row.previousTokenId === undefined) return false;
  if (row.previousTokenId !== presented) return false;
  const insideClock =
    row.rotatedAt !== null &&
    row.rotatedAt !== undefined &&
    now.getTime() - row.rotatedAt.getTime() <= LEGACY_ROTATION_GRACE_SECONDS * 1000;
  // NEVER SHORTER THAN THE CLOCK, the mirror of the old-bundle race: an undeclared tab (no lock) may
  // rotate and USE its answer while a declaring tab, inside its own lock, presents the same previous
  // token. The receipt alone would call that a replay where every release answered it; a thief gains
  // nothing, since anyone may choose either rule.
  if (protocol === 'receipt') return !isCurrentTokenReceived(row) || insideClock;
  return insideClock;
}

/**
 * Whether the receipt on the row speaks for its CURRENT token: one is recorded, and it is not older
 * than the last rotation. A receipt counts only for the rotation it FOLLOWS - an order of events,
 * not a duration. This release clears the receipt in the rotating statement, but a release that
 * predates the column rotates without touching it: the old core-service still serving between the
 * deploy's migrations and its `up -d`, or after a rollback. Without the order, a row backfilled by
 * migration 039 and then rotated by that code would carry a stale receipt, and its previous token -
 * a client whose answer was lost - would be an immediate replay.
 */
export function isCurrentTokenReceived(
  row: Pick<AuthSession, 'tokenReceivedAt' | 'rotatedAt'>
): boolean {
  if (row.tokenReceivedAt === null || row.tokenReceivedAt === undefined) return false;
  if (row.rotatedAt === null || row.rotatedAt === undefined) return true;
  return row.tokenReceivedAt.getTime() >= row.rotatedAt.getTime();
}

/**
 * How often expired rows are swept. An expired row is already refused, so for AUTHENTICATION this is
 * housekeeping - but the sweep is also what deletes `lastIp` and `userAgent`, and the privacy
 * policy promises IP logs are kept 90 days at most. Every write of `lastIp` moves `expiresAt` to
 * `SESSION_TTL_SECONDS` later in the same statement, so a stored IP is never older than the TTL
 * plus this interval: 7 days and 1 hour, with no job of its own
 * (docs/wiki/infrastructure/logging.md, "the 90-day ceiling").
 */
export const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * The one WHERE of the receipt write: the token named is still current, and no receipt recorded since
 * its rotation ({@link isCurrentTokenReceived}).
 * Exported so the in-memory spec can recognise it.
 */
export const RECEIPT_WHERE =
  'id = :id AND "tokenId" = :tokenId AND ("tokenReceivedAt" IS NULL OR "tokenReceivedAt" < "rotatedAt")';

/** Whole seconds from `then` to `now`, as the replay and reissue lines print it; `never` when unset. */
function secondsSince(then: Date | null | undefined, now: Date): string {
  return then ? `${Math.round((now.getTime() - then.getTime()) / 1000)}s` : 'never';
}

/** Client facts recorded on the session, refreshed on every rotation. */
export interface SessionClientInfo {
  userAgent?: string | null;
  ip?: string | null;
}

/** Outcome of {@link AuthSessionsService.rotate}, which the caller turns into a cookie or a 401. */
export type RotateResult =
  /** The presented `jti` was current: the session now expects `tokenId`. */
  | { status: 'rotated'; tokenId: string; expiresAt: Date }
  /**
   * The presented `jti` was the previous one and the current token has not been proven received: hand
   * back the current token unchanged (the SAME `jti`, never a new one).
   */
  | { status: 'reissued'; tokenId: string; expiresAt: Date }
  /** The presented `jti` is neither: two holders share one cookie, so the session was destroyed. */
  | { status: 'replayed' }
  /**
   * The session was ended by its OWNER REVOKING THE DEVICE it was bound to - the one ending the
   * device must answer differently (a full local reset, not a sign-out that keeps its stores).
   * Names WHICH device and account, so a client resets only when they are its own: a client whose
   * device id rotated since the session was opened is a different device.
   */
  | { status: 'device-revoked'; userId: string; deviceId: string }
  /** No such session, or it has expired or been revoked. */
  | { status: 'unknown' };

/** A session as shown to its owner in the security settings. */
export interface SessionSummary {
  id: string;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  userAgent: string | null;
  lastIp: string | null;
  /** The MLS device this login belongs to, or null when the client never said. */
  deviceId: string | null;
}

/**
 * The device ids a session may name: what chat-delivery-service accepts on every route that names a
 * device (`libs/contracts/device-id.json`, asserted by both sides' specs), within the column's 128
 * characters. A session naming anything else would record push endings no retry could deliver.
 */
export const DEVICE_ID_PATTERN = /^[a-zA-Z0-9_.:@-]{1,128}$/;

/**
 * Server-side store backing the refresh cookie.
 *
 * Every method here exists because a stateless refresh token cannot do it:
 * signing out for real, killing one device from another, and noticing that a
 * cookie is being used by two holders at once.
 */
@Injectable()
export class AuthSessionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthSessionsService.name);
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(
    @InjectRepository(AuthSession)
    private readonly sessions: Repository<AuthSession>,
    private readonly pushEnd: SessionPushEndService,
    @InjectRepository(DeviceRevokedSession)
    private readonly revokedSessions: Repository<DeviceRevokedSession>
  ) {}

  /**
   * Deletes sessions and records the push ending each one owes IN ONE TRANSACTION - so a session's
   * end and its push ending are one durable fact (`docs/wiki/sessions.md`, "A session that ends
   * takes its device's push registration with it"). `remove` deletes inside the transaction and
   * answers the rows it deleted (and may write other rows of the same fact through `manager`); a
   * failure anywhere rolls everything back, and the caller's error is the user's to retry.
   *
   * The call to chat-delivery-service is NOT made here: `SessionPushEndService` drains the outbox
   * right after the commit and on its own interval until chat-delivery answers 2xx, so a slow or
   * absent chat-delivery never turns a logout into a refusal, and never loses the ending.
   */
  private async endSessions<T>(
    cause: SessionEndCause,
    remove: (
      repo: Repository<AuthSession>,
      manager: EntityManager
    ) => Promise<{ ended: EndedSession[]; result: T }>
  ): Promise<T> {
    let queued = 0;
    const result = await this.sessions.manager.transaction(async (manager: EntityManager) => {
      const { ended, result } = await remove(manager.getRepository(AuthSession), manager);
      queued = await this.pushEnd.enqueue(manager, ended, cause);
      return result;
    });
    if (queued > 0) void this.pushEnd.drain();
    return result;
  }

  onModuleInit(): void {
    void this.deleteExpired();
    this.sweepTimer = setInterval(() => void this.deleteExpired(), SWEEP_INTERVAL_MS);
    // Housekeeping must never hold the process open on shutdown.
    this.sweepTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  /** Opens a session for a fresh login and returns the `sid`/`jti` pair the refresh JWT must carry. */
  async create(
    userId: string,
    client: SessionClientInfo = {}
  ): Promise<{ sessionId: string; tokenId: string; expiresAt: Date }> {
    const now = new Date();
    const row = this.sessions.create({
      id: randomUUID(),
      userId,
      tokenId: randomUUID(),
      previousTokenId: null,
      rotatedAt: null,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: expiryFrom(now),
      userAgent: truncateUserAgent(client.userAgent),
      lastIp: client.ip ?? null,
    });
    const saved = await this.sessions.save(row);
    this.logger.debug(`Session opened sid=${saved.id} user=${userId}`);
    return {
      sessionId: saved.id,
      tokenId: saved.tokenId,
      expiresAt: saved.expiresAt,
    };
  }

  /**
   * Consumes the presented `jti` and issues the next one.
   *
   * The rotation is a single conditional UPDATE, so two concurrent refreshes
   * cannot both win: the second finds `tokenId` already changed, falls through
   * to the classification below, and is answered with the current token rather
   * than read as a replay - as long as that token has not been proven received
   * ({@link isPreviousTokenAnswerable}).
   *
   * The rotation clears {@link AuthSession.tokenReceivedAt} in the SAME statement that changes
   * `tokenId`, so a receipt can only ever be recorded against the token it names: the receipt write
   * is conditional on `tokenId` too ({@link isLive}).
   */
  async rotate(
    sessionId: string,
    presentedTokenId: string,
    protocol: RefreshProtocol,
    client: SessionClientInfo = {}
  ): Promise<RotateResult> {
    const now = new Date();
    const expiresAt = expiryFrom(now);
    const nextTokenId = randomUUID();

    const updated = await this.sessions
      .createQueryBuilder()
      .update(AuthSession)
      .set({
        tokenId: nextTokenId,
        previousTokenId: presentedTokenId,
        rotatedAt: now,
        tokenReceivedAt: null,
        lastUsedAt: now,
        expiresAt,
        userAgent: truncateUserAgent(client.userAgent),
        lastIp: client.ip ?? null,
      })
      .where('id = :id AND "tokenId" = :presented AND "expiresAt" > :now', {
        id: sessionId,
        presented: presentedTokenId,
        now,
      })
      .execute();

    if (updated.affected === 1) {
      return { status: 'rotated', tokenId: nextTokenId, expiresAt };
    }

    const row = await this.sessions.findOne({ where: { id: sessionId } });
    if (!row) {
      // THE ONE ENDING THE DEVICE MUST TELL APART, because it answers it with a full local reset
      // rather than a sign-out that keeps its stores - and nothing else can tell it: its own
      // revocation check is asked with an access token that died with this session. One primary-key
      // read, on the refusal path only.
      const revoked = await this.revokedSessions.findOne({ where: { sessionId } });
      if (revoked) {
        this.logger.warn(
          `Refresh refused sid=${sessionId} user=${revoked.userId} - the session was ended by its owner revoking device ${revoked.deviceId}`
        );
        return { status: 'device-revoked', userId: revoked.userId, deviceId: revoked.deviceId };
      }
    }
    if (!row || row.expiresAt.getTime() <= now.getTime()) {
      // The caller signs the device out on this answer, so it names which of the two it was. A
      // missing row is a revocation - or a database replaced under the session, as dev's refresh
      // from production does - and it was the one refusal here that left no line (2026-09-28).
      this.logger.warn(
        `Refresh refused sid=${sessionId} - ${row ? 'session expired' : 'no such session'}`
      );
      return { status: 'unknown' };
    }

    // AN ANSWER, NOT A WRITE: the row is not touched, so the classification above and a receipt
    // recorded at the same instant serialize either way - this answer is then the one that came first.
    if (isPreviousTokenAnswerable(row, presentedTokenId, protocol, now)) {
      if (protocol === 'clock') {
        // The rule every release applied before the receipt: a concurrent refresh inside the window.
        this.logger.debug(
          `Concurrent refresh accepted sid=${sessionId} protocol=clock (60 s window) rotatedAgo=${secondsSince(row.rotatedAt, now)}`
        );
        return { status: 'reissued', tokenId: row.tokenId, expiresAt: row.expiresAt };
      }
      // Said at `log`, not `debug`: past a race of two tabs (milliseconds) this is a client that lost
      // the answer of its last rotation and would have been signed out by the 60 s clock this replaced -
      // the count of these lines is what the fix is measured by.
      this.logger.log(
        `Refresh answered from the previous token sid=${sessionId} rotatedAgo=${secondsSince(row.rotatedAt, now)} - the current one was never used, so its answer was lost or is still in flight`
      );
      return {
        status: 'reissued',
        tokenId: row.tokenId,
        expiresAt: row.expiresAt,
      };
    }

    // A `jti` that is neither current nor freshly rotated was already consumed:
    // the cookie exists in two places. Only revoking makes the theft useless -
    // logging it, as Le Cercle does, lets the rotation succeed for whoever asked.
    await this.endSessions('replay', async (repo) => {
      const res = await repo.delete({ id: sessionId });
      // A concurrent revocation that won the delete has recorded the ending itself.
      return { ended: (res.affected ?? 0) > 0 ? [row] : [], result: undefined };
    });
    // Two causes end here and look identical from outside: the previous token presented AFTER the
    // current one was used (its holder is not the one who received the rotation - a fork, or a
    // client whose credential reverted on disk AFTER it used the new one) and a token spent two or more
    // rotations ago. Say which, how long ago the last rotation was and how long ago the current token
    // was first used, because nothing else on the server can separate them.
    const kind = row.previousTokenId === presentedTokenId ? 'previous' : 'older';
    this.logger.warn(
      `Refresh token replay detected sid=${sessionId} user=${row.userId} presented=${kind} protocol=${protocol} rotatedAgo=${secondsSince(row.rotatedAt, now)} currentReceivedAgo=${secondsSince(row.tokenReceivedAt, now)} - session revoked`
    );
    return { status: 'replayed' };
  }

  /**
   * Whether `sessionId` is a session of `userId` that has neither ended nor expired - the question
   * `/api/auth/verify` asks of every access token, so a token outlives its session by nothing
   * (`docs/wiki/sessions.md`, "An access token is only as alive as its session"). One primary-key
   * read. Every ending of a session DELETES its row, so absence is the ended state; `expiresAt` is
   * compared too because an idle-expired row may not have been swept yet. A restore-key registration
   * asks a stricter question of the same row (also the presented refresh `jti`) -
   * `RestoreCredentialsService.isLiveSessionOf`.
   *
   * With `receivedTokenId` - the refresh `jti` the access token was minted beside (its `rti` claim) -
   * a live answer is also the PROOF that the session's current refresh token reached its holder,
   * since the two travelled in one response and the client publishes the access token only once the
   * refresh token is durable: the first such use is recorded ({@link recordReceipt}), and the
   * previous token stops being answerable ({@link isPreviousTokenAnswerable}). Same read, one more
   * write per rotation.
   */
  async isLive(
    sessionId: string,
    userId: string,
    now: Date = new Date(),
    receivedTokenId?: string
  ): Promise<boolean> {
    if (receivedTokenId === undefined) return this.liveRow({ id: sessionId, userId }, now);
    const row = await this.sessions.findOne({
      where: { id: sessionId, userId },
      select: { id: true, expiresAt: true, tokenId: true, tokenReceivedAt: true, rotatedAt: true },
    });
    if (row === null || row.expiresAt.getTime() <= now.getTime()) return false;
    if (row.tokenId === receivedTokenId && !isCurrentTokenReceived(row)) {
      await this.recordReceipt(sessionId, receivedTokenId, now);
    }
    return true;
  }

  /**
   * Records that the session's CURRENT refresh token has reached its holder - the fact that ends the
   * previous token's acceptance ({@link isPreviousTokenAnswerable}). Once per rotation: conditional on
   * the token still being current and on no receipt being recorded since its rotation, so a receipt for a token a
   * concurrent rotation has replaced writes nothing, and a second request carrying the same access
   * token writes nothing either.
   *
   * A failure is LOGGED AND SWALLOWED, because its only consequence is the safe one: the previous
   * token stays answerable until the next use records it. Failing the request instead would turn a
   * bookkeeping write into a refused API call.
   */
  private async recordReceipt(sessionId: string, tokenId: string, now: Date): Promise<void> {
    try {
      const res = await this.sessions
        .createQueryBuilder()
        .update(AuthSession)
        .set({ tokenReceivedAt: now })
        .where(RECEIPT_WHERE, { id: sessionId, tokenId })
        .execute();
      this.logger.debug(
        `Refresh token received sid=${sessionId} recorded=${(res.affected ?? 0) > 0 ? 'yes' : 'no (rotated or recorded since)'} - its previous token is a replay from now on`
      );
    } catch (e) {
      this.logger.warn(
        `Refresh token receipt NOT recorded sid=${sessionId} - the previous token stays answerable until the next use: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  /**
   * Whether `sessionId` names a session that has neither ended nor expired, WHOSEVER it is - the
   * question an avatar token asks (`avatar-token.ts`): the token names a session and no user, because
   * an `<img>` request carries nothing else. Same row, same two conditions as {@link isLive}.
   */
  async isLiveSession(sessionId: string, now: Date = new Date()): Promise<boolean> {
    return this.liveRow({ id: sessionId }, now);
  }

  /** The one read behind {@link isLive} and {@link isLiveSession}. */
  private async liveRow(where: { id: string; userId?: string }, now: Date): Promise<boolean> {
    const row = await this.sessions.findOne({ where, select: { id: true, expiresAt: true } });
    return row !== null && row.expiresAt.getTime() > now.getTime();
  }

  /**
   * Destroys one session - the logout - and records, in the same transaction, the ending of the push
   * registration it made.
   *
   * The device is read before the row goes because the row is the only record of it; a session that
   * never named one (a web tab, or a holder that never unlocked) has no push registration to end.
   */
  async revoke(sessionId: string): Promise<void> {
    await this.endSessions('logout', async (repo) => {
      const row = await repo.findOne({ where: { id: sessionId } });
      if (!row) return { ended: [], result: undefined };
      const res = await repo.delete({ id: sessionId });
      return { ended: (res.affected ?? 0) > 0 ? [row] : [], result: undefined };
    });
  }

  /**
   * Destroys a session only if it belongs to `userId`, ending its device's push registration with
   * it. Returns false when it does not exist.
   */
  async revokeOwned(userId: string, sessionId: string): Promise<boolean> {
    return this.endSessions('revoked-by-owner', async (repo) => {
      const row = await repo.findOne({ where: { id: sessionId, userId } });
      if (!row) return { ended: [], result: false };
      const res = await repo.delete({ id: sessionId, userId });
      const revoked = (res.affected ?? 0) > 0;
      return { ended: revoked ? [row] : [], result: revoked };
    });
  }

  /**
   * Records which MLS device a live session belongs to, and makes that mapping
   * one-to-one by destroying any other session claiming the same device.
   *
   * Called once per app start, after the client has unlocked MLS and can name
   * its own device - never on the refresh path, which is the app's cold-start
   * critical section and must not grow a round trip for a label.
   *
   * THE PURGE IS NOT HOUSEKEEPING, IT CLOSES A HOLE. A browser profile holds
   * exactly one refresh cookie and one device identifier, and so does an app
   * install. A second LIVE session naming the same device is therefore, by
   * construction, unreachable from that device: either its cookie was dropped
   * without being revoked - cleared cookies, a reinstall, a login that never
   * signed the old one out - and nobody holds it, or somebody else does. Both
   * readings say the same thing, so the owner's next unlock ends it. Without
   * this, such a credential stayed valid for seven idle days with no trace.
   *
   * Scoped by `userId` as well as `sessionId` so a caller can only ever stamp
   * its own session. One read answers both questions, and the ordinary case -
   * an app restarting against a session that already names its device, with no
   * stray beside it - performs no write at all.
   *
   * Returns false when no live session of that user has that id, which the
   * caller reports rather than retries: the session is gone and the next
   * request will be answered with a 401 anyway.
   */
  async bindDevice(userId: string, sessionId: string, deviceId: string): Promise<boolean> {
    const trimmed = deviceId.trim();
    if (!DEVICE_ID_PATTERN.test(trimmed)) {
      this.logger.warn(
        `Device binding refused sid=${sessionId} user=${userId}: unusable device id ` +
          `(${trimmed.length} chars, outside libs/contracts/device-id.json)`
      );
      return false;
    }
    // Our own row and every session already claiming this device, in one query.
    const rows = await this.sessions.find({
      where: [
        { id: sessionId, userId },
        { userId, deviceId: trimmed },
      ],
      select: { id: true, deviceId: true },
    });
    const own = rows.find((row) => row.id === sessionId);
    if (!own) {
      this.logger.warn(`Device binding refused sid=${sessionId} user=${userId}: no such session`);
      return false;
    }

    // Deleted by explicit id rather than by `deviceId`, so the statement cannot
    // reach the session we are about to stamp with that very value.
    // The ONE revocation that does not end a push registration: every stray names the device this
    // very session is being bound to, so the device's registration is the live session's.
    const strays = rows.filter((row) => row.id !== sessionId).map((row) => row.id);
    if (strays.length > 0) {
      await this.sessions.delete({ id: In(strays) });
      this.logger.warn(
        `Revoked ${strays.length} unreachable session(s) claiming device ${trimmed} for user=${userId} - kept sid=${sessionId}`
      );
    }

    if (own.deviceId !== trimmed) {
      await this.sessions.update({ id: sessionId, userId }, { deviceId: trimmed });
      this.logger.debug(`Session sid=${sessionId} bound to device ${trimmed}`);
    }
    return true;
  }

  /**
   * Destroys every session of `userId` except `keepSessionId`, and records the push ending each one
   * owes - by session, so the kept session's own registration is never reached. Returns how many
   * died.
   */
  async revokeOthers(userId: string, keepSessionId: string | null): Promise<number> {
    // RETURNING, so the sessions whose push registration ends are exactly the rows THIS delete
    // removed - not a read taken before it, which a concurrent sign-in or revocation could change.
    return this.endSessions('revoked-others', async (repo) => {
      const qb = repo
        .createQueryBuilder()
        .delete()
        .from(AuthSession)
        .where('"userId" = :userId', {
          userId,
        })
        .returning(['id', 'userId', 'deviceId']);
      if (keepSessionId) qb.andWhere('id != :keep', { keep: keepSessionId });
      const res = await qb.execute();
      // Each ending is by session, so the kept session's registration is never reached.
      return { ended: (res.raw ?? []) as EndedSession[], result: res.affected ?? 0 };
    });
  }

  /**
   * Ends every session of `userId` BOUND to `deviceId` (`auth_sessions."deviceId"`, written by
   * {@link bindDevice}) except `exceptSessionId`, recording each one's push ending in the same
   * transaction - the server-side half of an owner revoking a device, asked by chat-delivery once
   * the device's ban is recorded, so a revocation no longer depends on the panel's second request.
   *
   * `exceptSessionId` is the CALLER's own session: whoever deletes a device never signs itself out
   * by doing so (an install whose identity rotation is still bound to the id it abandoned included).
   * What it does not reach, stated: a session bound to NO device (opened, never unlocked) or bound
   * to another id - those are ended only by the panel's own session revocation. Returns how many
   * ended; idempotent (a second call ends nothing).
   *
   * EACH ENDED SESSION IS RECORDED AS ENDED BY THIS REVOCATION (`device_revoked_sessions`), in the
   * same transaction, so the device's next refresh is refused as `device-revoked` ({@link rotate})
   * rather than as a session that merely ended - the device's only way to learn it was revoked once
   * the credential it would ask with is gone.
   */
  async endDeviceSessions(
    userId: string,
    deviceId: string,
    exceptSessionId: string | null
  ): Promise<number> {
    return this.endSessions('revoked-by-owner', async (repo, manager) => {
      const qb = repo
        .createQueryBuilder()
        .delete()
        .from(AuthSession)
        .where('"userId" = :userId AND "deviceId" = :deviceId', { userId, deviceId })
        .returning(['id', 'userId', 'deviceId']);
      if (exceptSessionId) qb.andWhere('id != :except', { except: exceptSessionId });
      const res = await qb.execute();
      const ended = (res.raw ?? []) as EndedSession[];
      if (ended.length > 0) {
        await manager
          .getRepository(DeviceRevokedSession)
          .insert(ended.map((row) => ({ sessionId: row.id, userId, deviceId })));
      }
      return { ended, result: ended.length };
    });
  }

  /**
   * The device id session `sessionId` OF `userId` is bound to ({@link bindDevice}), or null when it
   * is bound to none, does not exist, or belongs to someone else. The owner's device delete reads it
   * to refuse banning its own device.
   */
  async boundDevice(userId: string, sessionId: string): Promise<string | null> {
    const row = await this.sessions.findOne({
      where: { id: sessionId, userId },
      select: { deviceId: true },
    });
    return row?.deviceId ?? null;
  }

  /** Live sessions of a user, most recently used first. Expired rows are filtered out, not waited on. */
  async listForUser(userId: string): Promise<SessionSummary[]> {
    const rows = await this.sessions.find({
      where: { userId },
      order: { lastUsedAt: 'DESC' },
    });
    const now = Date.now();
    return rows
      .filter((row) => row.expiresAt.getTime() > now)
      .map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
        expiresAt: row.expiresAt,
        userAgent: row.userAgent ?? null,
        lastIp: row.lastIp ?? null,
        deviceId: row.deviceId ?? null,
      }));
  }

  /**
   * Drops rows past their idle deadline, and the device-revocation records no refresh token can ask
   * about any more. Idempotent, so concurrent replicas may both run it.
   *
   * A record is read only by a refresh whose token VERIFIED, and a token naming the session expires
   * at most `SESSION_TTL_SECONDS` after its last rotation, which preceded `endedAt`. Past that (plus
   * skew) the token's own `exp` refuses it before the session is looked up - a proof that the record
   * is unreachable, not a guess about how long it is useful.
   */
  async deleteExpired(): Promise<number> {
    try {
      const now = Date.now();
      const res = await this.sessions.delete({
        expiresAt: LessThan(new Date(now)),
      });
      const removed = res.affected ?? 0;
      if (removed > 0) this.logger.debug(`Swept ${removed} expired session(s)`);
      const unreachable = await this.revokedSessions.delete({
        endedAt: LessThan(new Date(now - (SESSION_TTL_SECONDS + CREDENTIAL_SKEW_SECONDS) * 1000)),
      });
      if ((unreachable.affected ?? 0) > 0) {
        this.logger.debug(
          `Swept ${unreachable.affected} device-revocation record(s) no refresh token can reach`
        );
      }
      return removed;
    } catch (e) {
      // Housekeeping must never take the service down (e.g. the table is not
      // migrated yet on a first boot).
      this.logger.warn(`Session sweep failed: ${e instanceof Error ? e.message : String(e)}`);
      return 0;
    }
  }
}

/** Idle deadline for a session touched at `from`. */
function expiryFrom(from: Date): Date {
  return new Date(from.getTime() + SESSION_TTL_SECONDS * 1000);
}

/** Keeps the stored User-Agent inside the column, and normalises "absent" to null. */
function truncateUserAgent(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 255);
}
