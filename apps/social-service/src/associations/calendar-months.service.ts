import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { AssociationPermissionFlag } from './entities/association-member.entity';
import { AssociationsService } from './associations.service';
import { ALL_CARTE_SPACES_SQL, MANAGED_CARTE_SPACES_SQL } from './poster-scope';
import { AGENDA_REACHED_SPACES_SQL } from '../spaces/reader-spaces';
import { CalendarMonthMedia } from './calendar-month-media';
import type { SpaceSelection } from './directory-query';
import {
  CALENDAR_MONTH_ERROR,
  type PhotoSource,
  type SheetMediaRef,
  type SheetSettings,
} from './calendar-month-rules';

/**
 * A SAVED AND PUBLISHED MONTH OF THE AGENDA (owner, 2026-12-01; migration 190).
 *
 * One project per space and month holds the sheet's photo and every setting; publishing it records
 * the PDF and the PNG it rendered, frozen, and those two files are what the agenda's readers
 * download. The bytes live in the media service (`calendar-month-media.ts`); a row holds their
 * references. docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and publishing
 * it freezes two files".
 *
 * WHO EDITS: the managers of the BDE governing the space (MANAGE_ASSO, the carte's door and the
 * export page's gate since 2026-09-14), and the platform admin. Another space answers 404, never
 * 403 - the carte's rule, `poster-scope.ts`. WHO READS: a signed-in member whose AGENDA reaches the
 * space (`AGENDA_REACHED_SPACES_SQL`), its managers and the platform admin. Nobody without a
 * session: no event is served to an anonymous reader (D40 closed, 2026-11-02), and a sheet is a
 * month of events.
 *
 * WHAT A SHEET SHOWS does not depend on who edits it: {@link spaceEvents} is the space's own feed,
 * what a student reader of it is shown - so two editors render the same sheet and agree on whether
 * the published one is older.
 *
 * EVERY WRITE OF A SPACE IS SERIALISED ON THE SPACE'S ROW (`FOR NO KEY UPDATE`, as a carte's
 * publish is); every write that changes who cites a media object also takes that object's lock
 * (`lockSheetMedia`), which the release re-reads under.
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
  pdf: SheetMediaRef;
  png: SheetMediaRef;
}

/** A saved month as its editor reads it. */
export interface MonthProjectView {
  id: string;
  month: string;
  settings: SheetSettings;
  /** The photo, or null: the sheet then has no photograph. */
  photo: SheetMediaRef | null;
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
  prefill: { month: string; settings: SheetSettings; photo: SheetMediaRef | null } | null;
  /** What is live for this month, or null when nothing is. */
  publication: MonthPublicationView | null;
}

/** One saved month in the editor's list of past and future months. */
export interface MonthListItem {
  month: string;
  publishedAt: string | null;
}

/** One published sheet a reader may download: the references carry the keys that decrypt it. */
export interface PublishedMonthSheet {
  id: string;
  month: string;
  formation: string;
  campus: string;
  publishedAt: string;
  pdf: SheetMediaRef;
  png: SheetMediaRef;
}

interface ProjectRow {
  id: string;
  month: string;
  settings: SheetSettings;
  photo: SheetMediaRef | null;
  updatedAt: Date;
}

interface PublicationRow {
  settingsFingerprint: string;
  eventsFingerprint: string;
  pdf: SheetMediaRef;
  png: SheetMediaRef;
  publishedAt: Date;
}

@Injectable()
export class CalendarMonthsService {
  private readonly logger = new Logger(CalendarMonthsService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly associations: AssociationsService,
    private readonly media: CalendarMonthMedia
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

  /**
   * The events a month's sheet of `space` draws, in `[from, to]`: the space's OWN feed - what a
   * student reader of it is shown (validated events reaching the space, "staff" ones withheld),
   * whoever the editor is. The editor's own agenda may hold more (a members-only event of their
   * association, a staff reach) or less; neither belongs on a poster for the whole space.
   */
  async spaceEvents(space: MonthSpace, window: { from: string; to: string }) {
    const events = await this.associations.listAggregatedCalendarFeed(
      window.from,
      window.to,
      undefined,
      {
        // A space row holds values of the same vocabulary the selection parses (`spaces` CHECKs).
        selection: {
          campus: space.campus as SpaceSelection['campus'],
          formation: space.formation as SpaceSelection['formation'],
        },
        spaceReader: true,
      }
    );
    this.logger.debug(
      `[AGENDA_MONTH] ${space.id.slice(0, 8)} ${window.from.slice(0, 7)}: ${events.length} event(s) on the sheet`
    );
    return events;
  }

  /** One month of one space as the editor draws it: its project, its pre-fill, its publication. */
  async editorState(
    space: MonthSpace,
    month: string,
    manager: EntityManager = this.db.manager
  ): Promise<MonthEditorState> {
    const project = await this.projectRow(manager, space.id, month);
    const prefill = project ? null : await this.prefillRow(manager, space.id, month);
    const publication = project ? await this.publicationRow(manager, project.id) : null;
    this.logger.debug(
      `[AGENDA_MONTH] state ${space.id.slice(0, 8)} ${month}: project=${project ? 'saved' : 'none'} prefill=${prefill?.month ?? 'none'} published=${publication ? 'yes' : 'no'}`
    );
    return {
      space,
      month,
      project: project ? toProjectView(project) : null,
      prefill: prefill
        ? { month: prefill.month, settings: prefill.settings, photo: prefill.photo }
        : null,
      publication: publication ? toPublicationView(publication) : null,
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
   * SAVES a month: its settings, and its photo as `photoSource` names it - `current` keeps the
   * month's own, `none` drops it, a month key COPIES the photo of that month of the same space (the
   * pre-fill of a month never saved, read from that row, never from the client), and an upload is
   * CLAIMED for the space inside this transaction. The photo it replaced is released once no row
   * cites it.
   *
   * @returns the month's state after the save.
   */
  async save(
    space: MonthSpace,
    month: string,
    settings: SheetSettings,
    photoSource: PhotoSource,
    caller: MonthCaller
  ): Promise<MonthEditorState> {
    const { state, previous } = await this.db.transaction(async (manager) => {
      await this.lockSpace(manager, space.id);
      const existing = await this.projectRow(manager, space.id, month, true);
      // Read before the write: the row object the write replaces is the evidence of what it cited.
      const previous = existing?.photo?.mediaId ?? null;
      const photo = await this.resolvePhoto(manager, space.id, existing, photoSource, caller);
      await this.upsertProject(manager, space.id, month, settings, photo);
      return {
        state: await this.editorState(space, month, manager),
        previous: previous !== null && previous !== photo?.mediaId ? previous : null,
      };
    });
    this.logger.log(
      `[AGENDA_MONTH] saved ${space.id.slice(0, 8)} ${month} by ${caller.userId.slice(0, 8)} (photo: ${photoSource.kind}${photoSource.kind === 'month' ? ` ${photoSource.month}` : ''})`
    );
    if (previous) await this.media.releaseUncited([previous], `photo of ${month} replaced`);
    return state;
  }

  /**
   * PUBLISHES a saved month: records the PDF and the PNG the editor rendered and uploaded, claimed
   * for the space inside this transaction, replacing what was live - so a reader downloads the old
   * pair or the new one, never one of each. A month never saved is refused (the carte's "a publish
   * saves first": what goes live must be reproducible by reopening it). The pair it replaced is
   * released once nothing cites it.
   */
  async publish(
    space: MonthSpace,
    month: string,
    files: { pdf: SheetMediaRef; png: SheetMediaRef },
    fingerprints: { settings: string; events: string },
    caller: MonthCaller
  ): Promise<MonthEditorState> {
    const { state, previous } = await this.db.transaction(async (manager) => {
      await this.lockSpace(manager, space.id);
      const project = await this.projectRow(manager, space.id, month, true);
      if (!project) throw notSaved(month);
      await this.media.claim(
        manager,
        [files.pdf.mediaId, files.png.mediaId],
        caller.userId,
        space.id
      );
      const old = await this.publicationRow(manager, project.id);
      await manager.query(
        `INSERT INTO calendar_month_publications
           ("projectId", pdf, png, "settingsFingerprint", "eventsFingerprint", "publishedAt")
         VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, clock_timestamp())
         ON CONFLICT ("projectId") DO UPDATE SET pdf = EXCLUDED.pdf, png = EXCLUDED.png,
           "settingsFingerprint" = EXCLUDED."settingsFingerprint",
           "eventsFingerprint" = EXCLUDED."eventsFingerprint", "publishedAt" = EXCLUDED."publishedAt"`,
        [
          project.id,
          JSON.stringify(files.pdf),
          JSON.stringify(files.png),
          fingerprints.settings,
          fingerprints.events,
        ]
      );
      const kept = new Set([files.pdf.mediaId, files.png.mediaId]);
      return {
        state: await this.editorState(space, month, manager),
        previous: old ? [old.pdf.mediaId, old.png.mediaId].filter((id) => !kept.has(id)) : [],
      };
    });
    this.logger.log(
      `[AGENDA_MONTH] published ${space.id.slice(0, 8)} ${month} by ${caller.userId.slice(0, 8)} (pdf ${files.pdf.size} B, png ${files.png.size} B)`
    );
    await this.media.releaseUncited(previous, `publication of ${month} replaced`);
    return state;
  }

  /** Takes a month's sheet offline: its readers no longer see a download. The project stays. */
  async unpublish(
    space: MonthSpace,
    month: string,
    caller: MonthCaller
  ): Promise<MonthEditorState> {
    const { state, previous } = await this.db.transaction(async (manager) => {
      await this.lockSpace(manager, space.id);
      const project = await this.projectRow(manager, space.id, month, true);
      if (!project) throw notSaved(month);
      const old = await this.publicationRow(manager, project.id);
      await manager.query(`DELETE FROM calendar_month_publications WHERE "projectId" = $1`, [
        project.id,
      ]);
      return {
        state: await this.editorState(space, month, manager),
        previous: old ? [old.pdf.mediaId, old.png.mediaId] : [],
      };
    });
    this.logger.log(
      `[AGENDA_MONTH] unpublished ${space.id.slice(0, 8)} ${month} by ${caller.userId.slice(0, 8)}`
    );
    await this.media.releaseUncited(previous, `publication of ${month} withdrawn`);
    return state;
  }

  // ── The readers ────────────────────────────────────────────────────────────

  /**
   * The published sheets of `month` the caller may download, with the references (and so the keys)
   * that open them: those of the spaces their agenda reaches, of the spaces they manage, every one
   * for the platform admin. Empty is the common answer, and the agenda then draws no button (owner:
   * "Le bouton n'apparait pas avant que ce soit pret").
   */
  async publishedSheets(month: string, caller: MonthCaller): Promise<PublishedMonthSheet[]> {
    const rows: Array<
      Omit<PublishedMonthSheet, 'publishedAt'> & { spaceId: string; publishedAt: Date }
    > = await this.db.query(
      `SELECT p.id, p.month, p."spaceId", s.formation, s.campus, pub."publishedAt", pub.pdf, pub.png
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
        pdf: r.pdf,
        png: r.png,
      }));
    this.logger.debug(
      `[AGENDA_MONTH] ${month}: ${sheets.length} of ${rows.length} published sheet(s) readable by ${caller.userId.slice(0, 8)}`
    );
    return sheets;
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
      `SELECT id, month, settings, photo, "updatedAt" FROM calendar_month_projects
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
      `SELECT id, month, settings, photo, "updatedAt" FROM calendar_month_projects
        WHERE "spaceId" = $1 AND month < $2 ORDER BY month DESC LIMIT 1`,
      [spaceId, month]
    );
    return rows[0] ?? null;
  }

  private async publicationRow(
    manager: EntityManager,
    projectId: string
  ): Promise<PublicationRow | null> {
    const rows: PublicationRow[] = await manager.query(
      `SELECT "publishedAt", "settingsFingerprint", "eventsFingerprint", pdf, png
        FROM calendar_month_publications WHERE "projectId" = $1`,
      [projectId]
    );
    return rows[0] ?? null;
  }

  /** The photo a save leaves the month with, from `source` (see {@link save}). */
  private async resolvePhoto(
    manager: EntityManager,
    spaceId: string,
    existing: ProjectRow | null,
    source: PhotoSource,
    caller: MonthCaller
  ): Promise<SheetMediaRef | null> {
    switch (source.kind) {
      case 'current':
        return existing?.photo ?? null;
      case 'none':
        return null;
      case 'upload':
        await this.media.claim(manager, [source.ref.mediaId], caller.userId, spaceId);
        return source.ref;
      case 'month': {
        const from = await this.projectRow(manager, spaceId, source.month);
        if (!from) {
          throw new ConflictException({
            code: CALENDAR_MONTH_ERROR.PHOTO_SOURCE_INVALID,
            message: `No saved month ${source.month} in this space to take the photo from`,
          });
        }
        return from.photo;
      }
    }
  }

  private async upsertProject(
    manager: EntityManager,
    spaceId: string,
    month: string,
    settings: SheetSettings,
    photo: SheetMediaRef | null
  ): Promise<void> {
    await manager.query(
      `INSERT INTO calendar_month_projects ("spaceId", month, settings, photo)
        VALUES ($1, $2, $3::jsonb, $4::jsonb)
        ON CONFLICT ("spaceId", month) DO UPDATE SET settings = EXCLUDED.settings,
          photo = EXCLUDED.photo, "updatedAt" = clock_timestamp()`,
      [spaceId, month, JSON.stringify(settings), photo ? JSON.stringify(photo) : null]
    );
  }
}

function toProjectView(row: ProjectRow): MonthProjectView {
  return {
    id: row.id,
    month: row.month,
    settings: row.settings,
    photo: row.photo,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function toPublicationView(row: PublicationRow): MonthPublicationView {
  return {
    publishedAt: new Date(row.publishedAt).toISOString(),
    settingsFingerprint: row.settingsFingerprint,
    eventsFingerprint: row.eventsFingerprint,
    pdf: row.pdf,
    png: row.png,
  };
}

function notSaved(month: string): ConflictException {
  return new ConflictException({
    code: CALENDAR_MONTH_ERROR.NOT_SAVED,
    message: `Month ${month} was never saved; save it before publishing`,
  });
}
