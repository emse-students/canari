import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { AssociationPermissionFlag } from './entities/association-member.entity';
import { AssociationsService } from './associations.service';
import { ALL_CARTE_SPACES_SQL, MANAGED_CARTE_SPACES_SQL } from './poster-scope';
import { AGENDA_REACHED_SPACES_SQL } from '../spaces/reader-spaces';
import {
  CALENDAR_MONTH_ERROR,
  type PhotoSource,
  type PublishedFileKind,
  type SheetSettings,
} from './calendar-month-rules';

/**
 * A SAVED AND PUBLISHED MONTH OF THE AGENDA (owner, 2026-12-01; migration 189).
 *
 * One project per space and month holds the sheet's photo and every setting; publishing it stores
 * the PDF and the PNG it rendered, frozen, and those two files are what the agenda's readers
 * download. docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and publishing it
 * freezes two files".
 *
 * WHO EDITS: the managers of the BDE governing the space (MANAGE_ASSO, the carte's door and the
 * export page's gate since 2026-09-14), and the platform admin. Another space answers 404, never
 * 403 - the carte's rule, `poster-scope.ts`. WHO READS: a signed-in member whose AGENDA reaches the
 * space (`AGENDA_REACHED_SPACES_SQL`), its managers and the platform admin. Nobody without a
 * session: no event is served to an anonymous reader (D40 closed, 2026-11-02), and a sheet is a
 * month of events.
 *
 * EVERY WRITE OF A SPACE IS SERIALISED ON THE SPACE'S ROW (`FOR NO KEY UPDATE`, as a carte's
 * publish is): a photo is shared by the months that copied it, so whether it is still cited is
 * decided by one writer at a time.
 */

/** Who asks: the platform admin reaches every space, anyone else the spaces they manage. */
export interface MonthCaller {
  userId: string;
  isGlobalAdmin: boolean;
}

/** A space a caller may edit months of. */
export interface MonthSpace {
  id: string;
  formation: string;
  campus: string;
}

/** What is live for a month, as its editor reads it. */
export interface MonthPublicationView {
  publishedAt: string;
  /** Fingerprint of the saved settings and photo the published files were rendered from. */
  settingsFingerprint: string;
  /** Fingerprint of the events the published files were rendered from. */
  eventsFingerprint: string;
  pdfBytes: number;
  pngBytes: number;
}

/** A saved month as its editor reads it. */
export interface MonthProjectView {
  id: string;
  month: string;
  settings: SheetSettings;
  /** The public media id of the photo, or null: the sheet then has no photograph. */
  photoMediaId: string | null;
  updatedAt: string;
}

/** Everything the editor needs to draw one month of one space. */
export interface MonthEditorState {
  space: MonthSpace;
  month: string;
  /** The saved month, or null when it was never saved. */
  project: MonthProjectView | null;
  /**
   * The latest EARLIER saved month of the space, or null - what a month never saved starts from
   * (owner: "pre-rempli a partir du mois precedent"). Absent once the month has its own project.
   */
  prefill: { month: string; settings: SheetSettings; photoMediaId: string | null } | null;
  /** What is live for this month, or null when nothing is. */
  publication: MonthPublicationView | null;
}

/** One saved month in the editor's list of past and future months. */
export interface MonthListItem {
  month: string;
  publishedAt: string | null;
}

/** One published sheet a reader may download. */
export interface PublishedMonthSheet {
  id: string;
  month: string;
  formation: string;
  campus: string;
  publishedAt: string;
}

/** A published file, ready to send. */
export interface PublishedMonthFile {
  month: string;
  bytes: Buffer;
}

interface ProjectRow {
  id: string;
  month: string;
  settings: SheetSettings;
  photoMediaId: string | null;
  updatedAt: Date;
}

@Injectable()
export class CalendarMonthsService {
  private readonly logger = new Logger(CalendarMonthsService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly associations: AssociationsService
  ) {}

  // ── Scope ──────────────────────────────────────────────────────────────────

  /** The spaces the caller may edit months of: the carte's door, read with the same SQL. */
  async listSpaces(caller: MonthCaller): Promise<MonthSpace[]> {
    const rows: MonthSpace[] = caller.isGlobalAdmin
      ? await this.db.query(ALL_CARTE_SPACES_SQL)
      : await this.db.query(MANAGED_CARTE_SPACES_SQL, [
          caller.userId,
          AssociationPermissionFlag.MANAGE_ASSO,
        ]);
    this.logger.debug(
      `[AGENDA_MONTH] spaces for ${caller.userId.slice(0, 8)}: ${rows.length}${caller.isGlobalAdmin ? ' (platform admin)' : ''}`
    );
    return rows;
  }

  /**
   * The space `spaceId` if the caller manages it.
   *
   * @throws NotFoundException (`CALENDAR_MONTH_SPACE_UNKNOWN`) when it does not exist OR the caller
   *   does not manage it - one answer, so a manager cannot learn another BDE's months exist.
   */
  async managedSpace(spaceId: unknown, caller: MonthCaller): Promise<MonthSpace> {
    const space =
      typeof spaceId === 'string'
        ? (await this.listSpaces(caller)).find((s) => s.id === spaceId)
        : undefined;
    if (!space) {
      this.logger.warn(
        `[AGENDA_MONTH] ${caller.userId.slice(0, 8)} named a space it does not manage - answered 404`
      );
      throw new NotFoundException({
        code: CALENDAR_MONTH_ERROR.SPACE_UNKNOWN,
        message: 'Space not found',
      });
    }
    return space;
  }

  // ── The editor ─────────────────────────────────────────────────────────────

  /** One month of one space as the editor draws it: its project, its pre-fill, its publication. */
  async editorState(
    space: MonthSpace,
    month: string,
    manager: EntityManager = this.db.manager
  ): Promise<MonthEditorState> {
    const project = await this.projectRow(manager, space.id, month);
    const prefill = project ? null : await this.prefillRow(manager, space.id, month);
    const publication = project ? await this.publicationView(manager, project.id) : null;
    this.logger.debug(
      `[AGENDA_MONTH] state ${space.id.slice(0, 8)} ${month}: project=${project ? 'saved' : 'none'} prefill=${prefill?.month ?? 'none'} published=${publication ? 'yes' : 'no'}`
    );
    return {
      space,
      month,
      project: project ? toProjectView(project) : null,
      prefill: prefill
        ? { month: prefill.month, settings: prefill.settings, photoMediaId: prefill.photoMediaId }
        : null,
      publication,
    };
  }

  /** Every saved month of the space, newest first, with when it went live. */
  async listMonths(space: MonthSpace): Promise<MonthListItem[]> {
    const rows: Array<{ month: string; publishedAt: Date | null }> = await this.db.query(
      `SELECT p.month, pub."publishedAt" FROM calendar_month_projects p
        LEFT JOIN calendar_month_publications pub ON pub."projectId" = p.id
        WHERE p."spaceId" = $1 ORDER BY p.month DESC`,
      [space.id]
    );
    return rows.map((r) => ({
      month: r.month,
      publishedAt: r.publishedAt ? new Date(r.publishedAt).toISOString() : null,
    }));
  }

  /**
   * SAVES a month: its settings, and its photo as `photoSource` names it. The client never sends a
   * media id: `current` keeps the month's own, `none` drops it, and a month key COPIES the photo of
   * that month of the same space - the pre-fill of a month never saved. So every id this table
   * holds came from {@link setPhoto}, which is what makes releasing one safe (`releasePhotos`).
   *
   * @returns the month's state after the save.
   */
  async save(
    space: MonthSpace,
    month: string,
    settings: SheetSettings,
    photoSource: PhotoSource,
    authorization: string | undefined
  ): Promise<MonthEditorState> {
    const { state, released } = await this.db.transaction(async (manager) => {
      await this.lockSpace(manager, space.id);
      const existing = await this.projectRow(manager, space.id, month, true);
      const previous = existing?.photoMediaId ?? null;
      const photo = await this.resolvePhoto(manager, space.id, existing, photoSource);
      await this.upsertProject(manager, space.id, month, settings, photo);
      const released = await this.uncitedPhotos(manager, previous, photo);
      return { state: await this.editorState(space, month, manager), released };
    });
    this.logger.log(
      `[AGENDA_MONTH] saved ${space.id.slice(0, 8)} ${month} (photo: ${photoSource.kind}${photoSource.kind === 'month' ? ` ${photoSource.month}` : ''})`
    );
    await this.releasePhotos(released, authorization);
    return state;
  }

  /**
   * CHOOSING A PHOTO SAVES THE MONTH: the image is stored as a PUBLIC media asset at the 1600 px
   * `content` bound (the form question's path, `uploadPublicImage`) and the month is saved with it
   * and with the settings the editor holds - which the palette has just re-derived from that image.
   * The previous photo is released when no other month of the space still cites it.
   */
  async setPhoto(
    space: MonthSpace,
    month: string,
    settings: SheetSettings,
    file: { buffer: Buffer; mimetype: string },
    authorization: string
  ): Promise<MonthEditorState> {
    const mediaId = await this.associations.uploadPublicImage(file, authorization, 'content');
    let outcome: { state: MonthEditorState; released: string[] };
    try {
      outcome = await this.db.transaction(async (manager) => {
        await this.lockSpace(manager, space.id);
        const existing = await this.projectRow(manager, space.id, month, true);
        const previous = existing?.photoMediaId ?? null;
        await this.upsertProject(manager, space.id, month, settings, mediaId);
        const released = await this.uncitedPhotos(manager, previous, mediaId);
        return { state: await this.editorState(space, month, manager), released };
      });
    } catch (err) {
      // The asset was stored and nothing will ever cite it: it goes, and the failure is the answer.
      this.logger.warn(
        `[AGENDA_MONTH] photo save failed for ${space.id.slice(0, 8)} ${month}, releasing ${mediaId}: ${String(err)}`
      );
      await this.associations.deleteMediaBestEffort(mediaId, authorization);
      throw err;
    }
    this.logger.log(`[AGENDA_MONTH] photo set for ${space.id.slice(0, 8)} ${month}: ${mediaId}`);
    await this.releasePhotos(outcome.released, authorization);
    return outcome.state;
  }

  /**
   * STAGES one file of a publish in flight: the PDF or the PNG, tagged with the attempt that sends
   * it. The two travel in separate requests because the host drops a body over 10 MiB
   * (docs/wiki/infrastructure/host-waf-body-limit.md); nothing a reader sees changes until
   * {@link publish} moves both. A month never saved is refused here already.
   */
  async stagePart(
    space: MonthSpace,
    month: string,
    kind: PublishedFileKind,
    attempt: string,
    bytes: Buffer
  ): Promise<void> {
    await this.db.transaction(async (manager) => {
      await this.lockSpace(manager, space.id);
      const project = await this.projectRow(manager, space.id, month, true);
      if (!project) throw notSaved(month);
      await manager.query(
        `INSERT INTO calendar_month_publish_parts ("projectId", kind, attempt, bytes)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT ("projectId", kind) DO UPDATE SET attempt = EXCLUDED.attempt, bytes = EXCLUDED.bytes`,
        [project.id, kind, attempt, bytes]
      );
    });
    this.logger.log(
      `[AGENDA_MONTH] staged the ${kind} of ${space.id.slice(0, 8)} ${month} (attempt ${attempt.slice(0, 8)}, ${bytes.length} B)`
    );
  }

  /**
   * PUBLISHES a saved month: moves the two files staged under `attempt` into its publication, in
   * one transaction, replacing what was live - so a reader downloads the old pair or the new one,
   * never one of each. A month never saved is refused (the carte's "a publish saves first": what
   * goes live must be reproducible by reopening it), and so is an attempt missing a file.
   */
  async publish(
    space: MonthSpace,
    month: string,
    attempt: string,
    fingerprints: { settings: string; events: string },
    caller: MonthCaller
  ): Promise<MonthEditorState> {
    const state = await this.db.transaction(async (manager) => {
      await this.lockSpace(manager, space.id);
      const project = await this.projectRow(manager, space.id, month, true);
      if (!project) throw notSaved(month);
      const parts: Array<{ kind: PublishedFileKind }> = await manager.query(
        `SELECT kind FROM calendar_month_publish_parts WHERE "projectId" = $1 AND attempt = $2`,
        [project.id, attempt]
      );
      const kinds = new Set(parts.map((p) => p.kind));
      if (!kinds.has('pdf') || !kinds.has('png')) {
        this.logger.warn(
          `[AGENDA_MONTH] publish of ${space.id.slice(0, 8)} ${month} refused: attempt ${attempt.slice(0, 8)} holds ${[...kinds].join('+') || 'no file'}`
        );
        throw new ConflictException({
          code: CALENDAR_MONTH_ERROR.PARTS_MISSING,
          message: 'Both files of this publish were not received; publish again',
        });
      }
      await manager.query(
        `INSERT INTO calendar_month_publications
           ("projectId", pdf, png, "settingsFingerprint", "eventsFingerprint", "publishedAt")
         SELECT $1,
           (SELECT bytes FROM calendar_month_publish_parts WHERE "projectId" = $1 AND kind = 'pdf'),
           (SELECT bytes FROM calendar_month_publish_parts WHERE "projectId" = $1 AND kind = 'png'),
           $2, $3, clock_timestamp()
         ON CONFLICT ("projectId") DO UPDATE SET pdf = EXCLUDED.pdf, png = EXCLUDED.png,
           "settingsFingerprint" = EXCLUDED."settingsFingerprint",
           "eventsFingerprint" = EXCLUDED."eventsFingerprint", "publishedAt" = EXCLUDED."publishedAt"`,
        [project.id, fingerprints.settings, fingerprints.events]
      );
      await manager.query(`DELETE FROM calendar_month_publish_parts WHERE "projectId" = $1`, [
        project.id,
      ]);
      return this.editorState(space, month, manager);
    });
    this.logger.log(
      `[AGENDA_MONTH] published ${space.id.slice(0, 8)} ${month} by ${caller.userId.slice(0, 8)} (attempt ${attempt.slice(0, 8)})`
    );
    return state;
  }

  /** Takes a month's sheet offline: its readers no longer see a download. The project stays. */
  async unpublish(
    space: MonthSpace,
    month: string,
    caller: MonthCaller
  ): Promise<MonthEditorState> {
    const state = await this.db.transaction(async (manager) => {
      await this.lockSpace(manager, space.id);
      const project = await this.projectRow(manager, space.id, month, true);
      if (!project) throw notSaved(month);
      await manager.query(`DELETE FROM calendar_month_publications WHERE "projectId" = $1`, [
        project.id,
      ]);
      return this.editorState(space, month, manager);
    });
    this.logger.log(
      `[AGENDA_MONTH] unpublished ${space.id.slice(0, 8)} ${month} by ${caller.userId.slice(0, 8)}`
    );
    return state;
  }

  // ── The readers ────────────────────────────────────────────────────────────

  /**
   * The published sheets of `month` the caller may download: those of the spaces their agenda
   * reaches, of the spaces they manage, every one for the platform admin. Empty is the common
   * answer, and the agenda then draws no button (owner: "Le bouton n'apparait pas avant que ce soit
   * pret").
   */
  async publishedSheets(month: string, caller: MonthCaller): Promise<PublishedMonthSheet[]> {
    const rows: Array<PublishedMonthSheet & { spaceId: string; publishedAt: Date }> =
      await this.db.query(
        `SELECT p.id, p.month, p."spaceId", s.formation, s.campus, pub."publishedAt"
          FROM calendar_month_publications pub
          JOIN calendar_month_projects p ON p.id = pub."projectId"
          JOIN spaces s ON s.id = p."spaceId"
          WHERE p.month = $1 ORDER BY s.campus, s.formation`,
        [month]
      );
    if (rows.length === 0) return [];
    const readable = await this.readableFilter(caller);
    const sheets = rows
      .filter((r) => readable(r))
      .map((r) => ({
        id: r.id,
        month: r.month,
        formation: r.formation,
        campus: r.campus,
        publishedAt: new Date(r.publishedAt).toISOString(),
      }));
    this.logger.debug(
      `[AGENDA_MONTH] ${month}: ${sheets.length} of ${rows.length} published sheet(s) readable by ${caller.userId.slice(0, 8)}`
    );
    return sheets;
  }

  /**
   * One published file of the month project `projectId`, if the caller may read it.
   *
   * @throws NotFoundException when nothing is published under that id OR the caller may not read
   *   it - one answer, as for every other agenda object a reader cannot see.
   */
  async publishedFile(
    projectId: string,
    kind: 'pdf' | 'png',
    caller: MonthCaller
  ): Promise<PublishedMonthFile> {
    const rows: Array<{
      month: string;
      spaceId: string;
      formation: string;
      campus: string;
      bytes: Buffer;
    }> = await this.db.query(
      `SELECT p.month, p."spaceId", s.formation, s.campus, pub.${kind === 'pdf' ? 'pdf' : 'png'} AS bytes
        FROM calendar_month_publications pub
        JOIN calendar_month_projects p ON p.id = pub."projectId"
        JOIN spaces s ON s.id = p."spaceId"
        WHERE pub."projectId" = $1`,
      [projectId]
    );
    const row = rows[0];
    if (!row || !(await this.readableFilter(caller))(row)) {
      this.logger.warn(
        `[AGENDA_MONTH] ${caller.userId.slice(0, 8)} asked for the ${kind} of ${projectId.slice(0, 8)}: ${row ? 'not a reader of its space' : 'nothing published'} - answered 404`
      );
      throw new NotFoundException('Published month not found');
    }
    this.logger.debug(
      `[AGENDA_MONTH] ${kind} of ${row.month} (${row.formation} x ${row.campus}) sent to ${caller.userId.slice(0, 8)}`
    );
    return { month: row.month, bytes: Buffer.from(row.bytes) };
  }

  /**
   * Whether the caller may read the sheet of a space: the platform admin always; anyone else when
   * the space is one their agenda reaches (named by its natural key, the vocabulary of
   * `AGENDA_REACHED_SPACES_SQL`) or one they manage.
   */
  private async readableFilter(
    caller: MonthCaller
  ): Promise<(row: { spaceId: string; formation: string; campus: string }) => boolean> {
    if (caller.isGlobalAdmin) return () => true;
    const [reached, managed] = await Promise.all([
      this.db.query(AGENDA_REACHED_SPACES_SQL, [caller.userId]) as Promise<
        Array<{ formation: string; campus: string }>
      >,
      this.listSpaces(caller),
    ]);
    const reachedKeys = new Set(reached.map((s) => `${s.formation}|${s.campus}`));
    const managedIds = new Set(managed.map((s) => s.id));
    return (row) =>
      managedIds.has(row.spaceId) || reachedKeys.has(`${row.formation}|${row.campus}`);
  }

  // ── Rows ───────────────────────────────────────────────────────────────────

  /** Serialises every write of one space (see the class comment). */
  private async lockSpace(manager: EntityManager, spaceId: string): Promise<void> {
    await manager.query(`SELECT id FROM spaces WHERE id = $1 FOR NO KEY UPDATE`, [spaceId]);
  }

  private async projectRow(
    manager: EntityManager,
    spaceId: string,
    month: string,
    forUpdate = false
  ): Promise<ProjectRow | null> {
    const rows: ProjectRow[] = await manager.query(
      `SELECT id, month, settings, "photoMediaId", "updatedAt" FROM calendar_month_projects
        WHERE "spaceId" = $1 AND month = $2${forUpdate ? ' FOR UPDATE' : ''}`,
      [spaceId, month]
    );
    return rows[0] ?? null;
  }

  /** The latest saved month of the space before `month`, the pre-fill of a month never saved. */
  private async prefillRow(
    manager: EntityManager,
    spaceId: string,
    month: string
  ): Promise<ProjectRow | null> {
    const rows: ProjectRow[] = await manager.query(
      `SELECT id, month, settings, "photoMediaId", "updatedAt" FROM calendar_month_projects
        WHERE "spaceId" = $1 AND month < $2 ORDER BY month DESC LIMIT 1`,
      [spaceId, month]
    );
    return rows[0] ?? null;
  }

  private async publicationView(
    manager: EntityManager,
    projectId: string
  ): Promise<MonthPublicationView | null> {
    const rows: Array<Omit<MonthPublicationView, 'publishedAt'> & { publishedAt: Date }> =
      await manager.query(
        `SELECT "publishedAt", "settingsFingerprint", "eventsFingerprint",
            octet_length(pdf)::int AS "pdfBytes", octet_length(png)::int AS "pngBytes"
          FROM calendar_month_publications WHERE "projectId" = $1`,
        [projectId]
      );
    const row = rows[0];
    return row ? { ...row, publishedAt: new Date(row.publishedAt).toISOString() } : null;
  }

  /** The photo a save leaves the month with, from `source` (see {@link save}). */
  private async resolvePhoto(
    manager: EntityManager,
    spaceId: string,
    existing: ProjectRow | null,
    source: PhotoSource
  ): Promise<string | null> {
    if (source.kind === 'current') return existing?.photoMediaId ?? null;
    if (source.kind === 'none') return null;
    const from = await this.projectRow(manager, spaceId, source.month);
    if (!from) {
      throw new ConflictException({
        code: CALENDAR_MONTH_ERROR.PHOTO_SOURCE_INVALID,
        message: `No saved month ${source.month} in this space to take the photo from`,
      });
    }
    return from.photoMediaId;
  }

  private async upsertProject(
    manager: EntityManager,
    spaceId: string,
    month: string,
    settings: SheetSettings,
    photoMediaId: string | null
  ): Promise<void> {
    await manager.query(
      `INSERT INTO calendar_month_projects ("spaceId", month, settings, "photoMediaId")
        VALUES ($1, $2, $3::jsonb, $4)
        ON CONFLICT ("spaceId", month) DO UPDATE SET settings = EXCLUDED.settings,
          "photoMediaId" = EXCLUDED."photoMediaId", "updatedAt" = clock_timestamp()`,
      [spaceId, month, JSON.stringify(settings), photoMediaId]
    );
  }

  /**
   * Of the photos a write stopped citing (`previous`, minus the one it now cites), those NO month
   * cites any more - read under the space's lock, after the write, so a copy made by another save
   * of the same space is seen.
   */
  private async uncitedPhotos(
    manager: EntityManager,
    previous: string | null,
    kept: string | null
  ): Promise<string[]> {
    if (previous === null || previous === kept) return [];
    const cited: unknown[] = await manager.query(
      `SELECT 1 FROM calendar_month_projects WHERE "photoMediaId" = $1 LIMIT 1`,
      [previous]
    );
    return cited.length === 0 ? [previous] : [];
  }

  /**
   * Deletes photos no month cites, after the write committed. The ALLOWLIST is the column: every id
   * named here was read from `calendar_month_projects."photoMediaId"`, which only {@link setPhoto}
   * fills (a save copies one month's id to another, never takes one from the client) - so this
   * can never delete a logo, a poster or another feature's asset.
   */
  private async releasePhotos(ids: string[], authorization: string | undefined): Promise<void> {
    for (const id of ids) {
      if (!authorization) {
        this.logger.warn(`[AGENDA_MONTH] photo ${id} is uncited but no credential to release it`);
        continue;
      }
      this.logger.log(`[AGENDA_MONTH] releasing photo ${id}: no month cites it any more`);
      await this.associations.deleteMediaBestEffort(id, authorization);
    }
  }
}

function toProjectView(row: ProjectRow): MonthProjectView {
  return {
    id: row.id,
    month: row.month,
    settings: row.settings,
    photoMediaId: row.photoMediaId,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function notSaved(month: string): ConflictException {
  return new ConflictException({
    code: CALENDAR_MONTH_ERROR.NOT_SAVED,
    message: `Month ${month} was never saved; save it before publishing`,
  });
}
