import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { socialUrl } from '../internal/service-urls';
import { internalSocialRequestConfig } from '../payment/social-internal-client';
import {
  BIO_SCOPE_REFUSAL_CODES,
  BioErasureOutOfScopeError,
  BioErasureScopeUnavailableError,
} from './bio-erasure.errors';
import { BioErasureNoticeService } from './bio-erasure-notice.service';
import type { BioErasureActorRole, BioErasurePlace } from './entities/bio-erasure.entity';
import { UsersService } from './users.service';

/** The internal route on social-service that answers whether a moderator moderates a person. */
export function internalMayModerateUserUrl(targetUserId: string): string {
  return socialUrl(`internal/moderation/users/${encodeURIComponent(targetUserId)}/may-moderate`);
}

/** Who erases, over whom, and why (the reason is required: it is recorded with the erased text). */
export interface BioErasure {
  actorId: string;
  isGlobalAdmin: boolean;
  targetId: string;
  reason: string;
  /** The dialog told the moderator the person reads the reason; false sends the notice without it. */
  reasonShown: boolean;
}

/**
 * A moderator's erasure of a person's bio (owner, 2026-11-15, decision 16: ERASED, never rewritten).
 *
 * The platform admin is global. A BDE moderator is judged by social-service - the ONE predicate
 * `mayModerateUser`, asked over the internal channel and never re-implemented here: core-service
 * holds no association membership, so a copy would drift from the mute's. Permission is granted ONLY
 * on a `200 { allowed: true }`; its typed refusal is forwarded; ANYTHING else is "could not ask" (503),
 * since a failure to ask is not "yes".
 *
 * RECORDED AND RECOVERABLE (lead, 2026-11-30): the erased text, the actor, their role and the reason are
 * written to `bio_erasures` in the same transaction as the erasure (`UsersService.eraseBio`).
 *
 * THE PERSON IS TOLD (decision 14): once committed, `BioErasureNoticeService` asks social-service to write
 * the notice (the place and the reason, never the actor) and retries it from `toldAt`.
 */
@Injectable()
export class BioErasureService {
  private readonly logger = new Logger(BioErasureService.name);

  constructor(
    private readonly users: UsersService,
    private readonly notice: BioErasureNoticeService
  ) {}

  /** Erases the bio of `erasure.targetId`, or throws a typed refusal; answers nothing on success. */
  async erase(erasure: BioErasure): Promise<void> {
    const { isGlobalAdmin, reason, reasonShown } = erasure;
    // Canonical spelling, as social-service compares and stores ids: an uppercase id is the same person.
    const actorId = erasure.actorId.trim().toLowerCase();
    const targetId = erasure.targetId.trim().toLowerCase();
    const actorRole: BioErasureActorRole = isGlobalAdmin ? 'platform-admin' : 'bde-moderator';
    this.logger.debug(`[BIO_ERASURE] asked actor=${actorId} role=${actorRole} target=${targetId}`);
    // The PLACE the actor acts from is captured NOW, with the act: the platform for an admin, else what
    // social-service answered with its scope verdict.
    const place: BioErasurePlace = isGlobalAdmin
      ? { kind: 'platform', name: null }
      : await this.assertModeratesUser(actorId, targetId);
    const erased = await this.users.eraseBio(targetId, {
      actorId,
      actorRole,
      reason,
      place,
      reasonShown,
    });
    // Full ids and the role, NEVER the bio text: the text lives only in the `bio_erasures` row.
    this.logger.log(
      `[BIO_ERASURE] ${erased ? 'erased' : 'nothing to erase'} actor=${actorId} role=${actorRole} target=${targetId} reasonChars=${reason.length}`
    );
    // The person is told AFTER the commit, from durable state (`bio_erasures.toldAt`), and never on the
    // moderator's wait: a lost call stays owed for the hourly pass. `tellPending` logs its own failures.
    if (erased) {
      void this.notice.tellPending(targetId).catch((e: unknown) => {
        this.logger.error(
          `[BIO_ERASURE] notice pass failed: ${e instanceof Error ? e.message : String(e)}`
        );
      });
    }
  }

  /**
   * Asks social-service; returns the place the moderator acts from only on `200 { allowed: true }`, else
   * throws the forwarded 403 or a 503. A verdict with no readable place is still a permission (the
   * notice then says "moderation"), logged at warn: it is contract drift, not a refusal.
   */
  private async assertModeratesUser(
    moderatorId: string,
    targetId: string
  ): Promise<BioErasurePlace> {
    let status: number;
    let data: unknown;
    try {
      const res = await axios.post<unknown>(
        internalMayModerateUserUrl(targetId),
        { moderatorId },
        { ...internalSocialRequestConfig(), timeout: 5_000 }
      );
      status = res.status;
      data = res.data;
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 403) {
        const code = (err.response.data as { code?: unknown } | undefined)?.code;
        if (typeof code === 'string' && BIO_SCOPE_REFUSAL_CODES.includes(code)) {
          const message = (err.response.data as { message?: unknown }).message;
          this.logger.log(
            `[BIO_ERASURE] refused by scope actor=${moderatorId} target=${targetId} code=${code}`
          );
          throw new BioErasureOutOfScopeError(
            code,
            typeof message === 'string' ? message : 'Outside the spaces you moderate'
          );
        }
        // A 403 with no known code is no verdict on the scope: a bad internal secret, a WAF. It
        // ACCUSES a misconfiguration, so it is an error and an unanswered question.
        this.logger.error(
          `[BIO_ERASURE] social-service answered 403 with no moderation code (internal secret or proxy misconfigured?) code=${typeof code === 'string' ? code : 'none'}`
        );
        throw new BioErasureScopeUnavailableError('status=403 without a moderation code');
      }
      const detail = axios.isAxiosError(err)
        ? `status=${err.response?.status ?? 'none'} code=${err.code ?? 'none'}`
        : 'unexpected error';
      this.logger.error(`[BIO_ERASURE] scope question unanswered: ${detail}`);
      throw new BioErasureScopeUnavailableError(detail);
    }
    if (status === 200 && (data as { allowed?: unknown } | null | undefined)?.allowed === true) {
      const place = (data as { place?: { kind?: unknown; name?: unknown } | null }).place;
      if (place && typeof place.kind === 'string') {
        return { kind: place.kind, name: typeof place.name === 'string' ? place.name : null };
      }
      this.logger.warn(
        `[BIO_ERASURE] scope verdict carried no place actor=${moderatorId} target=${targetId} (older social-service?)`
      );
      return null;
    }
    this.logger.error(
      `[BIO_ERASURE] scope answer is not a verdict status=${status} - refusing (contract drift between the two services?)`
    );
    throw new BioErasureScopeUnavailableError(`unexpected answer status=${status}`);
  }
}
