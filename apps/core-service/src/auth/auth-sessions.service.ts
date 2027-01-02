import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, LessThan, Repository } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { AuthSession } from './entities/auth-session.entity';
import { DeviceRevokedSession } from './entities/device-revoked-session.entity';
import { CREDENTIAL_SKEW_SECONDS } from './token-lifetimes';
import { EndedSession, SessionEndCause, SessionPushEndService } from './session-push-end.service';

/** Idle lifetime of a session. Every successful refresh pushes the deadline forward. */
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/** How many of an account's newest sessions a refused refresh lists as evidence. */
const REFUSAL_EVIDENCE_SESSIONS = 5;

/** What the presented refresh token says about itself, for the report of a refusal only. */
export interface PresentedCredential {
  /** The token's subject, as signed by this service. */
  userId: string;
  /** When the token was signed (`iat`): its last rotation. Null when it carries none. */
  issuedAt: Date | null;
}

/**
 * Lifetime of a PASSING-COMPUTER session ({@link AuthSession.visitor}, owner decision of 2026-12-03),
 * ABSOLUTE: counted from the sign-in, and no refresh moves it (review of #4427). An idle window alone
 * let an open tab, or a browser that restores its session cookies at restart, keep the session for
 * ever by refreshing hourly. Past it the session is ended by the hourly sweep - and with it, its device
 * (docs/wiki/visitor-sign-in.md). The ending is the credential's own deadline: every refresh token of
 * the session carries the SAME `exp` ({@link AuthSessionsService.rotate}), so past it no refresh can
 * succeed and nothing this device holds can act again - a proof, not a guess. Twelve hours covers a
 * day of classes on a borrowed laptop.
 */
export const VISITOR_SESSION_TTL_SECONDS = 12 * 60 * 60;

/**
 * The window a session is opened with, by its one distinguishing fact: idle for an ordinary session
 * (every refresh moves it), absolute for a passing one (nothing moves it).
 */
export function sessionTtlSeconds(visitor: boolean): number {
  return visitor ? VISITOR_SESSION_TTL_SECONDS : SESSION_TTL_SECONDS;
}

/**
 * What the CLIENT declares on its refresh (`receipt=1`), read as a LABEL on every answer and replay
 * line - never as a rule. Since 2026-12-06 both are judged by one rule ({@link isPreviousTokenAnswerable}),
 * and the label says which builds a line came from (docs/wiki/sessions.md, "One rule for every client").
 *
 * - `receipt`: the client publishes its access token only once the rotated refresh token is durable,
 *   and its web tabs refresh one at a time under a Web Lock, so the use of that access token PROVES
 *   the receipt.
 * - `clock`: a client that does not declare it - a web tab still running a bundle loaded before
 *   1.8.7, or a native build older than it. Named after the 60 s clock it was once judged by alone.
 *   For such a build a use of the access token proves RECEIPT, not durability: it published the token
 *   before its awaited write, so a receipt followed by a lost write is a replay past the floor.
 */
export type RefreshProtocol = 'receipt' | 'clock';

/**
 * The FLOOR of the previous token's answer: for this long after the rotation it is answered whatever
 * the receipt - the window every release before the receipt answered, so no client, declaring or not,
 * is ever judged more strictly than it was then. Past it, only the receipt decides.
 */
export const LEGACY_ROTATION_GRACE_SECONDS = 60;

/**
 * A refresh presenting the CURRENT token does not rotate while the last rotation is younger than
 * this (owner decision, 2026-12-21; KILL-2 in docs/wiki/sessions.md). Why: every start is a refresh
 * and every refresh used to rotate, so a browser killed without a clean shutdown inside the window
 * relaunched with a cookie file one or two generations behind and was signed out as a replay. Not
 * rotating keeps the credential the client already holds valid, so it cannot fall two generations
 * behind inside it. Equal to the previous-token floor on purpose: the two windows then describe one
 * period in which the session's token is not changing under its holder.
 * It only SKIPS issuing a new token: a token that is not the current one is judged exactly as before,
 * PER REQUEST. Across a sequence the window does change one thing: a token that a second owner refresh
 * inside the window would have made "older" (a replay) stays "previous" (answerable) until 60 s after
 * `rotatedAt`, bounded by this same window.
 */
export const MIN_ROTATION_INTERVAL_SECONDS = 60;

/**
 * Whether `presented` is the `jti` the session's last rotation replaced AND is still answered. ONE
 * predicate for every caller that accepts that token: the refresh itself, and a restore-key
 * registration racing it (docs/wiki/account-restore.md).
 *
 * THE GRACE ENDS ON A FACT, NEVER ON A CLOCK (docs/wiki/sessions.md, "The previous token is answered
 * until the current one is proven received"). A rotation's answer can be lost - a phone suspended with
 * the request in flight, a deadline that abandoned it - and the client then comes back, minutes or days
 * later, with the token it sent. Until the token that rotation issued has been USED
 * ({@link AuthSession.tokenReceivedAt}, written by {@link AuthSessionsService.isLive} from the access
 * token minted beside it), nobody is known to hold it, and the previous token's holder is answered with
 * it. From that use on - and once the 60 s every release answered have passed - a second holder of
 * the previous token is a fork, and a replay as before.
 *
 * ONE RULE WHATEVER THE CLIENT DECLARES (2026-12-06). Until then an undeclared client kept the bare
 * 60 s clock, and production's first 35 h on 1.8.7 measured what that cost: six sign-outs, every one
 * `protocol=clock currentReceivedAgo=never` from a native build older than the protocol - the lost
 * answer this rule exists for. The rule is never stricter than the clock (the floor), so no undeclared
 * client loses an answer it had; and it is no wider than what ANY holder already gets by sending
 * `receipt=1`, so applying it to all buys a holder of a stolen previous token nothing.
 */
export function isPreviousTokenAnswerable(
  row: Pick<AuthSession, 'previousTokenId' | 'tokenReceivedAt' | 'rotatedAt'>,
  presented: string,
  now: Date
): boolean {
  if (row.previousTokenId === null || row.previousTokenId === undefined) return false;
  if (row.previousTokenId !== presented) return false;
  const insideClock =
    row.rotatedAt !== null &&
    row.rotatedAt !== undefined &&
    now.getTime() - row.rotatedAt.getTime() <= LEGACY_ROTATION_GRACE_SECONDS * 1000;
  // NEVER SHORTER THAN THE CLOCK: a tab that does not refresh under the lock (an old bundle) may rotate
  // and USE its answer while another tab presents the same previous token. The receipt alone would call
  // that a replay where every release answered it.
  return !isCurrentTokenReceived(row) || insideClock;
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
 * policy promises IP logs are kept 90 days at most. Every write of `lastIp` on an ordinary session
 * moves `expiresAt` to `SESSION_TTL_SECONDS` later in the same statement, so a stored IP is never
 * older than the TTL plus this interval: 30 days and 1 hour, with no job of its own
 * (docs/wiki/infrastructure/logging.md, "the 90-day ceiling"). A PASSING session's `lastIp` write
 * does not move its `expiresAt`, which is at most `VISITOR_SESSION_TTL_SECONDS` after the sign-in,
 * so its IP is kept 12 hours and 1 hour at most - the 90-day bound holds there too.
 */
export const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * The one WHERE of the receipt write: the token named is still current, and no receipt recorded since
 * its rotation ({@link isCurrentTokenReceived}).
 * Exported so the in-memory spec can recognise it.
 */
export const RECEIPT_WHERE =
  'id = :id AND "tokenId" = :tokenId AND ("tokenReceivedAt" IS NULL OR "tokenReceivedAt" < "rotatedAt")';

/**
 * The one WHERE of the rotating UPDATE: the presented token is current, the session is live, and the
 * last rotation is at least {@link MIN_ROTATION_INTERVAL_SECONDS} old (or there was none). Exported
 * so the in-memory spec can recognise it.
 */
export const ROTATE_WHERE =
  'id = :id AND "tokenId" = :presented AND "expiresAt" > :now AND ("rotatedAt" IS NULL OR "rotatedAt" <= :rotatedBefore)';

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
  | { status: 'rotated'; tokenId: string; expiresAt: Date; visitor: boolean }
  /**
   * The presented `jti` was the previous one and the current token has not been proven received: hand
   * back the current token unchanged (the SAME `jti`, never a new one).
   */
  | { status: 'reissued'; tokenId: string; expiresAt: Date; visitor: boolean }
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
  /** A passing-computer sign-in: its device ends with it (docs/wiki/visitor-sign-in.md). */
  visitor: boolean;
}

/** What a fresh login says about itself beyond the client facts. */
export interface SessionOptions {
  /** The person ticked "ordinateur de passage" at sign-in ({@link AuthSession.visitor}). */
  visitor?: boolean;
}

/**
 * What a device binding answers ({@link AuthSessionsService.bindDevice}), classified where it is
 * decided so the client acts on the reason, never on a status alone (review of #4427):
 * - `bound`: the session names the device.
 * - `no-session` / `unusable-device-id`: nothing to bind (the 404 the client reads as "session gone").
 * - `device-retiring`: a retirement of this device is queued - the client resets it, enrols a new one.
 * - `device-held-durably`: a passing session asked for a device an ordinary live session holds.
 * - `passing-device-fixed`: a passing session already names another device, for its whole life.
 */
export type BindOutcome =
  | 'bound'
  | 'no-session'
  | 'unusable-device-id'
  | 'device-retiring'
  | 'device-held-durably'
  | 'passing-device-fixed';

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
    client: SessionClientInfo = {},
    options: SessionOptions = {}
  ): Promise<{ sessionId: string; tokenId: string; expiresAt: Date }> {
    const now = new Date();
    const visitor = options.visitor === true;
    const row = this.sessions.create({
      id: randomUUID(),
      userId,
      tokenId: randomUUID(),
      previousTokenId: null,
      rotatedAt: null,
      createdAt: now,
      lastUsedAt: now,
      // A passing deadline is signed into every refresh token's `exp`, which is in seconds.
      expiresAt: visitor ? toWholeSeconds(expiryFrom(now, true)) : expiryFrom(now, false),
      userAgent: truncateUserAgent(client.userAgent),
      lastIp: client.ip ?? null,
      visitor,
    });
    const saved = await this.sessions.save(row);
    if (visitor) {
      this.logger.log(
        `[VISITOR] session opened sid=${saved.id} user=${userId.slice(0, 8)} - a passing computer: ` +
          `lifetime ${VISITOR_SESSION_TTL_SECONDS}s from now, its device ends with it`
      );
    } else {
      this.logger.debug(`Session opened sid=${saved.id} user=${userId}`);
    }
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
   *
   * A PASSING-COMPUTER row keeps its deadline, and THE ROW DECIDES IT, never the presented token
   * (review of #4427): the rotating UPDATE itself leaves `expiresAt` alone when `visitor` is set, and
   * RETURNS the deadline and the flag, so the caller signs the next token from durable state at no
   * extra read. A token signed by an older release carries no `vis` claim - a rolling deploy, a
   * rollback - and trusting the claim would have moved a passing row to the ordinary idle window.
   */
  async rotate(
    sessionId: string,
    presentedTokenId: string,
    protocol: RefreshProtocol,
    client: SessionClientInfo = {},
    presented?: PresentedCredential
  ): Promise<RotateResult> {
    const now = new Date();
    const nextExpiresAt = expiryFrom(now, false);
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
        // An ordinary session's idle window moves; a passing one's absolute deadline does not.
        expiresAt: () => ROTATED_EXPIRES_AT,
        userAgent: truncateUserAgent(client.userAgent),
        lastIp: client.ip ?? null,
      })
      // THE MINIMUM INTERVAL IS IN THE WHERE, so two refreshes racing inside the window cannot both
      // rotate: the loser matches nothing and is answered below with the current token.
      .where(ROTATE_WHERE, {
        id: sessionId,
        presented: presentedTokenId,
        now,
        nextExpiresAt,
        rotatedBefore: new Date(now.getTime() - MIN_ROTATION_INTERVAL_SECONDS * 1000),
      })
      .returning(['expiresAt', 'visitor'])
      .execute();

    if (updated.affected === 1) {
      const [kept] = (updated.raw ?? []) as Array<{ expiresAt: Date | string; visitor: boolean }>;
      return {
        status: 'rotated',
        tokenId: nextTokenId,
        expiresAt: kept ? new Date(kept.expiresAt) : nextExpiresAt,
        visitor: kept?.visitor === true,
      };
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
          `Refresh refused sid=${sessionId} user=${revoked.userId.slice(0, 8)} - the session was ended by its owner revoking device ${revoked.deviceId}`
        );
        return { status: 'device-revoked', userId: revoked.userId, deviceId: revoked.deviceId };
      }
    }
    if (!row || row.expiresAt.getTime() <= now.getTime()) {
      // The caller signs the device out on this answer, so it names which of the two it was. A
      // missing row is a revocation - or a database replaced under the session, as dev's refresh
      // from production does - and it was the one refusal here that left no line (2026-09-28).
      const evidence = await this.refusedCredentialEvidence(presented, client, now);
      this.logger.warn(
        `Refresh refused sid=${sessionId} - ${row ? 'session expired' : 'no such session'}${evidence}`
      );
      return { status: 'unknown' };
    }

    // THE CURRENT TOKEN, TOO SOON TO ROTATE (KILL-2). The UPDATE matched nothing only because the last
    // rotation is under the minimum interval old (the row is live and the token is current). Answer
    // with the SAME token: no rotation, no write. The presented token is the one the session expects,
    // so this is no replay and no older token is revived - see MIN_ROTATION_INTERVAL_SECONDS.
    if (
      row.tokenId === presentedTokenId &&
      row.rotatedAt !== null &&
      row.rotatedAt !== undefined &&
      now.getTime() - row.rotatedAt.getTime() < MIN_ROTATION_INTERVAL_SECONDS * 1000
    ) {
      this.logger.log(
        `Refresh answered without rotating sid=${sessionId} protocol=${protocol} ip=${client.ip ?? 'unknown'} rotatedAgo=${secondsSince(row.rotatedAt, now)} - the current token was presented inside ${MIN_ROTATION_INTERVAL_SECONDS} s of the last rotation`
      );
      return {
        status: 'reissued',
        tokenId: row.tokenId,
        expiresAt: row.expiresAt,
        visitor: row.visitor === true,
      };
    }

    // AN ANSWER, NOT A WRITE: the row is not touched, so the classification above and a receipt
    // recorded at the same instant serialize either way - this answer is then the one that came first.
    if (isPreviousTokenAnswerable(row, presentedTokenId, now)) {
      // TWO ARMS ANSWER HERE, AND THE LINE NAMES WHICH (dev reading of 2026-12-04: one line for both
      // asserted "never used" eleven seconds after the receipt was recorded).
      if (!isCurrentTokenReceived(row)) {
        // Said at `log`, not `debug`: past a race of two tabs (milliseconds) this is a client that lost
        // the answer of its last rotation and would have been signed out by the 60 s clock this
        // replaced - the count of these lines is what the fix is measured by, and `protocol=` says
        // whether the client was an old build the bare clock judged until 2026-12-06.
        this.logger.log(
          `Refresh answered from the previous token sid=${sessionId} protocol=${protocol} rotatedAgo=${secondsSince(row.rotatedAt, now)} - the current one was never used, so its answer was lost or is still in flight`
        );
      } else if (protocol === 'clock') {
        // The FLOOR, for a client that refreshes without the lock: an old tab racing a sibling that
        // already used its answer, inside the window every release answered.
        this.logger.debug(
          `Concurrent refresh accepted sid=${sessionId} protocol=clock (60 s floor) rotatedAgo=${secondsSince(row.rotatedAt, now)} currentReceivedAgo=${secondsSince(row.tokenReceivedAt, now)}`
        );
      } else {
        // The FLOOR, for a declaring client: the current token WAS used - by an undeclared sibling tab,
        // or by this client's own re-send of a refresh abandoned at its deadline that arrived after.
        // Said at `log`: a declaring client refreshes under the lock, so this is a race the lock did not
        // cover, and the count of these lines is what says whether the floor still earns its keep.
        this.logger.log(
          `Concurrent refresh accepted sid=${sessionId} protocol=receipt (60 s floor) rotatedAgo=${secondsSince(row.rotatedAt, now)} currentReceivedAgo=${secondsSince(row.tokenReceivedAt, now)} - the current one was used, and another holder of the previous token raced it`
        );
      }
      return {
        status: 'reissued',
        tokenId: row.tokenId,
        expiresAt: row.expiresAt,
        visitor: row.visitor === true,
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
      `Refresh token replay detected sid=${sessionId} user=${row.userId.slice(0, 8)} presented=${kind} protocol=${protocol} rotatedAgo=${secondsSince(row.rotatedAt, now)} currentReceivedAgo=${secondsSince(row.tokenReceivedAt, now)} - session revoked`
    );
    return { status: 'replayed' };
  }

  /**
   * What the refusal of a credential whose session is gone carries, so its causes can be told apart
   * (a browser once presented the cookie of ANOTHER session, KILL-2, 2026-10-25): whose it was, how
   * old the presented token is, and that account's newest sessions. A session opened AFTER the token
   * was signed, by the same user agent, means the browser signed in again and then presented an older
   * cookie (its jar went back); none means the session was ended (grep
   * `[PUSH_SESSION_END] ... session=<first 8 of sid>` for the cause) or the database was replaced.
   * Best-effort: a failed read is said and never changes the answer.
   */
  private async refusedCredentialEvidence(
    presented: PresentedCredential | undefined,
    client: SessionClientInfo,
    now: Date
  ): Promise<string> {
    if (!presented) return '';
    const { userId, issuedAt } = presented;
    const head = ` user=${userId.slice(0, 8)} tokenAge=${secondsSince(issuedAt, now)} ip=${client.ip ?? 'unknown'}`;
    try {
      const rows = await this.sessions.find({
        where: { userId },
        select: { id: true, createdAt: true, lastUsedAt: true, userAgent: true },
        order: { createdAt: 'DESC' },
        take: REFUSAL_EVIDENCE_SESSIONS,
      });
      const userAgent = truncateUserAgent(client.userAgent);
      const others = rows.map((other) => {
        const newer = issuedAt && other.createdAt.getTime() > issuedAt.getTime() ? 'yes' : 'no';
        return (
          `${other.id.slice(0, 8)}(createdAgo=${secondsSince(other.createdAt, now)} ` +
          `usedAgo=${secondsSince(other.lastUsedAt, now)} ` +
          `sameUa=${other.userAgent === userAgent ? 'yes' : 'no'} openedAfterToken=${newer})`
        );
      });
      return `${head} userSessions=[${others.join(' ')}]`;
    } catch (e) {
      this.logger.warn(
        `Refusal evidence unreadable user=${userId.slice(0, 8)}: ${e instanceof Error ? e.message : String(e)}`
      );
      return `${head} userSessions=unread`;
    }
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
   * this, such a credential stayed valid for thirty idle days with no trace.
   *
   * Scoped by `userId` as well as `sessionId` so a caller can only ever stamp
   * its own session. One read answers both questions, and the ordinary case -
   * an app restarting against a session that already names its device, with no
   * stray beside it - performs no write at all.
   *
   * Answers a {@link BindOutcome}: `no-session` when no live session of that user has that id, which
   * the caller reports rather than retries (the session is gone and the next request will be answered
   * with a 401 anyway), and a typed refusal for each binding a passing computer forbids.
   */
  async bindDevice(userId: string, sessionId: string, deviceId: string): Promise<BindOutcome> {
    const trimmed = deviceId.trim();
    if (!DEVICE_ID_PATTERN.test(trimmed)) {
      this.logger.warn(
        `Device binding refused sid=${sessionId} user=${userId}: unusable device id ` +
          `(${trimmed.length} chars, outside libs/contracts/device-id.json)`
      );
      return 'unusable-device-id';
    }
    // THE ORDINARY RESTART WRITES NOTHING AND LOCKS NOTHING: a session that already names this device
    // with no other session claiming it. One read; the drain's re-read sees this session as the
    // device's holder, so no lock is owed for a binding that does not change.
    const settled = await this.sessions.find({
      where: [
        { id: sessionId, userId },
        { userId, deviceId: trimmed },
      ],
      select: { id: true, deviceId: true },
    });
    if (settled.length === 1 && settled[0].id === sessionId && settled[0].deviceId === trimmed) {
      return 'bound';
    }

    // EVERYTHING ELSE IN ONE TRANSACTION, UNDER THE DEVICE'S LOCK (review of #4427). The outbox's
    // retirement takes the same lock for its re-read and its call (`SessionPushEndService.lockDevice`),
    // so a binding and a retirement of one device are serialised: the binding either commits before the
    // re-read (which then sees its holder and skips) or reads the queued retirement after it (and is
    // refused). A race that would heal is not left to heal.
    let ended = 0;
    let passingEnded = 0;
    const outcome = await this.endSessions<BindOutcome>('device-rebound', async (repo, manager) => {
      await this.pushEnd.lockDevice(manager, userId, trimmed);
      // Our own row and every session already claiming this device, in one query.
      const rows = await repo.find({
        where: [
          { id: sessionId, userId },
          { userId, deviceId: trimmed },
        ],
        select: { id: true, userId: true, deviceId: true, visitor: true, expiresAt: true },
      });
      const own = rows.find((row) => row.id === sessionId);
      if (!own) {
        this.logger.warn(`Device binding refused sid=${sessionId} user=${userId}: no such session`);
        return { ended: [], result: 'no-session' };
      }
      // A PASSING SESSION NAMES ONE DEVICE FOR ITS WHOLE LIFE: its ending retires the device it names,
      // so a re-bind would leave the first device - already published - to nobody.
      if (own.visitor === true && own.deviceId && own.deviceId !== trimmed) {
        this.logger.warn(
          `[VISITOR] Device binding refused sid=${sessionId} user=${userId.slice(0, 8)}: the passing ` +
            `session already names device ${own.deviceId}, never another (${trimmed})`
        );
        return { ended: [], result: 'passing-device-fixed' };
      }
      const strays = rows.filter((row) => row.id !== sessionId);
      // A PASSING SESSION NEVER TAKES A DURABLE DEVICE: an ordinary live session of the account holding
      // it means this browser keeps the account durably. Binding it would end the durable session as
      // a stray, and the passing deadline would then retire the durable device.
      if (own.visitor === true) {
        const now = Date.now();
        const durable = strays.find((row) => row.visitor !== true && row.expiresAt.getTime() > now);
        if (durable) {
          this.logger.warn(
            `[VISITOR] Device binding refused sid=${sessionId} user=${userId.slice(0, 8)}: device ` +
              `${trimmed} is held by ordinary session ${durable.id.slice(0, 8)} - a passing session ` +
              `never takes a durable device`
          );
          return { ended: [], result: 'device-held-durably' };
        }
      }
      // A DEVICE WHOSE RETIREMENT IS QUEUED IS NOT BOUND AGAIN: the ban is coming. Read under the lock.
      if (
        own.deviceId !== trimmed &&
        (await this.pushEnd.retirementPending(manager, userId, trimmed))
      ) {
        this.logger.warn(
          `[VISITOR] Device binding refused sid=${sessionId} user=${userId.slice(0, 8)}: device ` +
            `${trimmed} has a retirement queued - the client resets it and enrols a fresh device`
        );
        return { ended: [], result: 'device-retiring' };
      }
      // Deleted by explicit id rather than by `deviceId`, so the statement cannot reach the session we
      // are about to stamp with that very value.
      //
      // An ORDINARY stray is the one revocation that does not end a push registration: it names the
      // device this very session is being bound to, so the device's registration is the live session's.
      // A PASSING stray is ENDED: its ending is the one the outbox must hear of, and the bound-device
      // check keeps the device itself alive (`SessionPushEndService.deviceStillBound`).
      const passing = strays.filter((row) => row.visitor === true);
      if (strays.length > 0) {
        await repo.delete({ id: In(strays.map((row) => row.id)) });
      }
      if (own.deviceId !== trimmed) {
        await repo.update({ id: sessionId, userId }, { deviceId: trimmed });
      }
      ended = strays.length;
      passingEnded = passing.length;
      return { ended: passing, result: 'bound' };
    });
    if (ended > 0) {
      this.logger.warn(
        `Revoked ${ended} unreachable session(s) claiming device ${trimmed} for user=${userId} ` +
          `(${passingEnded} passing, ended) - kept sid=${sessionId}`
      );
    }
    if (outcome === 'bound')
      this.logger.debug(`Session sid=${sessionId} bound to device ${trimmed}`);
    return outcome;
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
        .returning(['id', 'userId', 'deviceId', 'visitor']);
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
        .returning(['id', 'userId', 'deviceId', 'visitor']);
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
        visitor: row.visitor === true,
      }));
  }

  /**
   * Drops rows past their idle deadline, and the device-revocation records no refresh token can ask
   * about any more. Idempotent, so concurrent replicas may both run it.
   *
   * A PASSING-COMPUTER SESSION PAST ITS DEADLINE IS ENDED, NOT ONLY DROPPED: it goes through
   * {@link endSessions} with cause `expired`, so the device it was bound to is retired in the same
   * transaction's outbox row (docs/wiki/visitor-sign-in.md). The deadline is the credential's own:
   * past it no refresh succeeds, so the device can never act again - the proof the retirement rests
   * on. An ordinary session's expiry still ends nothing on chat-delivery (sessions.md: a member who
   * only reads previews for a week keeps their push).
   *
   * A record is read only by a refresh whose token VERIFIED, and a token naming the session expires
   * at most `SESSION_TTL_SECONDS` after its last rotation, which preceded `endedAt`. Past that (plus
   * skew) the token's own `exp` refuses it before the session is looked up - a proof that the record
   * is unreachable, not a guess about how long it is useful.
   */
  async deleteExpired(): Promise<number> {
    try {
      const now = Date.now();
      const visitorsEnded = await this.endSessions('expired', async (repo) => {
        const qb = repo
          .createQueryBuilder()
          .delete()
          .from(AuthSession)
          .where('"expiresAt" < :now AND visitor = true', { now: new Date(now) })
          .returning(['id', 'userId', 'deviceId', 'visitor']);
        const res = await qb.execute();
        const ended = (res.raw ?? []) as EndedSession[];
        return { ended, result: ended.length };
      });
      if (visitorsEnded > 0) {
        this.logger.log(
          `[VISITOR] ${visitorsEnded} passing-computer session(s) reached their deadline - ended, ` +
            `their devices queued for retirement`
        );
      }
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
function expiryFrom(from: Date, visitor: boolean): Date {
  return new Date(from.getTime() + sessionTtlSeconds(visitor) * 1000);
}

/**
 * `date` ROUNDED DOWN TO THE SECOND, for a PASSING session's deadline at its creation: a refresh
 * token's `exp` is in seconds, and every next token is signed from the row's deadline - a millisecond
 * remainder would make the two differ, and the first rotation would read as moving it (review of
 * #4427). An ordinary session keeps the exact idle window, which the IP bound is stated in.
 */
function toWholeSeconds(date: Date): Date {
  return new Date(date.getTime() - (date.getTime() % 1000));
}

/** The rotating UPDATE's `expiresAt`: moved for an ordinary row, kept for a passing one. */
const ROTATED_EXPIRES_AT = 'CASE WHEN visitor THEN "expiresAt" ELSE :nextExpiresAt END';

/** Keeps the stored User-Agent inside the column, and normalises "absent" to null. */
function truncateUserAgent(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 255);
}
