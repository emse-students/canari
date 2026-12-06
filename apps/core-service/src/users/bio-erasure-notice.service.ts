import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import axios from 'axios';
import { DataSource } from 'typeorm';
import { SWEEP_INTERVAL_MS } from '../auth/auth-sessions.service';
import { socialUrl } from '../internal/service-urls';
import { internalSocialRequestConfig } from '../payment/social-internal-client';

/** The internal route on social-service that writes the notice of an erased bio. */
export function internalBioErasedUrl(targetUserId: string): string {
  return socialUrl(`internal/moderation/users/${encodeURIComponent(targetUserId)}/bio-erased`);
}

/** The answers of that route: a verdict on the notice, any of which closes the question. */
const TOLD_ANSWERS: readonly string[] = ['told', 'already', 'skipped'];

/** How many owed notices one pass asks for; the next pass takes the rest. */
const BATCH = 100;

/** After this many failed attempts a row that stays owed is an ERROR, not a retry in progress. */
export const BIO_NOTICE_ESCALATE_AFTER = 5;

interface OwedRow {
  id: string;
  targetUserId: string;
  actorUserId: string;
  reason: string;
  reasonShown: boolean;
  placeKind: string | null;
  placeName: string | null;
  attempts: number;
}

/**
 * THE NOTICE OF AN ERASED BIO (owner, 2026-11-15, decision 16: "the person is told (decision 14)").
 *
 * The notice is a bell row in social-service, a different database from `bio_erasures`, so it cannot
 * join the erasure's transaction. After the erasure commits, this service asks social-service over the
 * internal channel to write it - the PLACE that acted, as captured with the act, and the reason, NEVER
 * the actor: no actor id is part of the question.
 *
 * RETRYABLE FROM DURABLE STATE, NOT A CLOCK: `bio_erasures."toldAt"` is NULL while the notice is owed
 * and is set only once social-service answered. The question is IDEMPOTENT on the row id (a unique key
 * of the bell row), so a lost answer asked again is safe. {@link tellPending} runs right after each
 * erasure and hourly (the timer shape of `BioErasureRetentionService`) for every owed row, the LEAST
 * RECENTLY TRIED first, so a row that can never succeed cannot starve newer ones; it is counted
 * (`attempts`) and escalates to an ERROR after {@link BIO_NOTICE_ESCALATE_AFTER}. A failure is logged
 * and left owed, per row: one failing row never stops the others. An erasure by the person themselves
 * has nobody to tell and is closed without asking.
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
        `SELECT id, "targetUserId", "actorUserId", reason, "reasonShown", "placeKind", "placeName", attempts
           FROM bio_erasures
          WHERE "toldAt" IS NULL ${targetUserId ? 'AND "targetUserId" = $2' : ''}
          ORDER BY "lastTriedAt" NULLS FIRST, "erasedAt" LIMIT $1`,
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

  /** Marks a row told. A zero-row update (another pass closed it first) is a debug line, not an event. */
  private async close(row: OwedRow, how: string): Promise<void> {
    const [, affected] = (await this.dataSource.query(
      `UPDATE bio_erasures SET "toldAt" = now() WHERE id = $1 AND "toldAt" IS NULL`,
      [row.id]
    )) as [unknown, number];
    if (affected === 0) {
      this.logger.debug(`[BIO_ERASURE] notice ${row.id.slice(0, 8)} was already closed`);
    } else {
      this.logger.log(`[BIO_ERASURE] notice ${row.id.slice(0, 8)} ${how}`);
    }
  }

  /** One row: asks, then marks it told. False (and logged) when it stays owed. */
  private async tell(row: OwedRow): Promise<boolean> {
    const short = row.id.slice(0, 8);
    try {
      if (row.actorUserId === row.targetUserId) {
        // The person erased their own bio (an admin, or a moderator whose scope reaches them): nobody
        // to tell.
        await this.close(row, 'closed: a self-erasure tells nobody');
        return true;
      }
      const res = await axios.post<{ told?: unknown }>(
        internalBioErasedUrl(row.targetUserId),
        {
          erasureId: row.id,
          // The reason is read by the person only if its author was told so (`reasonShown`).
          reason: row.reasonShown ? row.reason : null,
          place: row.placeKind ? { kind: row.placeKind, name: row.placeName } : null,
        },
        { ...internalSocialRequestConfig(), timeout: 5_000 }
      );
      const told = res.data?.told;
      if (res.status !== 200 || typeof told !== 'string' || !TOLD_ANSWERS.includes(told)) {
        await this.fail(row, `answer is no verdict (status=${res.status})`, true);
        return false;
      }
      await this.close(row, told);
      return true;
    } catch (e) {
      const status = axios.isAxiosError(e) ? e.response?.status : undefined;
      const detail = axios.isAxiosError(e)
        ? `status=${status ?? 'none'} code=${e.code ?? 'none'}`
        : e instanceof Error
          ? e.message
          : String(e);
      // 400, 401 and 403 are social-service REFUSING the question (a malformed body, a bad secret): a
      // contract break, never a transient. A 404 is DEPLOY SKEW (the route is not deployed yet), like a
      // 5xx or a transport failure: a retry in progress, escalated after a few attempts.
      await this.fail(row, detail, status !== undefined && [400, 401, 403].includes(status));
      this.logger.debug(`[BIO_ERASURE] notice ${short} left owed`);
      return false;
    }
  }

  /** Counts a failed attempt (so the sweep moves on) and says it at the level it deserves. */
  private async fail(row: OwedRow, detail: string, contractBreak: boolean): Promise<void> {
    const attempts = row.attempts + 1;
    try {
      await this.dataSource.query(
        `UPDATE bio_erasures SET attempts = attempts + 1, "lastTriedAt" = now()
          WHERE id = $1 AND "toldAt" IS NULL`,
        [row.id]
      );
    } catch (e) {
      this.logger.error(
        `[BIO_ERASURE] notice ${row.id.slice(0, 8)} attempt not counted: ${e instanceof Error ? e.message : String(e)}`
      );
    }
    const line = `[BIO_ERASURE] notice ${row.id.slice(0, 8)} not delivered (attempt ${attempts}): ${detail}`;
    if (contractBreak || attempts >= BIO_NOTICE_ESCALATE_AFTER) {
      this.logger.error(
        `${line} - ${contractBreak ? 'contract break?' : 'still owed, a human must look'}`
      );
    } else {
      this.logger.warn(`${line} - will retry`);
    }
  }
}
