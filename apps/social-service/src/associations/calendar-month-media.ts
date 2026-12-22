import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { firstValueFrom } from 'rxjs';
import type { DataSource, EntityManager } from 'typeorm';
import { mediaUrl } from '../internal/service-urls';
import { describeHttpError } from '../common/http-error-log';
import { CALENDAR_MONTH_ERROR } from './calendar-month-rules';

const internalHeaders = () => ({ 'x-internal-secret': process.env.INTERNAL_SECRET ?? '' });

/**
 * The binding a month's objects are claimed for at the media service: A SPACE - the lowest id of
 * the spaces the sheet covers when it is written (migration 218: a sheet covers several) - so a
 * photo copied from one month to the next is the same claim, and a sheet of unrelated spaces never
 * cites it by accident. The binding is a claim's label, never a statement of who cites the object:
 * the database says that.
 */
export function calendarSheetBinding(spaceId: string): string {
  return `calendar:${spaceId}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The space a claim binding names (`calendar:<spaceId>`, {@link calendarSheetBinding}), or null for
 * a binding this family did not write - such an object is never called a deleted space's.
 */
export function spaceOfBinding(binding: string | null): string | null {
  if (!binding?.startsWith('calendar:')) return null;
  const id = binding.slice('calendar:'.length);
  return UUID_RE.test(id) ? id.toLowerCase() : null;
}

/**
 * The lock every write that changes WHO CITES a month object takes on its id, inside its
 * transaction: a claim (held until the citing row commits) and a release (held across its re-read
 * of the citations and its call) - so a release never reads "uncited" while a claim it races is
 * between the media service and its commit (the posters' rule, review of #2045). Sorted, so two
 * writes never deadlock.
 */
export async function lockSheetMedia(
  m: Pick<EntityManager, 'query'>,
  mediaIds: string[]
): Promise<void> {
  for (const id of [...new Set(mediaIds)].sort()) {
    await m.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `calendar-sheet:${id}`,
    ]);
  }
}

/** Whether any month - its photo - or any publication - its PDF or its PNG - cites `mediaId`. */
export async function isSheetMediaCited(
  m: Pick<EntityManager, 'query'>,
  mediaId: string
): Promise<boolean> {
  const rows = (await m.query(
    `SELECT 1 FROM calendar_month_projects WHERE photo->>'mediaId' = $1
     UNION ALL
     SELECT 1 FROM calendar_month_publications WHERE pdf->>'mediaId' = $1 OR png->>'mediaId' = $1
     LIMIT 1`,
    [mediaId]
  )) as unknown[];
  return rows.length > 0;
}

/**
 * THE LIFETIME OF A MONTH'S MEDIA AT THE MEDIA SERVICE (review of #4342): its photo, its published
 * PDF and PNG - the posters' family of rules (`booking-poster-media.ts`), under its own classes.
 *
 * The editor uploads each object `calendar-sheet-pending` - a class only the month editor names,
 * swept by age if nothing claims it. This side then:
 * - CLAIMS it INSIDE the transaction that stores the row citing it (`internal/calendar-sheet-claim`),
 *   under its lock: the media service moves it to `calendar-sheet`, bound to the space, ONLY when it
 *   is the acting member's own fresh upload. An id is not a secret: without this, an editor could
 *   cite another member's photo, then replace it and hand that object to the idle sweep. A refused
 *   claim refuses the write (`MEDIA_NOT_YOURS`), an unanswered one too (`TRY_AGAIN`) - never
 *   stored on trust. A repeated claim for the same space is idempotent.
 * - RELEASES it (`internal/calendar-sheet-release`, which moves a claimed calendar object and
 *   nothing else) once NO row cites it, re-read under its lock - replaced, unpublished, or its
 *   space deleted.
 * - RECONCILES every hour: a claimed object no row cites - a write that died between its claim and
 *   its commit, a release that failed, every object of a DELETED space (its rows cascade away with
 *   no code running) - is released.
 * Never an immediate delete: the idle sweep reclaims a released object in its own time.
 */
@Injectable()
export class CalendarMonthMedia {
  private readonly logger = new Logger(CalendarMonthMedia.name);
  private reconciling = false;

  constructor(
    private readonly http: HttpService,
    @InjectDataSource() private readonly db: DataSource
  ) {}

  /**
   * Claims `mediaIds` for `actorId` as objects of space `spaceId`, inside `m`, the transaction that
   * will store the row citing them - or throws: 400 `MEDIA_NOT_YOURS`, 503 `TRY_AGAIN`, and the
   * transaction rolls back.
   */
  async claim(
    m: Pick<EntityManager, 'query'>,
    mediaIds: string[],
    actorId: string,
    spaceId: string
  ): Promise<void> {
    const ids = [...new Set(mediaIds)];
    if (ids.length === 0) return;
    this.logger.debug(
      `[AGENDA_MONTH] claiming ${ids.length} object(s) for space ${spaceId.slice(0, 8)}`
    );
    await lockSheetMedia(m, ids);
    let claimed: string[];
    try {
      const res = await firstValueFrom(
        this.http.post<{ claimed: string[]; refused: string[] }>(
          mediaUrl('media/internal/calendar-sheet-claim'),
          { mediaIds: ids, ownerId: actorId, spaceId: calendarSheetBinding(spaceId) },
          { headers: internalHeaders() }
        )
      );
      claimed = res.data?.claimed ?? [];
    } catch (err) {
      this.logger.warn(
        `[AGENDA_MONTH] claim unanswered, the write is refused: ${describeHttpError(err)}`
      );
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: CALENDAR_MONTH_ERROR.TRY_AGAIN,
        message: 'The media service did not answer; try again',
      });
    }
    const refused = ids.filter((id) => !claimed.includes(id));
    if (refused.length > 0) {
      this.logger.warn(
        `[AGENDA_MONTH] claim refused: ${refused.map((id) => id.slice(0, 8)).join(', ')} not user=${actorId.slice(0, 8)}'s fresh calendar upload for space=${spaceId.slice(0, 8)}`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: CALENDAR_MONTH_ERROR.MEDIA_NOT_YOURS,
        message: 'A month may cite only an upload made for it',
      });
    }
    this.logger.log(
      `[AGENDA_MONTH] claimed ${ids.length} object(s) for space ${spaceId.slice(0, 8)}`
    );
  }

  /**
   * Releases to the idle sweep the objects among `mediaIds` that no row cites any more. Each id in
   * its own transaction, under its lock: the citation is re-read there. Never throws: a failure is
   * logged at ERROR with the id it left - the hourly reconciliation finds it again, but a release
   * that keeps failing is a defect upstream, not a routine.
   */
  async releaseUncited(mediaIds: string[], why: string): Promise<void> {
    let released = 0;
    let kept = 0;
    for (const id of new Set(mediaIds)) {
      try {
        const outcome = await this.db.transaction(async (m) => {
          await lockSheetMedia(m, [id]);
          if (await isSheetMediaCited(m, id)) return 'cited' as const;
          const res = await firstValueFrom(
            this.http.post<{ released: string[]; refused: string[] }>(
              mediaUrl('media/internal/calendar-sheet-release'),
              { mediaIds: [id] },
              { headers: internalHeaders() }
            )
          );
          return (res.data?.released ?? []).includes(id)
            ? ('released' as const)
            : ('refused' as const);
        });
        if (outcome === 'released') released++;
        else if (outcome === 'cited') kept++;
        else {
          // Not a claimed calendar object at the media service: already released, or never claimed
          // (a pending upload the sweep takes by age). Nothing else may be touched.
          this.logger.log(
            `[AGENDA_MONTH] media ${id} (${why}): not a claimed calendar object at the media service`
          );
        }
      } catch (err) {
        this.logger.error(
          `[AGENDA_MONTH] media ${id} NOT released (${why}) - the hourly reconciliation retries it: ${describeHttpError(err)}`
        );
      }
    }
    if (released + kept > 0) {
      this.logger.log(
        `[AGENDA_MONTH] media (${why}): ${released} released, ${kept} kept - another month still cites them`
      );
    }
  }

  /** Hourly, at :53 - off the minutes the other purges use. */
  @Cron('53 * * * *')
  async reconcile(): Promise<void> {
    if (this.reconciling) {
      this.logger.warn(`[AGENDA_MONTH] media reconciliation still running - this tick is skipped`);
      return;
    }
    this.reconciling = true;
    try {
      await this.reconcileOnce();
    } catch (e) {
      this.logger.error(
        `[AGENDA_MONTH] media reconciliation failed - retried next hour: ${describeHttpError(e)}`
      );
    } finally {
      this.reconciling = false;
    }
  }

  /**
   * Releases every CLAIMED calendar object no row cites: the media service lists them, the database
   * says which are cited, and the rest go through {@link releaseUncited}, which re-reads each under
   * its lock. Returns how many were handed to the release.
   */
  async reconcileOnce(): Promise<number> {
    // A project whose every space was deleted covers nothing and no reader can reach it (migration
    // 218 keeps no trigger): it goes first, so its objects are orphans in THIS run, not the next.
    const emptied = (await this.db.query(
      `DELETE FROM calendar_month_projects p
        WHERE NOT EXISTS (SELECT 1 FROM calendar_month_project_spaces l WHERE l."projectId" = p.id)
        RETURNING p.id`
    )) as unknown[];
    if (emptied.length > 0) {
      this.logger.log(
        `[AGENDA_MONTH] ${emptied.length} saved project(s) covering no space (all deleted) - removed`
      );
    }
    const res = await firstValueFrom(
      this.http.get<{ sheets: Array<{ mediaId: string; spaceId: string | null }> }>(
        mediaUrl('media/internal/calendar-sheet-list'),
        { headers: internalHeaders() }
      )
    );
    const sheets = res.data?.sheets ?? [];
    const ids = sheets.map((s) => s.mediaId);
    if (ids.length === 0) return 0;
    const cited = new Set(
      (
        (await this.db.query(
          `SELECT photo->>'mediaId' AS id FROM calendar_month_projects WHERE photo->>'mediaId' = ANY($1)
           UNION SELECT pdf->>'mediaId' FROM calendar_month_publications WHERE pdf->>'mediaId' = ANY($1)
           UNION SELECT png->>'mediaId' FROM calendar_month_publications WHERE png->>'mediaId' = ANY($1)`,
          [ids]
        )) as { id: string }[]
      ).map((r) => r.id)
    );
    const orphans = sheets.filter((s) => !cited.has(s.mediaId));
    if (orphans.length === 0) return 0;
    // A DELETED SPACE'S OBJECTS ARE EXPECTED orphans - its rows cascaded away, and this is the path
    // that releases them - so they are told at info. One whose space still exists is a write that
    // died between its claim and its commit, or a release that failed: that accuses, at WARN.
    const bound = [
      ...new Set(orphans.map((s) => spaceOfBinding(s.spaceId)).filter((id) => id !== null)),
    ];
    const living = new Set(
      bound.length === 0
        ? []
        : (
            (await this.db.query(`SELECT id::text AS id FROM spaces WHERE id = ANY($1::uuid[])`, [
              bound,
            ])) as { id: string }[]
          ).map((r) => r.id)
    );
    const ofDeleted = orphans.filter((s) => {
      const space = spaceOfBinding(s.spaceId);
      return space !== null && !living.has(space);
    });
    const unexplained = orphans.length - ofDeleted.length;
    if (ofDeleted.length > 0) {
      this.logger.log(
        `[AGENDA_MONTH] ${ofDeleted.length} calendar object(s) of deleted space(s) - released`
      );
    }
    if (unexplained > 0) {
      this.logger.warn(
        `[AGENDA_MONTH] ${unexplained} claimed calendar object(s) of a living space cited by no month (a write that died between its claim and its commit, or a failed release) - released`
      );
    }
    await this.releaseUncited(
      orphans.map((s) => s.mediaId),
      'reconciliation'
    );
    return orphans.length;
  }
}
