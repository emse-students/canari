import { ConflictException, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { CalendarMonthsService, type MonthCaller } from './calendar-months.service';
import type { AssociationsService } from './associations.service';
import type { CalendarMonthMedia } from './calendar-month-media';
import {
  CALENDAR_MONTH_ERROR,
  type SheetMediaRef,
  type SheetSettings,
} from './calendar-month-rules';
import { ALL_CARTE_SPACES_SQL, MANAGED_CARTE_SPACES_SQL } from './poster-scope';
import { AGENDA_REACHED_SPACES_SQL } from '../spaces/reader-spaces';

const SPACE = {
  id: '11111111-1111-4111-8111-111111111111',
  formation: 'ICM',
  campus: 'saint-etienne',
};
const OTHER = {
  id: '22222222-2222-4222-8222-222222222222',
  formation: 'ISMIN',
  campus: 'gardanne',
};
const THIRD = {
  id: '33333333-3333-4333-8333-333333333333',
  formation: 'ISMIN',
  campus: 'saint-etienne',
};
const SETTINGS = { bgOpacity: 100 } as unknown as SheetSettings;
const MANAGER: MonthCaller = { userId: 'manager-0001', isGlobalAdmin: false };
const READER: MonthCaller = { userId: 'reader-00001', isGlobalAdmin: false };
const ADMIN: MonthCaller = { userId: 'admin-000001', isGlobalAdmin: true };

const ref = (mediaId: string, mimeType = 'image/webp'): SheetMediaRef => ({
  mediaId,
  key: 'a'.repeat(64),
  iv: 'b'.repeat(24),
  mimeType,
  size: 10,
});

interface Project {
  id: string;
  month: string;
  settings: SheetSettings;
  photo: SheetMediaRef | null;
  /** Monotonic: the bigger, the more recently updated. */
  updatedAt: number;
}

interface Publication {
  pdf: SheetMediaRef;
  png: SheetMediaRef;
  settingsFingerprint: string;
  eventsFingerprint: string;
  publishedAt: Date;
}

interface Link {
  projectId: string;
  spaceId: string;
  month: string;
}

const ALL = [SPACE, OTHER, THIRD];

/**
 * An in-memory stand-in for the three tables and the scope reads, answering by the SQL it is
 * handed. Enough to judge the service's decisions; the SQL itself is judged on a real database by
 * `calendar-month-project-spaces.integration.spec.ts` (the migration's constraints) and the
 * reading owed on dev.
 */
function fakeDb(opts: {
  projects?: Project[];
  links?: Link[];
  publications?: Record<string, Publication>;
  managedBy?: Record<string, (typeof SPACE)[]>;
  reachedBy?: Record<string, Array<{ formation: string; campus: string }>>;
}) {
  const projects = opts.projects ?? [];
  const links = opts.links ?? [];
  const live = new Map(Object.entries(opts.publications ?? {}));
  let clock = 1000;
  let serial = 0;
  const withSpaces = (p: Project) => ({
    ...p,
    updatedAt: new Date(p.updatedAt),
    spaceIds: links
      .filter((l) => l.projectId === p.id)
      .map((l) => l.spaceId)
      .sort(),
  });
  const byRecency = (a: Project, b: Project) =>
    b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql === MANAGED_CARTE_SPACES_SQL) {
      // A manager manages every space unless a test says otherwise.
      return opts.managedBy?.[params[0] as string] ?? (params[0] === MANAGER.userId ? ALL : []);
    }
    if (sql === ALL_CARTE_SPACES_SQL) return ALL;
    if (sql === AGENDA_REACHED_SPACES_SQL) return opts.reachedBy?.[params[0] as string] ?? [];
    if (sql.includes('FOR NO KEY UPDATE')) return [];
    if (sql.includes('INSERT INTO calendar_month_publications')) {
      const [projectId, pdf, png, settingsFingerprint, eventsFingerprint] = params as string[];
      live.set(projectId, {
        pdf: JSON.parse(pdf),
        png: JSON.parse(png),
        settingsFingerprint,
        eventsFingerprint,
        publishedAt: new Date(0),
      });
      return [];
    }
    if (sql.startsWith('DELETE FROM calendar_month_publications')) {
      live.delete(params[0] as string);
      return [];
    }
    if (sql.startsWith('DELETE FROM calendar_month_projects')) {
      // The cascade of the schema: links and publication go with the project.
      for (const id of params[0] as string[]) {
        projects.splice(
          projects.findIndex((p) => p.id === id),
          1
        );
        for (let i = links.length - 1; i >= 0; i--)
          if (links[i].projectId === id) links.splice(i, 1);
        live.delete(id);
      }
      return [];
    }
    if (sql.includes('p.id IN (SELECT l."projectId"')) {
      const [ids, month] = params as [string[], string];
      const hit = new Set(
        links.filter((l) => l.month === month && ids.includes(l.spaceId)).map((l) => l.projectId)
      );
      return projects
        .filter((p) => hit.has(p.id))
        .sort(byRecency)
        .map(withSpaces);
    }
    if (sql.includes('p.month < $2')) {
      const [ids, month] = params as [string[], string];
      const hit = new Set(links.filter((l) => ids.includes(l.spaceId)).map((l) => l.projectId));
      return projects
        .filter((p) => hit.has(p.id) && p.month < month)
        .sort((a, b) => b.month.localeCompare(a.month) || byRecency(a, b))
        .slice(0, 1)
        .map(withSpaces);
    }
    if (sql.startsWith('UPDATE calendar_month_projects')) {
      const [id, settings, photo] = params as [string, string, string | null];
      Object.assign(
        projects.find((p) => p.id === id)!,
        {
          settings: JSON.parse(settings),
          photo: photo === null ? null : JSON.parse(photo),
          updatedAt: ++clock,
        }
      );
      return [];
    }
    if (sql.startsWith('INSERT INTO calendar_month_projects')) {
      const [month, settings, photo] = params as [string, string, string | null];
      const id = `p-new-${++serial}`;
      projects.push({
        id,
        month,
        settings: JSON.parse(settings),
        photo: photo === null ? null : JSON.parse(photo),
        updatedAt: ++clock,
      });
      return [{ id }];
    }
    if (sql.startsWith('DELETE FROM calendar_month_project_spaces')) {
      const [projectId, keep] = params as [string, string[]];
      for (let i = links.length - 1; i >= 0; i--) {
        if (links[i].projectId === projectId && !keep.includes(links[i].spaceId))
          links.splice(i, 1);
      }
      return [];
    }
    if (sql.startsWith('INSERT INTO calendar_month_project_spaces')) {
      const [projectId, ids, month] = params as [string, string[], string];
      for (const spaceId of ids) {
        if (links.some((l) => l.projectId === projectId && l.spaceId === spaceId)) continue;
        // The schema's UNIQUE (spaceId, month): a save that forgot to free a space fails here.
        if (links.some((l) => l.spaceId === spaceId && l.month === month)) {
          throw new Error('23505 calendar_month_project_spaces_space_month');
        }
        links.push({ projectId, spaceId, month });
      }
      return [];
    }
    if (sql.includes('FROM calendar_month_publications WHERE "projectId" = $1')) {
      const pub = live.get(params[0] as string);
      return pub ? [pub] : [];
    }
    if (sql.includes('LEFT JOIN calendar_month_publications')) {
      const ids = (params[0] as string[]) ?? [];
      const hit = new Set(links.filter((l) => ids.includes(l.spaceId)).map((l) => l.projectId));
      return projects
        .filter((p) => hit.has(p.id))
        .sort((a, b) => b.month.localeCompare(a.month) || byRecency(a, b))
        .map((p) => ({ month: p.month, publishedAt: live.get(p.id)?.publishedAt ?? null }));
    }
    if (sql.includes('FROM calendar_month_publications pub')) {
      return projects
        .filter((p) => p.month === params[0] && live.has(p.id))
        .map((p) => ({
          ...live.get(p.id)!,
          id: p.id,
          month: p.month,
          spaces: links
            .filter((l) => l.projectId === p.id)
            .map((l) => ALL.find((s) => s.id === l.spaceId)!),
        }));
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  });
  const manager = { query };
  const db = {
    query,
    manager,
    transaction: async <T>(fn: (m: typeof manager) => Promise<T>) => fn(manager),
  };
  return { db: db as unknown as DataSource, projects, links, live };
}

function service(db: DataSource) {
  const associations = { listAggregatedCalendarFeed: jest.fn(async (): Promise<unknown[]> => []) };
  const media = {
    claim: jest.fn(async () => undefined),
    releaseUncited: jest.fn(async () => undefined),
  };
  return {
    svc: new CalendarMonthsService(
      db,
      associations as unknown as AssociationsService,
      media as unknown as CalendarMonthMedia
    ),
    associations,
    media,
  };
}

let stamp = 1;
/** A saved project of `month` covering `spaces`. */
const saved = (
  month: string,
  photo: SheetMediaRef | null,
  spaces: Array<{ id: string }> = [SPACE],
  id = `p-${month}`
) => ({
  project: { id, month, settings: SETTINGS, photo, updatedAt: stamp++ } as Project,
  links: spaces.map((s) => ({ projectId: id, spaceId: s.id, month })),
});

/** The tables of several saved projects, for `fakeDb`. */
const tables = (...rows: Array<ReturnType<typeof saved>>) => ({
  projects: rows.map((r) => r.project),
  links: rows.flatMap((r) => r.links),
});

const FP = { settings: 'a'.repeat(64), events: 'b'.repeat(64) };
const FILES = { pdf: ref('pdf-1', 'application/pdf'), png: ref('png-1', 'image/png') };
const PUB = {
  ...FILES,
  settingsFingerprint: FP.settings,
  eventsFingerprint: FP.events,
  publishedAt: new Date(0),
};

describe('CalendarMonthsService', () => {
  describe('which spaces a caller may name', () => {
    it('answers 404 for a space the caller does not manage, never 403', async () => {
      const { db } = fakeDb({ managedBy: { [MANAGER.userId]: [SPACE] } });
      const { svc } = service(db);
      await expect(svc.managedSpaces(OTHER.id, MANAGER)).rejects.toBeInstanceOf(NotFoundException);
      await expect(svc.managedSpaces([SPACE.id], MANAGER)).resolves.toEqual([SPACE]);
    });

    it('answers 404 when ONE of several named spaces is not managed', async () => {
      const { db } = fakeDb({ managedBy: { [MANAGER.userId]: [SPACE, OTHER] } });
      const { svc } = service(db);
      await expect(svc.managedSpaces([SPACE.id, THIRD.id], MANAGER)).rejects.toBeInstanceOf(
        NotFoundException
      );
      // A query string names them comma-separated, a body as an array; both land sorted.
      await expect(svc.managedSpaces(`${OTHER.id},${SPACE.id}`, MANAGER)).resolves.toEqual([
        SPACE,
        OTHER,
      ]);
    });

    it('answers 400 for none, a malformed id, or the same id twice counted once', async () => {
      const { db } = fakeDb({ managedBy: { [MANAGER.userId]: [SPACE] } });
      const { svc } = service(db);
      await expect(svc.managedSpaces(undefined, MANAGER)).rejects.toMatchObject({
        response: { code: CALENDAR_MONTH_ERROR.SPACE_IDS_INVALID },
      });
      await expect(svc.managedSpaces(['nope'], MANAGER)).rejects.toMatchObject({
        response: { code: CALENDAR_MONTH_ERROR.SPACE_IDS_INVALID },
      });
      await expect(svc.managedSpaces([SPACE.id, SPACE.id], MANAGER)).resolves.toEqual([SPACE]);
    });
  });

  describe('what the sheet shows', () => {
    it("draws the sheet from each SPACE's own feed, never the editor's agenda", async () => {
      const { db } = fakeDb({});
      const { svc, associations } = service(db);
      await svc.spaceEvents([SPACE], { from: 'a', to: 'b' });
      expect(associations.listAggregatedCalendarFeed).toHaveBeenCalledWith('a', 'b', undefined, {
        occurrences: 'next',
        selection: { campus: SPACE.campus, formation: SPACE.formation },
        spaceReader: true,
      });
    });

    it('is the UNION of the ticked spaces, an event reaching two of them counted once', async () => {
      const { db } = fakeDb({});
      const { svc, associations } = service(db);
      const feeds: Record<string, unknown[]> = {
        ICM: [
          { id: 'e1', startsAt: '2026-12-02T10:00:00.000Z' },
          { id: 'both', startsAt: '2026-12-05T10:00:00.000Z' },
        ],
        ISMIN: [
          { id: 'both', startsAt: '2026-12-05T10:00:00.000Z' },
          { id: 'e2', startsAt: '2026-12-01T10:00:00.000Z' },
        ],
      };
      associations.listAggregatedCalendarFeed.mockImplementation(
        async (...args: unknown[]) =>
          feeds[(args[3] as { selection: { formation: string } }).selection.formation]
      );
      const events = (await svc.spaceEvents([SPACE, OTHER], { from: 'a', to: 'b' })) as Array<{
        id: string;
      }>;
      expect(events.map((e) => e.id)).toEqual(['e2', 'e1', 'both']);
    });

    it('draws EVERY session of a series (an editor that opted in), each counted once per id and key', async () => {
      const { db } = fakeDb({});
      const { svc, associations } = service(db);
      const session = (occurrenceKey: string, startsAt: string) => ({
        id: 'series',
        occurrenceKey,
        startsAt,
      });
      associations.listAggregatedCalendarFeed.mockResolvedValue([
        session('t1', '2026-12-07T17:00:00.000Z'),
        session('t2', '2026-12-14T17:00:00.000Z'),
      ]);
      const events = (await svc.spaceEvents(
        [SPACE, OTHER],
        { from: 'a', to: 'b' },
        'expand'
      )) as unknown as Array<{
        occurrenceKey: string;
      }>;
      expect(events.map((e) => e.occurrenceKey)).toEqual(['t1', 't2']);
      expect(associations.listAggregatedCalendarFeed).toHaveBeenCalledWith(
        'a',
        'b',
        undefined,
        expect.objectContaining({ occurrences: 'expand' })
      );
    });
  });

  describe('the editor state', () => {
    it('pre-fills a month never saved from the latest EARLIER month covering a ticked space', async () => {
      const { db } = fakeDb(
        tables(saved('2026-10', ref('a')), saved('2026-11', ref('b'), [SPACE, OTHER]))
      );
      const { svc } = service(db);
      const state = await svc.editorState([SPACE], '2026-12', MANAGER);
      expect(state.project).toBeNull();
      expect(state.prefill).toEqual({
        month: '2026-11',
        settings: SETTINGS,
        photo: ref('b'),
        spaceIds: [SPACE.id, OTHER.id],
      });
    });

    it('reads the ONE project of the month covering the ticked spaces, with its spaces', async () => {
      const { db } = fakeDb(tables(saved('2026-12', null, [SPACE, OTHER])));
      const { svc } = service(db);
      const state = await svc.editorState([OTHER], '2026-12', MANAGER);
      expect(state.project?.spaceIds).toEqual([SPACE.id, OTHER.id]);
      expect(state.absorbed).toEqual([]);
      expect(state.sharedSpaces).toEqual([]);
    });

    it('names exactly which sheets and publications a save would absorb', async () => {
      const { db } = fakeDb({
        ...tables(saved('2026-12', null, [SPACE], 'p-a'), saved('2026-12', null, [OTHER], 'p-b')),
        publications: {
          'p-a': {
            pdf: ref('pdf-1', 'application/pdf'),
            png: ref('png-1', 'image/png'),
            settingsFingerprint: 'c'.repeat(64),
            eventsFingerprint: 'd'.repeat(64),
            publishedAt: new Date(0),
          },
        },
      });
      const { svc } = service(db);
      const state = await svc.editorState([SPACE, OTHER], '2026-12', MANAGER);
      expect(state.absorbed).toEqual([
        {
          spaces: [{ formation: SPACE.formation, campus: SPACE.campus }],
          published: true,
          publishedAt: new Date(0).toISOString(),
        },
      ]);
      // The most recently updated one leads.
      expect(state.project?.id).toBe('p-b');
    });

    it('lists a month once even when two projects of it cover the ticked spaces', async () => {
      const { db } = fakeDb(
        tables(
          saved('2026-12', null, [SPACE], 'p-a'),
          saved('2026-12', null, [OTHER], 'p-b'),
          saved('2026-11', null, [SPACE], 'p-c')
        )
      );
      const { svc } = service(db);
      const months = await svc.listMonths([SPACE, OTHER]);
      expect(months.map((m) => m.month)).toEqual(['2026-12', '2026-11']);
    });
  });

  describe('saving', () => {
    it('creates ONE project linked to every ticked space', async () => {
      const { db, projects, links } = fakeDb({});
      const { svc } = service(db);
      const state = await svc.save(
        [SPACE, OTHER, THIRD],
        '2026-12',
        SETTINGS,
        { kind: 'none' },
        MANAGER
      );
      expect(projects).toHaveLength(1);
      expect(links.map((l) => l.spaceId).sort()).toEqual([SPACE.id, OTHER.id, THIRD.id].sort());
      expect(state.project?.spaceIds).toHaveLength(3);
    });

    it('frees a space that was unticked, keeping the project and its other spaces', async () => {
      const { db, projects, links } = fakeDb(tables(saved('2026-12', null, [SPACE, OTHER])));
      const { svc } = service(db);
      await svc.save([SPACE], '2026-12', SETTINGS, { kind: 'current' }, MANAGER);
      expect(projects).toHaveLength(1);
      expect(links.map((l) => l.spaceId)).toEqual([SPACE.id]);
    });

    it('MERGES the projects already covering the ticked spaces: the newest stays, the others go', async () => {
      const { db, projects, links, live } = fakeDb({
        ...tables(
          saved('2026-12', ref('photo-a'), [SPACE], 'p-a'),
          saved('2026-12', ref('photo-b'), [OTHER], 'p-b')
        ),
        publications: { 'p-a': PUB },
      });
      const { svc, media } = service(db);
      const state = await svc.save(
        [SPACE, OTHER],
        '2026-12',
        SETTINGS,
        { kind: 'current' },
        MANAGER
      );
      expect(projects.map((p) => p.id)).toEqual(['p-b']);
      expect(links.map((l) => l.projectId)).toEqual(['p-b', 'p-b']);
      expect(state.project?.photo).toEqual(ref('photo-b'));
      // The absorbed project's publication went with it, and its objects are handed to the release.
      expect(live.has('p-a')).toBe(false);
      expect(media.releaseUncited).toHaveBeenCalledWith(
        expect.arrayContaining(['photo-a', 'pdf-1', 'png-1']),
        expect.any(String)
      );
    });

    it('lets a manager of ONE space of a shared sheet save it, and keeps the other space on it', async () => {
      const { db, links } = fakeDb({
        ...tables(saved('2026-12', null, [SPACE, OTHER])),
        managedBy: { [MANAGER.userId]: [SPACE] },
      });
      const { svc } = service(db);
      const state = await svc.save([SPACE], '2026-12', SETTINGS, { kind: 'current' }, MANAGER);
      // Not refused, and the space they do not manage is neither freed nor taken.
      expect(links.map((l) => l.spaceId).sort()).toEqual([SPACE.id, OTHER.id]);
      expect(state.project?.spaceIds).toEqual([SPACE.id, OTHER.id]);
      expect(state.sharedSpaces).toEqual([OTHER]);
    });

    it('lets that manager ADD a space they manage to the shared sheet', async () => {
      const { db, links } = fakeDb({
        ...tables(saved('2026-12', null, [SPACE, OTHER])),
        managedBy: { [MANAGER.userId]: [SPACE, THIRD] },
      });
      const { svc } = service(db);
      await svc.save([SPACE, THIRD], '2026-12', SETTINGS, { kind: 'current' }, MANAGER);
      expect(links.map((l) => l.spaceId).sort()).toEqual([SPACE.id, OTHER.id, THIRD.id].sort());
    });

    it('frees an unticked space only when the caller manages it too', async () => {
      // Manages both: unticking OTHER frees it.
      const both = fakeDb({
        ...tables(saved('2026-12', null, [SPACE, OTHER])),
        managedBy: { [MANAGER.userId]: [SPACE, OTHER] },
      });
      await service(both.db).svc.save([SPACE], '2026-12', SETTINGS, { kind: 'current' }, MANAGER);
      expect(both.links.map((l) => l.spaceId)).toEqual([SPACE.id]);
      // Manages SPACE only: OTHER stays however they tick.
      const one = fakeDb({
        ...tables(saved('2026-12', null, [SPACE, OTHER])),
        managedBy: { [MANAGER.userId]: [SPACE] },
      });
      await service(one.db).svc.save([SPACE], '2026-12', SETTINGS, { kind: 'current' }, MANAGER);
      expect(one.links.map((l) => l.spaceId).sort()).toEqual([SPACE.id, OTHER.id]);
    });

    it('keeps the unmanaged spaces of an ABSORBED project too', async () => {
      const { db, links, projects } = fakeDb({
        ...tables(
          saved('2026-12', null, [SPACE], 'p-a'),
          saved('2026-12', null, [THIRD, OTHER], 'p-b')
        ),
        managedBy: { [MANAGER.userId]: [SPACE, THIRD] },
      });
      const { svc } = service(db);
      await svc.save([SPACE, THIRD], '2026-12', SETTINGS, { kind: 'current' }, MANAGER);
      expect(projects).toHaveLength(1);
      expect(links.map((l) => l.spaceId).sort()).toEqual([SPACE.id, OTHER.id, THIRD.id].sort());
    });

    it('copies the pre-filled photo from that month, claims nothing and releases nothing', async () => {
      const { db, projects } = fakeDb(tables(saved('2026-11', ref('b'))));
      const { svc, media } = service(db);
      await svc.save([SPACE], '2026-12', SETTINGS, { kind: 'month', month: '2026-11' }, MANAGER);
      expect(projects.find((p) => p.month === '2026-12')?.photo).toEqual(ref('b'));
      expect(media.claim).not.toHaveBeenCalled();
      expect(media.releaseUncited).not.toHaveBeenCalled();
    });

    it('refuses to copy the photo of a month no ticked space ever saved', async () => {
      const { db } = fakeDb({});
      const { svc } = service(db);
      await expect(
        svc.save([SPACE], '2026-12', SETTINGS, { kind: 'month', month: '2026-11' }, MANAGER)
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('claims an uploaded photo for the lowest ticked space and releases the replaced one', async () => {
      const { db, projects } = fakeDb(tables(saved('2026-12', ref('old'), [SPACE, OTHER])));
      const { svc, media } = service(db);
      await svc.save(
        [OTHER, SPACE],
        '2026-12',
        SETTINGS,
        { kind: 'upload', ref: ref('new') },
        MANAGER
      );
      expect(media.claim).toHaveBeenCalledWith(
        expect.anything(),
        ['new'],
        MANAGER.userId,
        SPACE.id
      );
      expect(projects[0].photo).toEqual(ref('new'));
      // The release re-reads the citations itself: another month may still cite `old`.
      expect(media.releaseUncited).toHaveBeenCalledWith(['old'], expect.any(String));
    });

    it('writes nothing when the media service refuses the claim', async () => {
      const { db, projects } = fakeDb(tables(saved('2026-12', ref('old'))));
      const { svc, media } = service(db);
      media.claim.mockRejectedValueOnce(new Error('MEDIA_NOT_YOURS'));
      await expect(
        svc.save([SPACE], '2026-12', SETTINGS, { kind: 'upload', ref: ref('stranger') }, MANAGER)
      ).rejects.toThrow('MEDIA_NOT_YOURS');
      expect(projects[0].photo).toEqual(ref('old'));
      expect(media.releaseUncited).not.toHaveBeenCalled();
    });
  });

  describe('publishing', () => {
    it('refuses to publish a month never saved', async () => {
      const { db } = fakeDb({});
      const { svc, media } = service(db);
      await expect(svc.publish([SPACE], '2026-12', FILES, FP, MANAGER)).rejects.toMatchObject({
        response: { code: CALENDAR_MONTH_ERROR.NOT_SAVED },
      });
      expect(media.claim).not.toHaveBeenCalled();
    });

    it('refuses to publish for spaces that are not the saved ones: save first', async () => {
      const { db, live } = fakeDb(tables(saved('2026-12', null, [SPACE])));
      const { svc, media } = service(db);
      await expect(
        svc.publish([SPACE, OTHER], '2026-12', FILES, FP, MANAGER)
      ).rejects.toMatchObject({ response: { code: CALENDAR_MONTH_ERROR.SPACES_NOT_SAVED } });
      expect(media.claim).not.toHaveBeenCalled();
      expect(live.size).toBe(0);
    });

    it('refuses to publish while several saved projects still cover the ticked spaces', async () => {
      const { db } = fakeDb(
        tables(saved('2026-12', null, [SPACE], 'p-a'), saved('2026-12', null, [OTHER], 'p-b'))
      );
      const { svc } = service(db);
      await expect(
        svc.publish([SPACE, OTHER], '2026-12', FILES, FP, MANAGER)
      ).rejects.toMatchObject({ response: { code: CALENDAR_MONTH_ERROR.SPACES_NOT_SAVED } });
    });

    it('lets a manager of one space of a shared sheet publish it for all its spaces', async () => {
      const { db, live } = fakeDb({
        ...tables(saved('2026-12', null, [SPACE, OTHER], 'p-a')),
        managedBy: { [MANAGER.userId]: [SPACE] },
      });
      const { svc } = service(db);
      const state = await svc.publish([SPACE], '2026-12', FILES, FP, MANAGER);
      expect(live.get('p-a')?.pdf).toEqual(FILES.pdf);
      expect(state.project?.spaceIds).toEqual([SPACE.id, OTHER.id]);
    });

    it('attaches the ONE pair to the project covering every ticked space', async () => {
      const { db, live } = fakeDb(tables(saved('2026-12', null, [SPACE, OTHER], 'p-a')));
      const { svc, media } = service(db);
      const state = await svc.publish([OTHER, SPACE], '2026-12', FILES, FP, MANAGER);
      expect(live.size).toBe(1);
      expect(live.get('p-a')?.pdf).toEqual(FILES.pdf);
      expect(media.claim).toHaveBeenCalledTimes(1);
      expect(state.project?.spaceIds).toEqual([SPACE.id, OTHER.id]);
    });

    it('claims both files, swaps the publication, and releases the pair it replaced', async () => {
      const old = {
        pdf: ref('pdf-0', 'application/pdf'),
        png: ref('png-0', 'image/png'),
        settingsFingerprint: 'c'.repeat(64),
        eventsFingerprint: 'd'.repeat(64),
        publishedAt: new Date(0),
      };
      const { db, live } = fakeDb({
        ...tables(saved('2026-12', null)),
        publications: { 'p-2026-12': old },
      });
      const { svc, media } = service(db);
      const state = await svc.publish([SPACE], '2026-12', FILES, FP, MANAGER);
      expect(media.claim).toHaveBeenCalledWith(
        expect.anything(),
        ['pdf-1', 'png-1'],
        MANAGER.userId,
        SPACE.id
      );
      expect(live.get('p-2026-12')?.pdf).toEqual(FILES.pdf);
      expect(state.publication?.eventsFingerprint).toBe(FP.events);
      expect(media.releaseUncited).toHaveBeenCalledWith(['pdf-0', 'png-0'], expect.any(String));
    });

    it('unpublishes and releases the withdrawn pair', async () => {
      const { db, live } = fakeDb({
        ...tables(saved('2026-12', null)),
        publications: { 'p-2026-12': PUB },
      });
      const { svc, media } = service(db);
      await svc.unpublish([SPACE], '2026-12', MANAGER);
      expect(live.size).toBe(0);
      expect(media.releaseUncited).toHaveBeenCalledWith(['pdf-1', 'png-1'], expect.any(String));
    });
  });

  describe('who downloads a published month', () => {
    const setup = () =>
      fakeDb({
        ...tables(saved('2026-12', null, [SPACE], 'p-0'), saved('2026-12', null, [OTHER], 'p-1')),
        publications: { 'p-0': PUB, 'p-1': PUB },
        reachedBy: { [READER.userId]: [{ formation: 'ICM', campus: 'saint-etienne' }] },
      });

    it("lists only the sheets of the spaces the reader's agenda reaches, with their references", async () => {
      const { svc } = service(setup().db);
      const sheets = await svc.publishedSheets('2026-12', READER);
      expect(sheets.map((s) => s.formation)).toEqual(['ICM']);
      expect(sheets[0].pdf).toEqual(FILES.pdf);
    });

    it('lists every sheet for the platform admin', async () => {
      const { svc } = service(setup().db);
      const sheets = await svc.publishedSheets('2026-12', ADMIN);
      expect(sheets).toHaveLength(2);
    });

    it('offers a sheet covering several spaces ONCE to a reader who reaches two of them', async () => {
      const { db } = fakeDb({
        ...tables(saved('2026-12', null, [SPACE, OTHER, THIRD], 'p-all')),
        publications: { 'p-all': PUB },
        reachedBy: {
          [READER.userId]: [
            { formation: 'ICM', campus: 'saint-etienne' },
            { formation: 'ISMIN', campus: 'gardanne' },
          ],
        },
      });
      const { svc } = service(db);
      const sheets = await svc.publishedSheets('2026-12', READER);
      expect(sheets).toHaveLength(1);
      expect(sheets[0].spaces).toHaveLength(3);
    });

    it('serves a sheet to a reader who reaches only ONE of the spaces it covers', async () => {
      const { db } = fakeDb({
        ...tables(saved('2026-12', null, [SPACE, OTHER], 'p-all')),
        publications: { 'p-all': PUB },
        reachedBy: { [READER.userId]: [{ formation: 'ISMIN', campus: 'gardanne' }] },
      });
      const { svc } = service(db);
      const sheets = await svc.publishedSheets('2026-12', READER);
      expect(sheets.map((s) => s.formation)).toEqual(['ISMIN']);
    });

    it('serves nothing to a reader who reaches none of them', async () => {
      const { db } = fakeDb({
        ...tables(saved('2026-12', null, [OTHER], 'p-all')),
        publications: { 'p-all': PUB },
        reachedBy: { [READER.userId]: [{ formation: 'ICM', campus: 'saint-etienne' }] },
      });
      const { svc } = service(db);
      expect(await svc.publishedSheets('2026-12', READER)).toEqual([]);
    });
  });
});
