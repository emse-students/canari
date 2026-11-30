import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { socialUrl } from '../internal/service-urls';
import { internalSocialRequestConfig } from '../payment/social-internal-client';
import { BioErasureOutOfScopeError, BioErasureScopeUnavailableError } from './bio-erasure.errors';
import { UsersService } from './users.service';

/** The internal route on social-service that answers whether a moderator moderates a person. */
export function internalMayModerateUserUrl(targetUserId: string): string {
  return socialUrl(`internal/moderation/users/${encodeURIComponent(targetUserId)}/may-moderate`);
}

/** Who erases, over whom, and why (the reason is held for the journal, never stored on the row). */
export interface BioErasure {
  actorId: string;
  isGlobalAdmin: boolean;
  targetId: string;
  reason?: string;
}

/**
 * A moderator's erasure of a person's bio (owner, 2026-11-15, decision 16: ERASED, never rewritten).
 *
 * The platform admin is global. A BDE moderator is judged by social-service - the ONE predicate
 * `mayModerateUser`, asked over the internal channel and never re-implemented here: core-service
 * holds no association membership, so a copy would drift from the mute's. Its typed refusal is
 * forwarded as is; no answer at all refuses the erasure (503), since a failure to ask is not "yes".
 */
@Injectable()
export class BioErasureService {
  private readonly logger = new Logger(BioErasureService.name);

  constructor(private readonly users: UsersService) {}

  /** Erases the bio of `erasure.targetId`, or throws a typed refusal; answers nothing on success. */
  async erase(erasure: BioErasure): Promise<void> {
    const { actorId, isGlobalAdmin, targetId, reason } = erasure;
    const actor = actorId.slice(0, 8);
    const target = targetId.slice(0, 8);
    this.logger.debug(`[BIO_ERASURE] asked actor=${actor} target=${target} admin=${isGlobalAdmin}`);
    if (!isGlobalAdmin) await this.assertModeratesUser(actorId, targetId);
    await this.users.eraseBio(targetId);
    this.logger.log(
      `[BIO_ERASURE] erased actor=${actor} target=${target} via=${isGlobalAdmin ? 'admin' : 'bde'} reasonChars=${reason?.length ?? 0}`
    );
  }

  /** Asks social-service; returns on `200`, throws the forwarded 403 or a 503. */
  private async assertModeratesUser(moderatorId: string, targetId: string): Promise<void> {
    try {
      await axios.post(
        internalMayModerateUserUrl(targetId),
        { moderatorId },
        { ...internalSocialRequestConfig(), timeout: 5_000 }
      );
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 403) {
        const body = err.response.data as { code?: unknown; message?: unknown } | undefined;
        const code = typeof body?.code === 'string' ? body.code : 'MODERATOR_REQUIRED';
        this.logger.log(
          `[BIO_ERASURE] refused by scope actor=${moderatorId.slice(0, 8)} target=${targetId.slice(0, 8)} code=${code}`
        );
        throw new BioErasureOutOfScopeError(
          code,
          typeof body?.message === 'string' ? body.message : 'Outside the spaces you moderate'
        );
      }
      const detail = axios.isAxiosError(err)
        ? `status=${err.response?.status ?? 'none'} code=${err.code ?? 'none'}`
        : 'unexpected error';
      this.logger.error(`[BIO_ERASURE] scope question unanswered: ${detail}`);
      throw new BioErasureScopeUnavailableError(detail);
    }
  }
}
