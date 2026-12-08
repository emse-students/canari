import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { MAIL_CLASSES, readSchoolMail } from './mail-class';
import { schoolMailDigestKey, schoolMailDigestOf } from './school-mail-digest';
import { SchoolMailLookupClient } from './school-mail-lookup.client';

/** How often the backfill looks for accounts still without a digest: it is idempotent, so late is harmless. */
export const BACKFILL_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Accounts read per page (keyset on the id). */
export const BACKFILL_PAGE = 100;

/** This many failed asks in a row end the run: the token or MiConnect is down, not one account. */
export const BACKFILL_MAX_CONSECUTIVE_FAILURES = 3;

/** What one run did - the summary line, and what a test reads. */
export interface BackfillSummary {
  scanned: number;
  written: number;
  noSchoolAddress: number;
  notFoundInMiconnect: number;
  noLink: number;
  errors: number;
  aborted: boolean;
}

const EMPTY: BackfillSummary = {
  scanned: 0,
  written: 0,
  noSchoolAddress: 0,
  notFoundInMiconnect: 0,
  noLink: 0,
  errors: 0,
  aborted: false,
};

/**
 * WRITES THE DIGEST OF A SCHOOL ADDRESS FOR EVERY ACCOUNT THAT HAS A CLASS BUT NO DIGEST
 * (mail-client D13, owner 2026-12-08). The digest is written at a sign-in carrying `school_mail`, and
 * shipped with 1.9.0, so an account that has not signed in since had a class and no digest: its mail
 * showed no Canari face. This reads each such account's address from MiConnect, server-side and
 * read-only, digests it ({@link schoolMailDigestOf}) and DROPS the address: Canari still stores none
 * (charter principle 1).
 *
 * IDEMPOTENT FROM DURABLE STATE, NOT A CLOCK: it touches only rows with a school class (`student` /
 * `staff`, so an account known to have none - `none` - is never asked) and `schoolMailDigest IS
 * NULL`, and the write repeats that predicate, so a second run, or a sign-in that wrote the digest
 * meanwhile, changes nothing. The timer only decides how late a missing digest is noticed. It never
 * writes `mailClass`, and never digests an address `readSchoolMail` refuses (an Alumni address).
 */
@Injectable()
export class SchoolMailBackfillService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SchoolMailBackfillService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private unconfiguredSaid = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly lookup: SchoolMailLookupClient
  ) {}

  onModuleInit(): void {
    void this.run();
    this.timer = setInterval(() => void this.run(), BACKFILL_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass over the eligible accounts. Never throws; answers what it did. */
  async run(): Promise<BackfillSummary> {
    if (this.running) {
      this.logger.debug('[MAIL_BACKFILL] a run is already in progress, skipped');
      return { ...EMPTY };
    }
    if (!this.lookup.config() || !schoolMailDigestKey()) {
      if (!this.unconfiguredSaid) {
        this.unconfiguredSaid = true;
        this.logger.warn(
          '[MAIL_BACKFILL] MICONNECT_READER_TOKEN, AUTHENTIK_BASE_URL or SCHOOL_MAIL_DIGEST_KEY is unset - no missing school-mail digest is backfilled on this estate'
        );
      }
      return { ...EMPTY };
    }
    this.running = true;
    const summary: BackfillSummary = { ...EMPTY };
    try {
      await this.scan(summary);
    } catch (e) {
      summary.errors++;
      this.logger.error(
        `[MAIL_BACKFILL] run failed: ${e instanceof Error ? e.message : String(e)}`
      );
    } finally {
      this.running = false;
    }
    this.report(summary);
    return summary;
  }

  private async scan(summary: BackfillSummary): Promise<void> {
    let after = '';
    let consecutiveFailures = 0;
    for (;;) {
      const page = (await this.dataSource.query(
        `SELECT id, "miconnectUuid" FROM users
          WHERE "mailClass" = ANY($1) AND "schoolMailDigest" IS NULL AND id > $2
          ORDER BY id LIMIT $3`,
        [MAIL_CLASSES, after, BACKFILL_PAGE]
      )) as { id: string; miconnectUuid: string | null }[];
      if (page.length === 0) return;
      for (const row of page) {
        after = row.id;
        summary.scanned++;
        const failed = await this.backfillOne(row, summary);
        consecutiveFailures = failed ? consecutiveFailures + 1 : 0;
        if (consecutiveFailures >= BACKFILL_MAX_CONSECUTIVE_FAILURES) {
          summary.aborted = true;
          this.logger.error(
            `[MAIL_BACKFILL] ${consecutiveFailures} failed reads in a row - run stopped, the next run retries (token revoked or MiConnect down?)`
          );
          return;
        }
      }
    }
  }

  /** Handles one account; answers true when MiConnect could not be read (counts toward the abort). */
  private async backfillOne(
    row: { id: string; miconnectUuid: string | null },
    summary: BackfillSummary
  ): Promise<boolean> {
    const who = row.id.slice(0, 8);
    try {
      if (!row.miconnectUuid) {
        summary.noLink++;
        this.logger.debug(`[MAIL_BACKFILL] ${who}: no MiConnect uuid on the account, skipped`);
        return false;
      }
      const found = await this.lookup.addressOf(row.miconnectUuid);
      if (found.kind === 'not_configured' || found.kind === 'failed') {
        summary.errors++;
        return true;
      }
      if (found.kind === 'not_found') {
        summary.notFoundInMiconnect++;
        this.logger.warn(`[MAIL_BACKFILL] ${who}: MiConnect has no such account or address`);
        return false;
      }
      const school = readSchoolMail(found.email);
      if (!school) {
        summary.noSchoolAddress++;
        this.logger.debug(`[MAIL_BACKFILL] ${who}: the address is not a school address, skipped`);
        return false;
      }
      const digest = schoolMailDigestOf(school.address);
      if (digest === null) {
        summary.errors++;
        return true;
      }
      // The predicate is repeated: a sign-in that wrote the digest since the page was read wins.
      const [, affected] = (await this.dataSource.query(
        `UPDATE users SET "schoolMailDigest" = $1
          WHERE id = $2 AND "schoolMailDigest" IS NULL AND "mailClass" = ANY($3)`,
        [digest, row.id, MAIL_CLASSES]
      )) as [unknown, number];
      if (affected > 0) summary.written++;
      return false;
    } catch (e) {
      summary.errors++;
      this.logger.error(
        `[MAIL_BACKFILL] ${who}: failed: ${e instanceof Error ? e.message : String(e)}`
      );
      return false;
    }
  }

  private report(s: BackfillSummary): void {
    if (s.scanned === 0 && s.errors === 0) {
      this.logger.debug('[MAIL_BACKFILL] nothing to do: every classed account has a digest');
      return;
    }
    const line =
      `[MAIL_BACKFILL] scanned=${s.scanned} written=${s.written} no-school-address=${s.noSchoolAddress} ` +
      `not-found-in-miconnect=${s.notFoundInMiconnect} no-miconnect-uuid=${s.noLink} errors=${s.errors}` +
      `${s.aborted ? ' ABORTED' : ''}`;
    if (s.errors > 0 || s.aborted) this.logger.warn(line);
    else this.logger.log(line);
  }
}
