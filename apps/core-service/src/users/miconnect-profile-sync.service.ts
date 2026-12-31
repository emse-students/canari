import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource, IsNull, MoreThan, Not, type Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { MiconnectAccountClient } from './miconnect-account.client';
import { profileOfAccount } from './miconnect-account-claims';
import { loadGrid, type Grid } from './grid';
import { profileChanges } from './miconnect-profile';
import { schoolMailDigestKey } from './school-mail-digest';
import { updateUserColumnsIfUnchanged, UserRowGoneError } from './user-write';

/** The sync runs at boot and then every 24 h of process life: it is idempotent, so a late run is harmless. */
export const SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Accounts read per page (keyset on the id). */
export const SYNC_PAGE = 100;

/** This many failed reads in a row end the run: the token or MiConnect is down, not one account. */
export const SYNC_MAX_CONSECUTIVE_FAILURES = 3;

/** The only columns a page loads: the id, and what the diff reads. */
const SYNC_COLUMNS_LIST: (keyof User)[] = [
  'id',
  'miconnectUuid',
  'displayName',
  'firstName',
  'lastName',
  'campus',
  'cursus',
  'posts',
  'alumniLinked',
  'mailClass',
  'schoolMailDigest',
  'promo',
  'formation',
];

const SYNC_COLUMNS = Object.fromEntries(SYNC_COLUMNS_LIST.map((c) => [c, true]));

/** What one run did - the summary line, and what a test reads. Counts only: never an address or a name. */
export interface SyncSummary {
  scanned: number;
  unchanged: number;
  /** Rows written, and how many of them changed each column. */
  changedRows: number;
  changedFields: Record<string, number>;
  notFoundInMiconnect: number;
  /** Rows whose campus or whole cursus a wholesale replace WOULD have taken away: logged, nothing written. */
  shrank: number;
  /** Rows deleted (account erasure) between the read and the write. */
  rowGone: number;
  /** Rows a concurrent sign-in changed between the read and the guarded write: nothing written, next run retries. */
  raced: number;
  errors: number;
  aborted: boolean;
}

const emptySummary = (): SyncSummary => ({
  scanned: 0,
  unchanged: 0,
  changedRows: 0,
  changedFields: {},
  notFoundInMiconnect: 0,
  shrank: 0,
  rowGone: 0,
  raced: 0,
  errors: 0,
  aborted: false,
});

/**
 * THE MICONNECT PROFILE SYNC, at boot and every 24 h (owner, 2026-12-08; docs/wiki/profiles-and-access.md).
 * MiConnect is the single truth for every field it holds - names, campus, cursus (so promo and
 * formation), posts, the Alumni link, the class of the school address and its digest - and this job
 * reads each linked account from it, server-side and read-only, and OVERWRITES Canari's copy when it
 * differs. MiConnect wins; there is no conflict rule, because an admin-validated correction already
 * writes INTO MiConnect (`ProfileCorrectionService`), so the two cannot disagree for long.
 *
 * ONE IMPLEMENTATION WITH THE SIGN-IN: the account is turned back into the claims authentik would
 * send (`claimsOfAccount`), read by `parseProfileClaims`, and diffed by `profileChanges` - the same
 * functions `findOrCreateFromOidc` runs - so a sign-in and the sync produce the same row.
 *
 * WHAT IT NEVER DOES: erase an existing `schoolMailDigest` because the address is missing (a
 * departed member's photo still shows on the mail they sent), or change `mailClass` except from an
 * address MiConnect states positively (never to `none`). MiConnect has NO "left the school" signal
 * today, so none is invented: an account MiConnect no longer finds is counted and left as it is.
 * The address is digested and dropped (charter principle 1); no log line carries an address or a name.
 *
 * IDEMPOTENT FROM DURABLE STATE, NOT A CLOCK: a row that already says what MiConnect says writes
 * nothing. The timer only decides how late a change at MiConnect is noticed.
 */
@Injectable()
export class MiconnectProfileSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MiconnectProfileSyncService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private unconfiguredSaid = false;
  private noKeySaid = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly accounts: MiconnectAccountClient
  ) {}

  onModuleInit(): void {
    void this.run();
    this.timer = setInterval(() => void this.run(), SYNC_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass over every account linked to MiConnect. Never throws; answers what it did. */
  async run(): Promise<SyncSummary> {
    if (this.running) {
      this.logger.debug('[MICONNECT_SYNC] a run is already in progress, skipped');
      return emptySummary();
    }
    if (!this.accounts.config()) {
      if (!this.unconfiguredSaid) {
        this.unconfiguredSaid = true;
        this.logger.warn(
          '[MICONNECT_SYNC] MICONNECT_READER_TOKEN or AUTHENTIK_BASE_URL is unset - no profile is synced from MiConnect on this estate'
        );
      }
      return emptySummary();
    }
    if (!schoolMailDigestKey() && !this.noKeySaid) {
      this.noKeySaid = true;
      this.logger.warn(
        '[MICONNECT_SYNC] SCHOOL_MAIL_DIGEST_KEY is unset - the profile is synced but no school-mail digest is written'
      );
    }
    this.running = true;
    const summary = emptySummary();
    try {
      await this.scan(this.dataSource.getRepository(User), summary);
    } catch (e) {
      summary.errors++;
      this.logger.error(
        `[MICONNECT_SYNC] run failed: ${e instanceof Error ? e.message : String(e)}`
      );
    } finally {
      this.running = false;
    }
    this.report(summary);
    return summary;
  }

  private async scan(repo: Repository<User>, summary: SyncSummary): Promise<void> {
    // The grid is read ONCE per run: it changes only when an admin edits it, never mid-scan.
    const grid = await loadGrid(this.dataSource);
    let after = '';
    let consecutiveFailures = 0;
    for (;;) {
      const page = await repo.find({
        select: SYNC_COLUMNS,
        where: { miconnectUuid: Not(IsNull()), id: MoreThan(after) },
        order: { id: 'ASC' },
        take: SYNC_PAGE,
      });
      if (page.length === 0) return;
      for (const row of page) {
        after = row.id;
        summary.scanned++;
        const failed = await this.syncOne(repo, row, summary, grid);
        consecutiveFailures = failed ? consecutiveFailures + 1 : 0;
        if (consecutiveFailures >= SYNC_MAX_CONSECUTIVE_FAILURES) {
          summary.aborted = true;
          this.logger.error(
            `[MICONNECT_SYNC] ${consecutiveFailures} failed reads in a row - run stopped, the next run retries (token revoked or MiConnect down?)`
          );
          return;
        }
      }
    }
  }

  /** Handles one account; answers true when MiConnect could not be read (counts toward the abort). */
  private async syncOne(
    repo: Repository<User>,
    row: User,
    summary: SyncSummary,
    grid: Grid
  ): Promise<boolean> {
    const who = row.id.slice(0, 8);
    try {
      const read = await this.accounts.read(row.miconnectUuid as string);
      if (read.kind === 'not_configured') {
        summary.errors++;
        return true;
      }
      if (read.kind === 'failed') {
        summary.errors++;
        // Only transport/auth failures (network, 401/403/429, 5xx) say the service is down; a
        // deterministic answer about THIS account is counted and skipped, never a reason to stop.
        return read.cause === 'transport';
      }
      if (read.kind === 'not_found') {
        // No signal is invented: the row stays exactly as it is.
        summary.notFoundInMiconnect++;
        this.logger.warn(`[MICONNECT_SYNC] ${who}: MiConnect has no such account, row left as is`);
        return false;
      }
      const { profile, names } = profileOfAccount(read.account, who, grid);
      // positiveOnly: a value MiConnect does not hold never erases a stored one.
      const diff = profileChanges(row, names, profile, { positiveOnly: true });
      if (diff.lostCampus || diff.lostCursus) {
        summary.shrank++;
        this.logger.warn(
          `[MICONNECT_SYNC_SHRANK] ${who} MiConnect holds no ${[diff.lostCampus && 'campus', diff.lostCursus && 'cursus'].filter(Boolean).join(' nor ')} for a row that has one: kept, nothing erased`
        );
      }
      if (diff.changed.length === 0) {
        summary.unchanged++;
        return false;
      }
      const outcome = await updateUserColumnsIfUnchanged(
        repo,
        row.id,
        diff.columns,
        row as unknown as Record<string, unknown>,
        'miconnect.sync',
        this.logger
      );
      if (outcome === 'raced') {
        summary.raced++;
        return false;
      }
      summary.changedRows++;
      for (const field of diff.changed) {
        summary.changedFields[field] = (summary.changedFields[field] ?? 0) + 1;
      }
      return false;
    } catch (e) {
      if (e instanceof UserRowGoneError) {
        summary.rowGone++;
        this.logger.debug(`[MICONNECT_SYNC] ${who}: row deleted meanwhile, nothing written`);
        return false;
      }
      summary.errors++;
      this.logger.error(
        `[MICONNECT_SYNC] ${who}: failed: ${e instanceof Error ? e.message : String(e)}`
      );
      return false;
    }
  }

  private report(s: SyncSummary): void {
    if (s.scanned === 0 && s.errors === 0) {
      this.logger.debug('[MICONNECT_SYNC] nothing to do: no account is linked to MiConnect');
      return;
    }
    const fields = Object.entries(s.changedFields)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, n]) => `${k}=${n}`)
      .join(',');
    const line =
      `[MICONNECT_SYNC] scanned=${s.scanned} unchanged=${s.unchanged} changed=${s.changedRows}` +
      ` (${fields || 'none'}) not-found-in-miconnect=${s.notFoundInMiconnect} shrank=${s.shrank}` +
      ` row-gone=${s.rowGone} raced=${s.raced} errors=${s.errors}${s.aborted ? ' ABORTED' : ''}`;
    if (s.errors > 0 || s.aborted || s.shrank > 0) this.logger.warn(line);
    else this.logger.log(line);
  }
}
