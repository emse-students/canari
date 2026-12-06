import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import axios from 'axios';
import { DataSource } from 'typeorm';
import { SWEEP_INTERVAL_MS } from '../auth/auth-sessions.service';
import { DELETED_ACCOUNT } from '../account-erasure/erasure-policy';
import { socialUrl } from '../internal/service-urls';
import { internalSocialRequestConfig } from '../payment/social-internal-client';
import type { BioErasureActorRole } from './entities/bio-erasure.entity';

/** The internal route on social-service that writes the notice of an erased bio. */
export function internalBioErasedUrl(targetUserId: string): string {
  return socialUrl(`internal/moderation/users/${encodeURIComponent(targetUserId)}/bio-erased`);
}

/** The answers of that route: a verdict on the notice, any of which closes the question. */
const TOLD_ANSWERS: readonly string[] = ['told', 'already', 'skipped'];

/** How many owed notices one pass asks for; the next pass takes the rest. */
const BATCH = 100;

interface OwedRow {
  id: string;
  targetUserId: string;
  actorUserId: string;
  actorRole: BioErasureActorRole;
  reason: string;
}

/**
 * THE NOTICE OF AN ERASED BIO (owner, 2026-11-15, decision 16: "the person is told (decision 14)").
 *
 * The notice is a bell row in social-service, a different database from `bio_erasures`, so it cannot
 * join the erasure's transaction. After the erasure commits, this service asks social-service over the
 * internal channel to write it - the place that acted and the reason, NEVER the actor (the actor's id
 * goes along only so social-service can resolve the place, and is stored nowhere).
 *
 * RETRYABLE FROM DURABLE STATE, NOT A CLOCK: `bio_erasures."toldAt"` is NULL while the notice is owed
 * and is set only once social-service answered. The question is IDEMPOTENT on the row id (social-service
 * writes nothing twice for one `erasureId`), so a lost answer asked again is safe. {@link tellPending}
 * runs right after each erasure and hourly (the same timer shape as `BioErasureRetentionService`)
 * for every owed row, so an outage of social-service delays the telling and loses nothing. A failure is
 * logged and left owed, per row: one failing row never stops the others.
 */
@Injectable()
export class BioErasureNoticeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BioErasureNoticeService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit(): void {
    void this.tellPending();
    this.timer = setInterval(() => void this.tellPending(), SWEEP_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Asks social-service for every owed notice (of `targetUserId` alone when given) and marks each
   * answered one told. Answers how many were closed. Never throws: an erasure is committed and must
   * not fail on its notice.
   */
  async tellPending(targetUserId?: string): Promise<number> {
    let owed: OwedRow[];
    try {
      owed = (await this.dataSource.query(
        `SELECT id, "targetUserId", "actorUserId", "actorRole", reason
           FROM bio_erasures
          WHERE "toldAt" IS NULL ${targetUserId ? 'AND "targetUserId" = $2' : ''}
          ORDER BY "erasedAt" LIMIT $1`,
        targetUserId ? [BATCH, targetUserId] : [BATCH]
      )) as OwedRow[];
    } catch (e) {
      this.logger.error(
        `[BIO_ERASURE] owed notices unreadable: ${e instanceof Error ? e.message : String(e)}`
      );
      return 0;
    }
    if (owed.length === 0) return 0;
    this.logger.debug(`[BIO_ERASURE] ${owed.length} notice(s) owed`);
    let closed = 0;
    for (const row of owed) {
      if (await this.tell(row)) closed += 1;
    }
    return closed;
  }

  /** One row: asks, then marks it told. False (and logged) when it stays owed. */
  private async tell(row: OwedRow): Promise<boolean> {
    const short = row.id.slice(0, 8);
    try {
      const res = await axios.post<{ told?: unknown }>(
        internalBioErasedUrl(row.targetUserId),
        {
          erasureId: row.id,
          // The placeholder of a deleted moderator names nobody: no id is sent, and the place is neutral.
          actorId: row.actorUserId === DELETED_ACCOUNT ? '' : row.actorUserId,
          actorRole: row.actorRole,
          reason: row.reason,
        },
        { ...internalSocialRequestConfig(), timeout: 5_000 }
      );
      const told = res.data?.told;
      if (res.status !== 200 || typeof told !== 'string' || !TOLD_ANSWERS.includes(told)) {
        this.logger.error(
          `[BIO_ERASURE] notice ${short} not a verdict status=${res.status} - left owed (contract drift between the two services?)`
        );
        return false;
      }
      await this.dataSource.query(
        `UPDATE bio_erasures SET "toldAt" = now() WHERE id = $1 AND "toldAt" IS NULL`,
        [row.id]
      );
      this.logger.log(`[BIO_ERASURE] notice ${short} ${told}`);
      return true;
    } catch (e) {
      const detail = axios.isAxiosError(e)
        ? `status=${e.response?.status ?? 'none'} code=${e.code ?? 'none'}`
        : e instanceof Error
          ? e.message
          : String(e);
      // Left owed: the next pass asks again, and the question is idempotent.
      this.logger.warn(`[BIO_ERASURE] notice ${short} not delivered, will retry: ${detail}`);
      return false;
    }
  }
}
