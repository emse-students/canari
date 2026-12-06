import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as crypto from 'crypto';
import { PushToken } from '../entities/push-token.entity';
import { sanitizeQueryValue } from '../utils/sanitize';
import { claimAccusation, REPORT_KINDS } from '../utils/report-accusations';

/**
 * The request field {@link PushSecretGuard} writes once the PushSecret is proven: the user it
 * authenticated, for the guards after it (the per-user throttler). Never read from the client.
 */
export const PUSH_SECRET_USER = 'pushSecretUserId';
/** The device {@link PushSecretGuard} proved, beside its user: the same pair, never re-read. */
export const PUSH_SECRET_DEVICE = 'pushSecretDeviceId';

/**
 * The `error` every refusal of a PushSecret is typed with. A native background sender reads it to
 * tell "this DEVICE's credential is refused, nothing it holds will go" from a refusal of one frame
 * (`QueuedSendAnswer.kt`, `CREDENTIAL_REFUSED`) - a type, never the prose beside it.
 */
export const PUSH_SECRET_REJECTED = 'push_secret_rejected';

/** The `403` a refused PushSecret answers: typed by {@link PUSH_SECRET_REJECTED}. */
export function pushSecretRefusal(message: string): ForbiddenException {
  return new ForbiddenException({ error: PUSH_SECRET_REJECTED, message });
}

/**
 * What the server durably knows about a device whose push row is missing: whether the session that
 * registered it still lives, and the build it last stated. Read ONLY on the refusal path.
 */
export interface MissingRowEvidence {
  /** `true`/`false` from `auth_sessions`; `null` when the read itself failed. */
  sessionLive: boolean | null;
  build: string;
}

/**
 * Reads the evidence that tells the two causes of `no_stored_secret` apart, from durable state.
 *
 * THE TWO CAUSES. A device whose SESSION ended (replay, revocation, idle expiry, sign-out elsewhere)
 * has its push registration deleted by the session end (`endSessionPushRegistration`), while its
 * background workers still hold the secret and call with it: the refusal is the typed, expected
 * answer, and the device registers afresh at its next sign-in. A device whose session is LIVE and
 * whose row is missing lost it to something else (a token the provider called gone, an eviction,
 * the 90-day sweep) - that is worth a WARN and the build that did it. The fact that separates them is
 * the session row, so it is read, never inferred from the refusal. A failed read is logged and
 * answers `null`, which stays a WARN: the evidence was lost, not the defect excluded.
 */
export async function readMissingRowEvidence(
  pushTokenRepo: Repository<PushToken>,
  logger: Logger,
  userId: string,
  deviceId: string
): Promise<MissingRowEvidence> {
  try {
    const rows = (await pushTokenRepo.manager.query(
      `SELECT EXISTS (SELECT 1 FROM auth_sessions s
                       WHERE s."userId" = $1 AND s."deviceId" = $2 AND s."expiresAt" > now()) AS "sessionLive",
              (SELECT k."deviceAppVersion" FROM key_package k
                WHERE k."userId" = $1 AND k."deviceId" = $2) AS build`,
      [userId, deviceId]
    )) as Array<{ sessionLive: boolean; build: string | null }>;
    return { sessionLive: rows[0]?.sessionLive ?? false, build: rows[0]?.build ?? 'unstated' };
  } catch (e) {
    logger.warn(
      `[PUSH_SECRET] the evidence for a missing row could not be read user=${userId} device=${deviceId}: ${String(e)}`
    );
    return { sessionLive: null, build: 'unread' };
  }
}

/**
 * The one INFO line of a refusal whose session ended, once per device and episode. A ledger that
 * cannot be written is logged and the line is printed anyway: the evidence is never lost to save a line.
 */
async function logSessionEndedRefusalOnce(
  pushTokenRepo: Repository<PushToken>,
  logger: Logger,
  line: string,
  userId: string,
  deviceId: string,
  evidence: MissingRowEvidence
): Promise<void> {
  let first = true;
  try {
    first = await claimAccusation(
      pushTokenRepo.manager,
      REPORT_KINDS.pushSecretRefused,
      `${userId}/${deviceId}`,
      'session-ended'
    );
  } catch (e) {
    logger.warn(`[PUSH_SECRET] the once-per-episode ledger could not be written: ${String(e)}`);
  }
  if (first) {
    logger.log(
      `${line} session=ended build=${evidence.build} (expected: its session ended; said once until it registers again)`
    );
  }
}

/**
 * Verifies a `PushSecret` header against the secret stored for `userId:deviceId`, and throws a
 * `403` typed {@link PUSH_SECRET_REJECTED} on any failure. THE one implementation: the push
 * controller's routes and {@link PushSecretGuard} both call it.
 *
 * A legacy plaintext secret is accepted once and migrated to its SHA-256 on the spot.
 */
export async function verifyPushSecret(
  pushTokenRepo: Repository<PushToken>,
  logger: Logger,
  authHeader: string | undefined,
  userId: string,
  deviceId: string
): Promise<void> {
  const secret = authHeader?.startsWith('PushSecret ')
    ? authHeader.slice('PushSecret '.length).trim()
    : null;
  if (!secret) {
    logger.warn(`[PUSH_SECRET] rejected user=${userId} device=${deviceId} reason=header_missing`);
    throw pushSecretRefusal('PushSecret header required');
  }
  const pt = await pushTokenRepo.findOne({ where: { userId, deviceId } });
  const stored = pt?.pushSecret;
  if (!stored) {
    const evidence = await readMissingRowEvidence(pushTokenRepo, logger, userId, deviceId);
    const line = `[PUSH_SECRET] rejected user=${userId} device=${deviceId} reason=no_stored_secret`;
    if (evidence.sessionLive === false) {
      // EXPECTED: the session ended and took the registration with it; nothing to fix, the device
      // registers afresh at its next sign-in. Said ONCE per device per episode (ledger, released by
      // the device's next registration): a caller that keeps asking after the typed refusal must not
      // turn one fact into a line per call.
      await logSessionEndedRefusalOnce(pushTokenRepo, logger, line, userId, deviceId, evidence);
    } else {
      logger.warn(
        `${line} session=${evidence.sessionLive === null ? 'unread' : 'live'} build=${evidence.build}`
      );
    }
    throw pushSecretRefusal('Invalid push secret');
  }

  // Try SHA-256 hash first (new format)
  const hashed = crypto.createHash('sha256').update(secret).digest('hex');
  if (stored.length === hashed.length) {
    try {
      if (crypto.timingSafeEqual(Buffer.from(stored, 'utf8'), Buffer.from(hashed, 'utf8'))) {
        return; // OK - new format
      }
    } catch {
      /* fall through */
    }
  }

  // Legacy plaintext, backward-compatible and migrated on first sight.
  try {
    if (
      stored.length === secret.length &&
      crypto.timingSafeEqual(Buffer.from(stored, 'utf8'), Buffer.from(secret, 'utf8'))
    ) {
      await pushTokenRepo.update({ userId, deviceId }, { pushSecret: hashed });
      logger.log(`[PUSH_SECRET] migrated to hash for ${userId}:${deviceId}`);
      return; // OK - legacy format, now migrated
    }
  } catch {
    /* fall through */
  }

  logger.warn(`[PUSH_SECRET] rejected user=${userId} device=${deviceId} reason=mismatch`);
  throw pushSecretRefusal('Invalid push secret');
}

/**
 * Proves the PushSecret of a route that names the device (`userId`, `deviceId`) - in its BODY, or
 * in its QUERY for a GET (`mls/push/wake`) - BEFORE any
 * guard that counts per user - so a quota is spent only by the device that holds the secret, and a
 * stranger naming someone's ids is refused before it can exhaust theirs.
 */
@Injectable()
export class PushSecretGuard implements CanActivate {
  private readonly logger = new Logger(PushSecretGuard.name);

  constructor(
    @InjectRepository(PushToken)
    private readonly pushTokenRepo: Repository<PushToken>
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Record<string, unknown>>();
    const headers = (req.headers ?? {}) as Record<string, string | undefined>;
    // A GET has no body: its route names the device in the query. Every other verb, in the body.
    // One source per verb, never a merge - a guard that proved one pair while the handler read the
    // other would open the second pair's queue.
    const source = ((req.method === 'GET' ? req.query : req.body) ?? {}) as Record<string, unknown>;
    const userId = sanitizeQueryValue(source.userId ?? '', 'userId');
    const deviceId = sanitizeQueryValue(source.deviceId ?? '', 'deviceId');
    await verifyPushSecret(
      this.pushTokenRepo,
      this.logger,
      headers.authorization,
      userId,
      deviceId
    );
    req[PUSH_SECRET_USER] = userId.toLowerCase();
    req[PUSH_SECRET_DEVICE] = deviceId;
    return true;
  }
}
