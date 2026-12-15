import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { firstValueFrom } from 'rxjs';
import { mediaUrl } from './service-urls';
import { applyMediaRetentionClass, type MediaRetentionClass } from './media-retention-class';
import { readRetentionDays } from '../common/retention-settings';
import { callDelivery } from './delivery.client';

/**
 * THE ONE-OFF CLASSIFICATION PASS for media-service entries that carry no retention class
 * (register C6). media-service keeps an unclassified object for ever (the sweep is an allowlist),
 * which was the only safe default while nobody could say what the object was. social-service can:
 * the database is shared, so it can ask every table whether an id is cited.
 *
 * The rules, in the order of the charter (principle 2, the essential is never lost):
 *   1. cited by a vault document            -> `association`
 *   2. cited by a reel                      -> LEFT ALONE (the reel claim owns that class)
 *   3. cited by ANYTHING else               -> `archive`
 *   4. cited by nothing, but younger than the grace window -> left alone (a post being written)
 *   5. cited by nothing, old enough         -> `ephemeral`, and the existing sweep applies the idle window
 *
 * This pass NEVER deletes. It only moves an entry onto the class the rules give; `ephemeral` is the
 * one class that can end in a delete, and only through the sweep, after the idle window.
 *
 * "Cited" is read WITHOUT a list of known columns: every column of every table (cast to text, bytea
 * excepted; the media-service's own named tables excluded, see EXCLUDED_TABLES) is searched for the id. A list of known
 * columns is a denylist in disguise: the column nobody thought of is the one that loses a file. If
 * any table cannot be read, the pass refuses to apply (a missing reference reads as "cited by
 * nothing"), it never classifies on a partial picture.
 *
 * Chat-delivery shares this database in production (auth_db), but another deployment may not, and
 * the generic scan would not see its tables there: its one media column (`dm_groups.imageMediaId`,
 * a group avatar) is asked over the internal route
 * `POST internal/media-references` and counts as a citation (label `group_avatar`). If that call
 * fails the pass refuses, exactly like an unreadable table. core-service, call-service and
 * chat-gateway hold no media-id column (audited 2026-12-08), so nothing else is asked.
 *
 * By default only entries a read re-created (no size) are listed by the media service; `scope: 'all'`
 * (owner, 2026-12-09) lists the old uploads that never got a class too, since a decision on each is
 * the same read of the same references. Each write is guarded (`onlyIfUnclassified`), so an
 * entry classified since the listing keeps the class it got.
 *
 * Idempotent: it lists only entries still unclassified, so a second run sees what the first left
 * alone and nothing else. Dry-run (the default) counts and writes nothing.
 */

/** A bare entry younger than this is left alone: its post or document may simply not be saved yet. */
export const GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const PAGE = 500;
/** Ids written to ONE log line: the response carries the whole list, the log a bounded copy. */
export const ID_LOG_CAP = 300;
/** One table scan may not hold the database longer than this (a statement timeout, per scan). */
const SCAN_TIMEOUT_MS = 60_000;
const UUID_RE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** What a reference was found in. `reel` is a post of kind reel; the rest are table names. */
export type ReferenceLabel = string;

export type Candidate = {
  mediaId: string;
  createdAt: number;
  lastAccessAt: number;
  size?: number;
};

/** `recreated`: the entries a read re-created; `all`: every unclassified one, old uploads included. */
export type PassScope = 'recreated' | 'all';

export type Decision = MediaRetentionClass | 'skip-reel' | 'skip-young';

/** The class the rules give one unclassified entry; pure, so the rules are tested without a database. */
export function decideClass(
  references: ReadonlySet<ReferenceLabel>,
  createdAt: number,
  now: number
): Decision {
  if (references.has('association_documents')) return 'association';
  if (references.has('reel')) return 'skip-reel';
  if (references.size > 0) return 'archive';
  if (now - createdAt < GRACE_MS) return 'skip-young';
  return 'ephemeral';
}

/**
 * Tables the reference scan never reads: the media-service's own bookkeeping (it holds every id as
 * the subject, never as a citation) and the migration ledgers. Named one by one, never by a prefix:
 * a new `media_*` table of this service would otherwise hide its citations silently. Every other
 * column of every other table is read (cast to text), whatever its declared type: a media id kept
 * in an integer-typed or enum-typed or custom-typed column is not a thing, but a column type nobody
 * listed is exactly the kind of omission this pass must not make.
 */
export const EXCLUDED_TABLES = [
  'media_chunk_upload_parts',
  'media_delete_outbox',
  'media_erased_owners',
  'media_index_entries',
  'media_index_marks',
  'media_upload_ledger',
  'media_upload_sessions',
  'media_upload_session_parts',
  'migrations',
  'schema_migrations',
];

export type PassSummary = {
  applied: boolean;
  scanned: number;
  counts: Record<Decision, number>;
  /** Stored bytes per decision (the SIZED entries only: a re-created entry has no recorded size). */
  bytes: Record<Decision, number>;
  /**
   * Entries per decision whose size was never recorded. NOT MEASURED IS NOT ZERO: `bytes` is a
   * floor, and an operator reads it with this count beside it.
   */
  unmeasured: Record<Decision, number>;
  /** `ephemeralDueNow` entries with no recorded size: `ephemeralDueNowBytes` is a floor by that many. */
  ephemeralDueNowUnmeasured: number;
  /** Bytes of the `ephemeral` entries the sweep takes at its next run. */
  ephemeralDueNowBytes: number;
  /** `ephemeral` entries already idle for the whole window: the sweep takes them at its next run. */
  ephemeralDueNow: number;
  /**
   * The ids the pass classifies (dry run) or classified (apply) `ephemeral`: the ONLY class that can
   * end in a delete, so the operator copies these objects aside BEFORE the apply (runbook). Full list
   * in the response; the log carries at most {@link ID_LOG_CAP} of them per line.
   */
  ephemeralIds: string[];
  /** The subset of `ephemeralIds` already idle for the whole window: the sweep takes these first. */
  ephemeralDueNowIds: string[];
  /** Entries the media service did not change when asked (gone or already classified meanwhile). */
  changed: Partial<Record<MediaRetentionClass, number | null>>;
};

/** What a reference scan read, table by table: its time, and the error of one that could not be read. */
export interface ScanReport {
  tables: Array<{ table: string; label: string; ms: number; failed?: string }>;
}

/** True when every table of the scan was read: only then does "cited by nothing" mean anything. */
export function scanComplete(report: ScanReport): boolean {
  return report.tables.every((t) => t.failed === undefined);
}

@Injectable()
export class UnclassifiedMediaPass {
  private readonly logger = new Logger(UnclassifiedMediaPass.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly http: HttpService
  ) {}

  /**
   * Runs the pass. `apply: false` (the default of the controller) only counts, with the bytes per
   * decision - the MEASURE that comes before any reclassification (owner, 2026-12-09). `scope: 'all'`
   * widens the listing to the old uploads that never got a class: an object not provably cited by
   * anything is presumably a chat attachment and takes `ephemeral` (the normal idle rule).
   */
  async run(
    apply: boolean,
    now = Date.now(),
    scope: PassScope = 'recreated'
  ): Promise<PassSummary> {
    this.logger.log(`[MEDIA-CLASS] pass start, ${apply ? 'APPLY' : 'dry-run'}, scope ${scope}`);
    const candidates = await this.listCandidates(scope);
    const ids = candidates.map((c) => c.mediaId);
    const references = await this.findReferences(ids);
    await this.addAvatarReferences(ids, references);
    const { idleFileDays } = await readRetentionDays(this.db.manager, this.logger);

    const counts: Record<Decision, number> = {
      association: 0,
      archive: 0,
      ephemeral: 0,
      'skip-reel': 0,
      'skip-young': 0,
    };
    const bytes: Record<Decision, number> = {
      association: 0,
      archive: 0,
      ephemeral: 0,
      'skip-reel': 0,
      'skip-young': 0,
    };
    const unmeasured: Record<Decision, number> = {
      association: 0,
      archive: 0,
      ephemeral: 0,
      'skip-reel': 0,
      'skip-young': 0,
    };
    const byClass: Record<MediaRetentionClass, string[]> = {
      association: [],
      archive: [],
      ephemeral: [],
    };
    let ephemeralDueNow = 0;
    let ephemeralDueNowBytes = 0;
    let ephemeralDueNowUnmeasured = 0;
    const ephemeralDueNowIds: string[] = [];
    for (const c of candidates) {
      const decision = decideClass(references.get(c.mediaId) ?? new Set(), c.createdAt, now);
      counts[decision] += 1;
      if (c.size == null) unmeasured[decision] += 1;
      else bytes[decision] += c.size;
      if (decision === 'skip-reel' || decision === 'skip-young') continue;
      byClass[decision].push(c.mediaId);
      if (decision === 'ephemeral' && now - c.lastAccessAt >= idleFileDays * 86_400_000) {
        ephemeralDueNow += 1;
        ephemeralDueNowIds.push(c.mediaId);
        if (c.size == null) ephemeralDueNowUnmeasured += 1;
        else ephemeralDueNowBytes += c.size;
      }
    }

    const changed: PassSummary['changed'] = {};
    if (apply) {
      for (const cls of ['association', 'archive', 'ephemeral'] as const) {
        if (byClass[cls].length === 0) continue;
        changed[cls] = await applyMediaRetentionClass(
          this.http,
          this.logger,
          byClass[cls],
          cls,
          true
        );
        this.logger.log(
          `[MEDIA-CLASS] ${cls}: ${byClass[cls].length} asked, ${changed[cls]} changed`
        );
      }
    }

    const summary: PassSummary = {
      applied: apply,
      scanned: candidates.length,
      counts,
      bytes,
      unmeasured,
      ephemeralDueNow,
      ephemeralDueNowUnmeasured,
      ephemeralDueNowBytes,
      ephemeralIds: byClass.ephemeral,
      ephemeralDueNowIds,
      changed,
    };
    // The ids are EVIDENCE, not noise: an operator copies these objects aside before the apply, and
    // the dry run response is the only place the list exists. Bounded per line.
    this.logIds('ephemeral', apply, summary.ephemeralIds);
    this.logIds('ephemeral due now', apply, summary.ephemeralDueNowIds);
    this.logger.log(
      `[MEDIA-CLASS] pass done: ${JSON.stringify({ ...summary, ephemeralIds: summary.ephemeralIds.length, ephemeralDueNowIds: summary.ephemeralDueNowIds.length })}`
    );
    return summary;
  }

  /** One bounded info line naming the ids of a decision (`... N more` when the list is longer). */
  private logIds(what: string, apply: boolean, ids: string[]): void {
    if (ids.length === 0) return;
    const shown = ids.slice(0, ID_LOG_CAP);
    this.logger.log(
      `[MEDIA-CLASS] ${apply ? 'classified' : 'would classify'} ${what} (${ids.length}): ${shown.join(' ')}${ids.length > shown.length ? ` ... ${ids.length - shown.length} more in the response` : ''}`
    );
  }

  /**
   * Adds the group avatars (chat-delivery's `groups.imageMediaId`) to the references. A failed
   * call THROWS (callDelivery does): a missing answer would read as "cited by nothing".
   */
  async addAvatarReferences(ids: string[], found: Map<string, Set<ReferenceLabel>>): Promise<void> {
    for (let i = 0; i < ids.length; i += PAGE) {
      const batch = ids.slice(i, i + PAGE);
      const body = (await callDelivery(
        process.env.INTERNAL_SECRET ?? '',
        'MEDIA-CLASS',
        'internal/media-references',
        { method: 'POST', body: { ids: batch } }
      )) as { cited?: unknown } | null;
      if (!body || !Array.isArray(body.cited)) {
        this.logger.error('[MEDIA-CLASS] chat-delivery answered no cited list, the pass refuses');
        throw new Error('chat-delivery media-references answered no cited list');
      }
      for (const id of body.cited as string[]) {
        const key = String(id).toLowerCase();
        found.set(key, (found.get(key) ?? new Set()).add('group_avatar'));
      }
      this.logger.log(`[MEDIA-CLASS] group avatars cite ${body.cited.length} of ${batch.length}`);
    }
  }

  /** Every unclassified entry, paged from media-service. A failed page aborts: no partial picture. */
  private async listCandidates(scope: PassScope): Promise<Candidate[]> {
    const all: Candidate[] = [];
    let after: string | undefined;
    for (;;) {
      const res = await firstValueFrom(
        this.http.get<{ items: Candidate[] }>(mediaUrl('media/internal/unclassified'), {
          params: {
            limit: PAGE,
            ...(after ? { after } : {}),
            ...(scope === 'all' ? { scope } : {}),
          },
          headers: { 'x-internal-secret': process.env.INTERNAL_SECRET ?? '' },
        })
      );
      const items = res.data?.items ?? [];
      all.push(...items);
      if (items.length < PAGE) return all;
      after = items[items.length - 1].mediaId;
    }
  }

  /**
   * For each candidate id, the labels of what cites it. Reads every text-like column of every table
   * but the media service's own. Throws on any table that cannot be read - unless the caller passes a
   * `report`: then a table that fails (a timeout on a big one) is RECORDED in it and the scan goes on,
   * so the caller sees per table what was read, how long it took, and which one it could not read.
   * A report with a failed table means "cannot decide": the caller deletes nothing on it.
   *
   * With `manager` (a transaction), each table scan runs in a SAVEPOINT of that transaction, so the
   * read happens under the locks the caller holds and one unreadable table does not abort it.
   */
  async findReferences(
    ids: string[],
    report?: ScanReport,
    manager?: EntityManager
  ): Promise<Map<string, Set<ReferenceLabel>>> {
    const found = new Map<string, Set<ReferenceLabel>>();
    if (ids.length === 0) return found;
    const wanted = ids.map((id) => id.toLowerCase());

    const columns: Array<{ table_name: string; column_name: string }> = await (
      manager ?? this.db
    ).query(
      `SELECT c.table_name, c.column_name
         FROM information_schema.columns c
         JOIN information_schema.tables t
           ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
          AND c.table_name NOT IN (${EXCLUDED_TABLES.map((t) => `'${t}'`).join(', ')})
          AND c.data_type <> 'bytea'`
    );
    const byTable = new Map<string, string[]>();
    for (const col of columns) {
      byTable.set(col.table_name, [...(byTable.get(col.table_name) ?? []), col.column_name]);
    }

    for (const [table, cols] of byTable) {
      // `posts` is scanned twice: a reel's blob is claimed by the reel flow, not classified here.
      const scans =
        table === 'posts'
          ? [
              { label: 'reel', where: `t."kind" = 'reel'` },
              { label: 'posts', where: `t."kind" <> 'reel'` },
            ]
          : [{ label: table, where: 'TRUE' }];
      for (const scan of scans) {
        const text = cols.map((c) => `t."${c.replace(/"/g, '""')}"::text`).join(', ');
        let rows: Array<{ id: string }>;
        const started = Date.now();
        try {
          // A statement timeout per scan (SET LOCAL, so it ends with the transaction): the pass is
          // a full read of every table and must never hold the shared database for long.
          rows = await (manager ?? this.db).transaction(async (tx) => {
            await tx.query(`SET LOCAL statement_timeout = ${SCAN_TIMEOUT_MS}`);
            return tx.query(
              `SELECT DISTINCT lower(m[1]) AS id
               FROM "${table.replace(/"/g, '""')}" t,
                    regexp_matches(concat_ws(' ', ${text}), '(${UUID_RE})', 'gi') AS m
              WHERE ${scan.where} AND lower(m[1]) = ANY($1::text[])`,
              [wanted]
            );
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (report) {
            this.logger.error(
              `[MEDIA-CLASS] table ${table} (${scan.label}) could not be read in ${Date.now() - started} ms, the scan is INCOMPLETE and decides nothing: ${message}`
            );
            report.tables.push({
              table,
              label: scan.label,
              ms: Date.now() - started,
              failed: message.slice(0, 200),
            });
            continue;
          }
          this.logger.error(
            `[MEDIA-CLASS] table ${table} could not be read, the pass refuses to go on: ${message}`
          );
          throw err;
        }
        this.logger.log(
          `[MEDIA-CLASS] scanned ${table} (${scan.label}) in ${Date.now() - started} ms`
        );
        report?.tables.push({ table, label: scan.label, ms: Date.now() - started });
        for (const { id } of rows) {
          found.set(id, (found.get(id) ?? new Set()).add(scan.label));
        }
        if (rows.length > 0) {
          this.logger.debug(
            `[MEDIA-CLASS] ${table} (${scan.label}) cites ${rows.length} candidate(s)`
          );
        }
      }
    }
    return found;
  }
}
