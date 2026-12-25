import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { AssociationPermissionFlag } from './entities/association-member.entity';
import { AssociationsService } from './associations.service';
import { ALL_CARTE_SPACES_SQL, MANAGED_CARTE_SPACES_SQL } from './poster-scope';
import { AGENDA_REACHED_SPACES_SQL } from '../spaces/reader-spaces';
import { CalendarMonthMedia } from './calendar-month-media';
import type { SeriesReadMode } from './calendar-series-read';
import type { SpaceSelection } from './directory-query';
import {
  CALENDAR_MONTH_ERROR,
  parseSpaceIds,
  type PhotoSource,
  type SheetMediaRef,
  type SheetSettings,
} from './calendar-month-rules';

/**
 * A SAVED AND PUBLISHED MONTH OF THE AGENDA (owner, 2026-12-01; migrations 190 and 218).
 *
 * One project per month holds the sheet's photo and every setting, and COVERS ONE OR SEVERAL SPACES
 * (owner, 2026-12-16: "une seule publication" - one PDF and one PNG attached to every ticked
 * space, never the same file published once per space). A space belongs to at most ONE project per
 * month: `calendar_month_project_spaces` carries `UNIQUE (spaceId, month)`. Publishing records the
 * PDF and the PNG the editor rendered, frozen, and those two files are what the readers of EVERY
 * covered space download. The bytes live in the media service (`calendar-month-media.ts`); a row
 * holds their references. docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and
 * publishing it freezes two files".
 *
 * WHO EDITS: the managers of the BDE governing the space (MANAGE_ASSO, the carte's door and the
 * export page's gate since 2026-09-14), and the platform admin. A request naming ANY space the
 * caller does not manage answers 404, never 403 - the carte's rule, `poster-scope.ts`. WHO READS: a
 * signed-in member whose AGENDA reaches ONE of the covered spaces (`AGENDA_REACHED_SPACES_SQL`), a
 * manager of one, and the platform admin. Nobody without a session: no event is served to an
 * anonymous reader (D40 closed, 2026-11-02), and a sheet is a month of events.
 *
 * WHAT A SHEET SHOWS does not depend on who edits it: {@link spaceEvents} is the UNION of the
 * ticked spaces' own feeds, what a student reader of each is shown (owner, 2026-12-16: "tous ceux
 * des espaces coches") - so two editors render the same sheet and agree on whether the published
 * one is older.
 *
 * SAVING MERGES: ticking spaces that already belong to DIFFERENT saved projects of the month makes
 * the save absorb them - the most recently updated one is kept, the others (and their
 * publications) are deleted, because a space has one project per month. The editor says how many
 * a save would absorb (`absorbed`: the spaces and the publication of each) before it does.
 *
 * ANY MANAGER OF ONE OF A SHEET'S SPACES MAY EDIT IT (owner, 2026-12-16), so a sheet spanning two
 * associations' spaces is editable by both. A manager still names only spaces they manage, and a
 * save KEEPS every space of the projects it touches that the caller does not manage
 * ({@link foreignIds}, shown as `sharedSpaces`): they can add their own spaces to a shared sheet
 * and free their own, never free or take another association's. The platform admin manages all.
 *
 * EVERY WRITE IS SERIALISED ON THE SPACES' ROWS (`FOR NO KEY UPDATE`, in id order, as a carte's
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
  /** The ids of the spaces the saved month covers (and its publication is attached to). */
  spaceIds: string[];
  updatedAt: string;
}

/** Everything the editor needs to draw one month of one or several spaces. */
export interface MonthEditorState {
  /** The ticked spaces, in id order. */
  spaces: MonthSpace[];
  month: string;
  /**
   * The saved month covering the ticked spaces (the most recently updated when several do), or null
   * when none was ever saved.
   */
  project: MonthProjectView | null;
  /**
   * The OTHER saved projects of the month covering a ticked space: a save would replace each of
   * them, and its publication, by this one. Empty is the ordinary answer.
   */
  absorbed: AbsorbedSheet[];
  /**
   * The spaces of the touched projects the caller does not manage: a save keeps them on the sheet,
   * the caller can neither add nor remove them.
   */
  sharedSpaces: MonthSpace[];
  /**
   * The latest EARLIER saved month covering a ticked space, or null - what a month never saved
   * starts from (owner: "pre-rempli a partir du mois precedent"). Absent once the month has its
   * own project.
   */
  prefill: {
    month: string;
    settings: SheetSettings;
    photo: SheetMediaRef | null;
    spaceIds: string[];
  } | null;
  /** What is live for this month, or null when nothing is. */
  publication: MonthPublicationView | null;
}

/** A saved sheet a save would replace, as the editor's warning names it. */
export interface AbsorbedSheet {
  /** The spaces it covers. */
  spaces: Array<{ formation: string; campus: string }>;
  /** Whether it is live: its publication goes with it. */
  published: boolean;
  publishedAt: string | null;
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
  /** The first covered space the reader may read (kept for clients older than 2026-12-16). */
  formation: string;
  campus: string;
  /** Every space the sheet covers, so a reader sees what it is for. */
  spaces: Array<{ formation: string; campus: string }>;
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
  /** The spaces the project covers, in id order. */
  spaceIds: string[];
}

interface PublicationRow {
  settingsFingerprint: string;
  eventsFingerprint: string;
  pdf: SheetMediaRef;
  png: SheetMediaRef;
  publishedAt: Date;
}

/** The columns every read of a project selects, with its spaces folded in. */
const PROJECT_COLUMNS = `p.id, p.month, p.settings, p.photo, p."updatedAt",
  (SELECT array_agg(l2."spaceId"::text ORDER BY l2."spaceId") FROM calendar_month_project_spaces l2
    WHERE l2."projectId" = p.id) AS "spaceIds"`;

/** The ids of the projects of `$2` covering a space among `$1`. */
const COVERING_PROJECT_IDS = `SELECT l."projectId" FROM calendar_month_project_spaces l
  WHERE l.month = $2 AND l."spaceId" = ANY($1::uuid[])`;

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
   * The spaces `spaceIds` (a JSON array or a comma-separated string), in id order, if the caller
   * manages EVERY one of them.
   *
   * @throws BadRequestException (`CALENDAR_MONTH_SPACE_IDS_INVALID`) when none is named or one is
   *   malformed.
   * @throws NotFoundException (`CALENDAR_MONTH_SPACE_UNKNOWN`) when one does not exist OR the caller
   *   does not manage it - one answer, so a manager cannot learn another BDE's months exist.
   */
  async managedSpaces(spaceIds: unknown, caller: MonthCaller): Promise<MonthSpace[]> {
    const ids = parseSpaceIds(spaceIds);
    const managed = await this.listSpaces(caller);
    const spaces = ids.map((id) => managed.find((s) => s.id === id));
    if (spaces.some((s) => !s)) {
      this.logger.warn(
        `[AGENDA_MONTH] ${caller.userId.slice(0, 8)} named a space it does not manage - answered 404`
      );
      throw new NotFoundException({
        statusCode: 404,
        code: CALENDAR_MONTH_ERROR.SPACE_UNKNOWN,
        message: 'Space not found',
      });
    }
    return spaces as MonthSpace[];
  }

  // ── The editor ─────────────────────────────────────────────────────────────

  /**
   * The events a month's sheet of `spaces` draws, in `[from, to]`: the UNION of each space's OWN
   * feed - what a student reader of it is shown (validated events reaching the space, "staff" ones
   * withheld), whoever the editor is - an event reaching several ticked spaces counted once. The
   * editor's own agenda may hold more (a members-only event of their association, a staff reach) or
   * less; neither belongs on a poster for the whole space.
   */
  async spaceEvents(
    spaces: MonthSpace[],
    window: { from: string; to: string },
    /** `expand` for an editor that keys its lists by `occurrenceKey ?? id`: a poster draws EVERY session. */
    occurrences: SeriesReadMode = 'next'
  ) {
    const byId = new Map<string, Awaited<ReturnType<typeof this.spaceFeed>>[number]>();
    for (const space of spaces) {
      for (const event of await this.spaceFeed(space, window, occurrences)) {
        // A session is its series id plus its own key: one id alone would keep only the first.
        const key = `${event.id}~${(event as { occurrenceKey?: string }).occurrenceKey ?? ''}`;
        if (!byId.has(key)) byId.set(key, event);
      }
    }
    const events = [...byId.values()].sort(
      (a, b) => String(a.startsAt).localeCompare(String(b.startsAt)) || a.id.localeCompare(b.id)
    );
    this.logger.debug(
      `[AGENDA_MONTH] ${spaces.length} space(s) ${window.from.slice(0, 7)}: ${events.length} event(s) on the sheet`
    );
    return events;
  }

  /** One space's own feed (see {@link spaceEvents}). */
  private spaceFeed(
    space: MonthSpace,
    window: { from: string; to: string },
    occurrences: SeriesReadMode
  ) {
    return this.associations.listAggregatedCalendarFeed(window.from, window.to, undefined, {
      occurrences,
      // A space row holds values of the same vocabulary the selection parses (`spaces` CHECKs).
      selection: {
        campus: space.campus as SpaceSelection['campus'],
        formation: space.formation as SpaceSelection['formation'],
      },
      spaceReader: true,
    });
  }

  /**
   * One month of the ticked spaces as the editor draws it: its project, its pre-fill, its
   * publication, and how many other projects a save would absorb.
   */
  async editorState(
    spaces: MonthSpace[],
    month: string,
    caller: MonthCaller,
    manager: EntityManager = this.db.manager
  ): Promise<MonthEditorState> {
    const ids = spaces.map((s) => s.id);
    const covering = await this.coveringProjects(manager, ids, month);
    const project = covering[0] ?? null;
    const named: MonthSpace[] =
      covering.length > 0 ? await manager.query(ALL_CARTE_SPACES_SQL) : [];
    const nameOf = (id: string) => named.find((s) => s.id === id);
    const absorbed: AbsorbedSheet[] = [];
    for (const other of covering.slice(1)) {
      const pub = await this.publicationRow(manager, other.id);
      absorbed.push({
        spaces: other.spaceIds.flatMap((id) => {
          const space = nameOf(id);
          return space ? [{ formation: space.formation, campus: space.campus }] : [];
        }),
        published: pub !== null,
        publishedAt: pub ? new Date(pub.publishedAt).toISOString() : null,
      });
    }
    const sharedSpaces = (await this.foreignIds(covering, caller)).flatMap(
      (id) => nameOf(id) ?? []
    );
    const prefill = project ? null : await this.prefillRow(manager, ids, month);
    const publication = project ? await this.publicationRow(manager, project.id) : null;
    this.logger.debug(
      `[AGENDA_MONTH] state ${spaces.length} space(s) ${month}: project=${project ? 'saved' : 'none'} absorbs=${absorbed.length} shared=${sharedSpaces.length} prefill=${prefill?.month ?? 'none'} published=${publication ? 'yes' : 'no'}`
    );
    return {
      spaces: [...spaces].sort((a, b) => a.id.localeCompare(b.id)),
      month,
      project: project ? toProjectView(project) : null,
      absorbed,
      sharedSpaces,
      prefill: prefill
        ? {
            month: prefill.month,
            settings: prefill.settings,
            photo: prefill.photo,
            spaceIds: prefill.spaceIds,
          }
        : null,
      publication: publication ? toPublicationView(publication) : null,
    };
  }

  /** Every saved month covering a ticked space, newest first, with when it went live. */
  async listMonths(spaces: MonthSpace[]): Promise<MonthListItem[]> {
    const rows: Array<{ month: string; publishedAt: Date | null }> = await this.db.query(
      `SELECT p.month, pub."publishedAt" FROM calendar_month_projects p
        LEFT JOIN calendar_month_publications pub ON pub."projectId" = p.id
        WHERE p.id IN (SELECT "projectId" FROM calendar_month_project_spaces
                        WHERE "spaceId" = ANY($1::uuid[]))
        ORDER BY p.month DESC, p."updatedAt" DESC, p.id`,
      [spaces.map((s) => s.id)]
    );
    // Two projects of one month (a space of each) show as ONE month: the most recent leads.
    const seen = new Set<string>();
    return rows
      .filter((r) => !seen.has(r.month) && seen.add(r.month))
      .map((r) => ({
        month: r.month,
        publishedAt: r.publishedAt ? new Date(r.publishedAt).toISOString() : null,
      }));
  }

  /**
   * SAVES a month for the ticked spaces: its settings, its photo as `photoSource` names it -
   * `current` keeps the month's own, `none` drops it, a month key COPIES the photo of that month of
   * a project covering a ticked space (the pre-fill of a month never saved, read from that row,
   * never from the client), and an upload is CLAIMED inside this transaction - and the SET of
   * spaces it covers: exactly the ticked ones. The projects of the month already covering a ticked
   * space are merged into one (see the class comment), what a ticked-then-unticked space left is
   * freed. The photos and publications it replaced are released once no row cites them.
   *
   * @returns the month's state after the save.
   */
  async save(
    spaces: MonthSpace[],
    month: string,
    settings: SheetSettings,
    photoSource: PhotoSource,
    caller: MonthCaller
  ): Promise<MonthEditorState> {
    const ids = spaces.map((s) => s.id).sort();
    const { state, previous } = await this.db.transaction(async (manager) => {
      const covering = await this.lockedCovering(manager, ids, month);
      const foreign = await this.foreignIds(covering, caller);
      // The caller's own ticks, plus the spaces of the touched projects they do not manage.
      const finalIds = [...new Set([...ids, ...foreign])].sort();
      if (foreign.length > 0) {
        this.logger.debug(
          `[AGENDA_MONTH] save of ${month} by ${caller.userId.slice(0, 8)} keeps ${foreign.length} space(s) it does not manage on the sheet`
        );
      }
      const [primary, ...absorbed] = covering;
      // Read before the write: the rows the write replaces are the evidence of what they cited.
      const released: string[] = primary?.photo ? [primary.photo.mediaId] : [];
      for (const other of absorbed) {
        if (other.photo) released.push(other.photo.mediaId);
        const pub = await this.publicationRow(manager, other.id);
        if (pub) released.push(pub.pdf.mediaId, pub.png.mediaId);
      }
      const photo = await this.resolvePhoto(
        manager,
        finalIds,
        primary ?? null,
        photoSource,
        caller
      );
      if (absorbed.length > 0) {
        this.logger.warn(
          `[AGENDA_MONTH] save of ${month} by ${caller.userId.slice(0, 8)} absorbs ${absorbed.length} other saved project(s) covering a ticked space`
        );
        await manager.query(`DELETE FROM calendar_month_projects WHERE id = ANY($1::uuid[])`, [
          absorbed.map((p) => p.id),
        ]);
      }
      const projectId = await this.upsertProject(manager, primary ?? null, month, settings, photo);
      await this.setSpaces(manager, projectId, finalIds, month);
      return {
        state: await this.editorState(spaces, month, caller, manager),
        previous: released.filter((id) => id !== photo?.mediaId),
      };
    });
    this.logger.log(
      `[AGENDA_MONTH] saved ${ids.length} space(s) ${month} by ${caller.userId.slice(0, 8)} (photo: ${photoSource.kind}${photoSource.kind === 'month' ? ` ${photoSource.month}` : ''})`
    );
    if (previous.length > 0) {
      await this.media.releaseUncited(previous, `photo or publication of ${month} replaced`);
    }
    return state;
  }

  /**
   * PUBLISHES a saved month: records the PDF and the PNG the editor rendered and uploaded, claimed
   * for the sheet inside this transaction, replacing what was live - so a reader downloads the old
   * pair or the new one, never one of each. The ONE pair is attached to every space the saved
   * project covers. A month never saved is refused (the carte's "a publish saves first": what goes
   * live must be reproducible by reopening it), and so is one whose saved spaces are not the ticked
   * ones. The pair it replaced is released once nothing cites it.
   */
  async publish(
    spaces: MonthSpace[],
    month: string,
    files: { pdf: SheetMediaRef; png: SheetMediaRef },
    fingerprints: { settings: string; events: string },
    caller: MonthCaller
  ): Promise<MonthEditorState> {
    const ids = spaces.map((s) => s.id).sort();
    const { state, previous } = await this.db.transaction(async (manager) => {
      const project = await this.savedProject(manager, ids, month, caller);
      await this.media.claim(
        manager,
        [files.pdf.mediaId, files.png.mediaId],
        caller.userId,
        project.spaceIds[0]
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
        state: await this.editorState(spaces, month, caller, manager),
        previous: old ? [old.pdf.mediaId, old.png.mediaId].filter((id) => !kept.has(id)) : [],
      };
    });
    this.logger.log(
      `[AGENDA_MONTH] published ${ids.length} space(s) ${month} by ${caller.userId.slice(0, 8)} (pdf ${files.pdf.size} B, png ${files.png.size} B)`
    );
    await this.media.releaseUncited(previous, `publication of ${month} replaced`);
    return state;
  }

  /**
   * Takes a month's sheet offline, for EVERY space it covers: its readers no longer see a
   * download. The project stays.
   */
  async unpublish(
    spaces: MonthSpace[],
    month: string,
    caller: MonthCaller
  ): Promise<MonthEditorState> {
    const ids = spaces.map((s) => s.id).sort();
    const { state, previous } = await this.db.transaction(async (manager) => {
      const project = await this.savedProject(manager, ids, month, caller);
      const old = await this.publicationRow(manager, project.id);
      await manager.query(`DELETE FROM calendar_month_publications WHERE "projectId" = $1`, [
        project.id,
      ]);
      return {
        state: await this.editorState(spaces, month, caller, manager),
        previous: old ? [old.pdf.mediaId, old.png.mediaId] : [],
      };
    });
    this.logger.log(
      `[AGENDA_MONTH] unpublished ${ids.length} space(s) ${month} by ${caller.userId.slice(0, 8)}`
    );
    await this.media.releaseUncited(previous, `publication of ${month} withdrawn`);
    return state;
  }

  // ── The readers ────────────────────────────────────────────────────────────

  /**
   * The published sheets of `month` the caller may download, with the references (and so the keys)
   * that open them: those covering a space their agenda reaches or they manage, every one for the
   * platform admin. ONE sheet per publication, however many spaces it covers - a reader of two of
   * them is not offered the same file twice. Empty is the common answer, and the agenda then draws
   * no button (owner: "Le bouton n'apparait pas avant que ce soit pret").
   */
  async publishedSheets(month: string, caller: MonthCaller): Promise<PublishedMonthSheet[]> {
    const rows: Array<{
      id: string;
      month: string;
      publishedAt: Date;
      pdf: SheetMediaRef;
      png: SheetMediaRef;
      spaces: Array<{ id: string; formation: string; campus: string }>;
    }> = await this.db.query(
      `SELECT p.id, p.month, pub."publishedAt", pub.pdf, pub.png,
          (SELECT json_agg(json_build_object('id', s.id, 'formation', s.formation, 'campus', s.campus)
                           ORDER BY s.campus, s.formation)
             FROM calendar_month_project_spaces l JOIN spaces s ON s.id = l."spaceId"
            WHERE l."projectId" = p.id) AS spaces
        FROM calendar_month_publications pub
        JOIN calendar_month_projects p ON p.id = pub."projectId"
        WHERE p.month = $1 ORDER BY p.id`,
      [month]
    );
    if (rows.length === 0) return [];
    const readable = await this.readableFilter(caller);
    const sheets: PublishedMonthSheet[] = [];
    for (const r of rows) {
      const spaces = r.spaces ?? [];
      const first = spaces.find((s) => readable({ spaceId: s.id, ...s }));
      if (!first) continue;
      sheets.push({
        id: r.id,
        month: r.month,
        formation: first.formation,
        campus: first.campus,
        spaces: spaces.map((s) => ({ formation: s.formation, campus: s.campus })),
        publishedAt: new Date(r.publishedAt).toISOString(),
        pdf: r.pdf,
        png: r.png,
      });
    }
    sheets.sort(
      (a, b) => a.campus.localeCompare(b.campus) || a.formation.localeCompare(b.formation)
    );
    this.logger.debug(
      `[AGENDA_MONTH] ${month}: ${sheets.length} of ${rows.length} published sheet(s) readable by ${caller.userId.slice(0, 8)}`
    );
    return sheets;
  }

  /**
   * Whether the caller may read the sheet of a space: the platform admin always; anyone else when
   * the space is one their agenda reaches (named by its natural key, the vocabulary of
   * `AGENDA_REACHED_SPACES_SQL`) or one they manage. A sheet is readable when ANY space it covers is.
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

  /** Serialises every write touching these spaces (see the class comment), in id order. */
  private async lockSpaces(manager: EntityManager, spaceIds: string[]): Promise<void> {
    await manager.query(
      `SELECT id FROM spaces WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
      [[...new Set(spaceIds)].sort()]
    );
  }

  /**
   * The projects of `month` covering a ticked space, the most recently updated first: the first is
   * the one a save keeps. Not locked - see {@link lockedCovering}.
   */
  private async coveringProjects(
    manager: EntityManager,
    spaceIds: string[],
    month: string
  ): Promise<ProjectRow[]> {
    const rows: ProjectRow[] = await manager.query(
      `SELECT ${PROJECT_COLUMNS} FROM calendar_month_projects p
        WHERE p.id IN (${COVERING_PROJECT_IDS}) ORDER BY p."updatedAt" DESC, p.id`,
      [spaceIds, month]
    );
    return rows;
  }

  /**
   * {@link coveringProjects} read UNDER the locks of the ticked spaces AND of every space those
   * projects cover: the first read finds which spaces to lock, the second is the truth.
   */
  private async lockedCovering(
    manager: EntityManager,
    spaceIds: string[],
    month: string
  ): Promise<ProjectRow[]> {
    const first = await this.coveringProjects(manager, spaceIds, month);
    await this.lockSpaces(manager, [...spaceIds, ...first.flatMap((p) => p.spaceIds)]);
    return this.coveringProjects(manager, spaceIds, month);
  }

  /**
   * The ONE project a publish or an unpublish acts on, under lock: it must exist, cover exactly the
   * ticked spaces and be alone on them.
   */
  private async savedProject(
    manager: EntityManager,
    spaceIds: string[],
    month: string,
    caller: MonthCaller
  ): Promise<ProjectRow> {
    const covering = await this.lockedCovering(manager, spaceIds, month);
    const project = covering[0];
    if (!project) throw notSaved(month);
    // The saved set is the caller's ticks plus the spaces they cannot touch: see foreignIds.
    const foreign = await this.foreignIds(covering, caller);
    const expected = [...new Set([...spaceIds, ...foreign])].sort();
    const sameSet =
      project.spaceIds.length === expected.length &&
      project.spaceIds.every((id, i) => id === expected[i]);
    if (covering.length > 1 || !sameSet) {
      this.logger.warn(
        `[AGENDA_MONTH] ${month}: refused for ${caller.userId.slice(0, 8)} - the ticked spaces are not the saved ones (${spaceIds.length} ticked, ${project.spaceIds.length} saved, ${covering.length} project(s))`
      );
      throw new ConflictException({
        statusCode: 409,
        code: CALENDAR_MONTH_ERROR.SPACES_NOT_SAVED,
        message: `The spaces of ${month} changed since it was saved; save it before publishing`,
      });
    }
    return project;
  }

  /**
   * The spaces of `projects` the caller does not manage, sorted: a save keeps them on the sheet
   * (owner, 2026-12-16: any manager of a shared sheet's spaces edits it, none frees another
   * association's space). The platform admin manages every space, so none.
   */
  private async foreignIds(projects: ProjectRow[], caller: MonthCaller): Promise<string[]> {
    if (caller.isGlobalAdmin || projects.length === 0) return [];
    const managed = new Set((await this.listSpaces(caller)).map((s) => s.id));
    return [
      ...new Set(projects.flatMap((p) => p.spaceIds).filter((id) => !managed.has(id))),
    ].sort();
  }

  /** The latest saved month before `month` covering a ticked space, the pre-fill of one never saved. */
  private async prefillRow(
    manager: EntityManager,
    spaceIds: string[],
    month: string
  ): Promise<ProjectRow | null> {
    const rows: ProjectRow[] = await manager.query(
      `SELECT ${PROJECT_COLUMNS} FROM calendar_month_projects p
        WHERE p.month < $2 AND p.id IN (SELECT "projectId" FROM calendar_month_project_spaces
                                         WHERE "spaceId" = ANY($1::uuid[]))
        ORDER BY p.month DESC, p."updatedAt" DESC, p.id LIMIT 1`,
      [spaceIds, month]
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
    spaceIds: string[],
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
        // The binding names the lowest ticked space id: any covered space would do, and a stable
        // one keeps the claim reproducible.
        await this.media.claim(manager, [source.ref.mediaId], caller.userId, spaceIds[0]);
        return source.ref;
      case 'month': {
        const [from] = await this.coveringProjects(manager, spaceIds, source.month);
        if (!from) {
          throw new ConflictException({
            statusCode: 409,
            code: CALENDAR_MONTH_ERROR.PHOTO_SOURCE_INVALID,
            message: `No saved month ${source.month} covering these spaces to take the photo from`,
          });
        }
        return from.photo;
      }
    }
  }

  /** Updates the kept project, or inserts the first one; returns its id. */
  private async upsertProject(
    manager: EntityManager,
    existing: ProjectRow | null,
    month: string,
    settings: SheetSettings,
    photo: SheetMediaRef | null
  ): Promise<string> {
    const photoJson = photo ? JSON.stringify(photo) : null;
    if (existing) {
      await manager.query(
        `UPDATE calendar_month_projects SET settings = $2::jsonb, photo = $3::jsonb,
           "updatedAt" = clock_timestamp() WHERE id = $1`,
        [existing.id, JSON.stringify(settings), photoJson]
      );
      return existing.id;
    }
    const rows: Array<{ id: string }> = await manager.query(
      `INSERT INTO calendar_month_projects (month, settings, photo)
        VALUES ($1, $2::jsonb, $3::jsonb) RETURNING id`,
      [month, JSON.stringify(settings), photoJson]
    );
    return rows[0].id;
  }

  /** Makes the project cover EXACTLY `spaceIds`: frees the others, links the missing. */
  private async setSpaces(
    manager: EntityManager,
    projectId: string,
    spaceIds: string[],
    month: string
  ): Promise<void> {
    await manager.query(
      `DELETE FROM calendar_month_project_spaces
        WHERE "projectId" = $1 AND NOT ("spaceId" = ANY($2::uuid[]))`,
      [projectId, spaceIds]
    );
    await manager.query(
      `INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month)
        SELECT $1, s, $3 FROM unnest($2::uuid[]) AS s ON CONFLICT DO NOTHING`,
      [projectId, spaceIds, month]
    );
  }
}

function toProjectView(row: ProjectRow): MonthProjectView {
  return {
    id: row.id,
    month: row.month,
    settings: row.settings,
    photo: row.photo,
    spaceIds: row.spaceIds ?? [],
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
    statusCode: 409,
    code: CALENDAR_MONTH_ERROR.NOT_SAVED,
    message: `Month ${month} was never saved; save it before publishing`,
  });
}
