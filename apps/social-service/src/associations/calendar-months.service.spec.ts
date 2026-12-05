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
import { MANAGED_CARTE_SPACES_SQL } from './poster-scope';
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
const SETTINGS = { bgOpacity: 100 } as unknown as SheetSettings;
const MANAGER: MonthCaller = { userId: 'manager-0001', isGlobalAdmin: false };
const READER: MonthCaller = { userId: 'reader-00001', isGlobalAdmin: false };

const ref = (mediaId: string, mimeType = 'image/webp'): SheetMediaRef => ({
  mediaId,
  key: 'a'.repeat(64),
  iv: 'b'.repeat(24),
  mimeType,
  size: 10,
});

interface Project {
  id: string;
  spaceId: string;
  month: string;
  settings: SheetSettings;
  photo: SheetMediaRef | null;
  updatedAt: Date;
}

interface Publication {
  pdf: SheetMediaRef;
  png: SheetMediaRef;
  settingsFingerprint: string;
  eventsFingerprint: string;
  publishedAt: Date;
}

/**
 * An in-memory stand-in for the two tables and the two scope reads, answering by the SQL it is
 * handed. Enough to judge the service's decisions; the SQL itself is judged on a real database by
 * the reading owed on dev.
 */
function fakeDb(opts: {
  projects?: Project[];
  publications?: Record<string, Publication>;
  managedBy?: Record<string, (typeof SPACE)[]>;
  reachedBy?: Record<string, Array<{ formation: string; campus: string }>>;
}) {
  const projects = opts.projects ?? [];
  const live = new Map(Object.entries(opts.publications ?? {}));
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql === MANAGED_CARTE_SPACES_SQL) return opts.managedBy?.[params[0] as string] ?? [];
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
    if (sql.includes('FROM calendar_month_projects') && sql.includes('month = $2')) {
      return projects.filter((p) => p.spaceId === params[0] && p.month === params[1]);
    }
    if (sql.includes('month < $2')) {
      return projects
        .filter((p) => p.spaceId === params[0] && p.month < (params[1] as string))
        .sort((a, b) => b.month.localeCompare(a.month))
        .slice(0, 1);
    }
    if (sql.startsWith('INSERT INTO calendar_month_projects')) {
      const [spaceId, month, settings, photo] = params as [string, string, string, string | null];
      const parsed = photo === null ? null : (JSON.parse(photo) as SheetMediaRef);
      const row = projects.find((p) => p.spaceId === spaceId && p.month === month);
      if (row) Object.assign(row, { settings: JSON.parse(settings), photo: parsed });
      else
        projects.push({
          id: `p-${month}`,
          spaceId,
          month,
          settings: JSON.parse(settings),
          photo: parsed,
          updatedAt: new Date(0),
        });
      return [];
    }
    if (sql.includes('FROM calendar_month_publications WHERE "projectId" = $1')) {
      const pub = live.get(params[0] as string);
      return pub ? [pub] : [];
    }
    if (sql.includes('WHERE p.month = $1')) {
      return projects
        .filter((p) => p.month === params[0] && live.has(p.id))
        .map((p) => {
          const space = [SPACE, OTHER].find((s) => s.id === p.spaceId)!;
          return { ...live.get(p.id)!, ...space, id: p.id, month: p.month, spaceId: p.spaceId };
        });
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  });
  const manager = { query };
  const db = {
    query,
    manager,
    transaction: async <T>(fn: (m: typeof manager) => Promise<T>) => fn(manager),
  };
  return { db: db as unknown as DataSource, projects, live };
}

function service(db: DataSource) {
  const associations = { listAggregatedCalendarFeed: jest.fn(async () => []) };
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

const project = (
  month: string,
  photo: SheetMediaRef | null,
  spaceId = SPACE.id,
  id = `p-${month}`
): Project => ({ id, spaceId, month, settings: SETTINGS, photo, updatedAt: new Date(0) });

const FP = { settings: 'a'.repeat(64), events: 'b'.repeat(64) };
const FILES = { pdf: ref('pdf-1', 'application/pdf'), png: ref('png-1', 'image/png') };

describe('CalendarMonthsService', () => {
  it('answers 404 for a space the caller does not manage, never 403', async () => {
    const { db } = fakeDb({ managedBy: { [MANAGER.userId]: [SPACE] } });
    const { svc } = service(db);
    await expect(svc.managedSpace(OTHER.id, MANAGER)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.managedSpace(SPACE.id, MANAGER)).resolves.toEqual(SPACE);
  });

  it("draws the sheet from the SPACE's own feed, never the editor's agenda", async () => {
    const { db } = fakeDb({});
    const { svc, associations } = service(db);
    await svc.spaceEvents(SPACE, { from: 'a', to: 'b' });
    expect(associations.listAggregatedCalendarFeed).toHaveBeenCalledWith('a', 'b', undefined, {
      selection: { campus: SPACE.campus, formation: SPACE.formation },
      spaceReader: true,
    });
  });

  it('pre-fills a month never saved from the latest EARLIER month of the space', async () => {
    const { db } = fakeDb({
      projects: [project('2026-10', ref('a')), project('2026-11', ref('b'))],
    });
    const { svc } = service(db);
    const state = await svc.editorState(SPACE, '2026-12');
    expect(state.project).toBeNull();
    expect(state.prefill).toEqual({ month: '2026-11', settings: SETTINGS, photo: ref('b') });
  });

  it('copies the pre-filled photo from that month, claims nothing and releases nothing', async () => {
    const { db, projects } = fakeDb({ projects: [project('2026-11', ref('b'))] });
    const { svc, media } = service(db);
    await svc.save(SPACE, '2026-12', SETTINGS, { kind: 'month', month: '2026-11' }, MANAGER);
    expect(projects.find((p) => p.month === '2026-12')?.photo).toEqual(ref('b'));
    expect(media.claim).not.toHaveBeenCalled();
    expect(media.releaseUncited).not.toHaveBeenCalled();
  });

  it('refuses to copy the photo of a month the space never saved', async () => {
    const { db } = fakeDb({});
    const { svc } = service(db);
    await expect(
      svc.save(SPACE, '2026-12', SETTINGS, { kind: 'month', month: '2026-11' }, MANAGER)
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('claims an uploaded photo for the space and hands the replaced one to the release', async () => {
    const { db, projects } = fakeDb({ projects: [project('2026-12', ref('old'))] });
    const { svc, media } = service(db);
    await svc.save(SPACE, '2026-12', SETTINGS, { kind: 'upload', ref: ref('new') }, MANAGER);
    expect(media.claim).toHaveBeenCalledWith(expect.anything(), ['new'], MANAGER.userId, SPACE.id);
    expect(projects[0].photo).toEqual(ref('new'));
    // The release re-reads the citations itself: another month may still cite `old`.
    expect(media.releaseUncited).toHaveBeenCalledWith(['old'], expect.any(String));
  });

  it('writes nothing when the media service refuses the claim', async () => {
    const { db, projects } = fakeDb({ projects: [project('2026-12', ref('old'))] });
    const { svc, media } = service(db);
    media.claim.mockRejectedValueOnce(new Error('MEDIA_NOT_YOURS'));
    await expect(
      svc.save(SPACE, '2026-12', SETTINGS, { kind: 'upload', ref: ref('stranger') }, MANAGER)
    ).rejects.toThrow('MEDIA_NOT_YOURS');
    expect(projects[0].photo).toEqual(ref('old'));
    expect(media.releaseUncited).not.toHaveBeenCalled();
  });

  it('refuses to publish a month never saved', async () => {
    const { db } = fakeDb({});
    const { svc, media } = service(db);
    await expect(svc.publish(SPACE, '2026-12', FILES, FP, MANAGER)).rejects.toMatchObject({
      response: { code: CALENDAR_MONTH_ERROR.NOT_SAVED },
    });
    expect(media.claim).not.toHaveBeenCalled();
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
      projects: [project('2026-12', null)],
      publications: { 'p-2026-12': old },
    });
    const { svc, media } = service(db);
    const state = await svc.publish(SPACE, '2026-12', FILES, FP, MANAGER);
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
      projects: [project('2026-12', null)],
      publications: {
        'p-2026-12': {
          ...FILES,
          settingsFingerprint: FP.settings,
          eventsFingerprint: FP.events,
          publishedAt: new Date(0),
        },
      },
    });
    const { svc, media } = service(db);
    await svc.unpublish(SPACE, '2026-12', MANAGER);
    expect(live.size).toBe(0);
    expect(media.releaseUncited).toHaveBeenCalledWith(['pdf-1', 'png-1'], expect.any(String));
  });

  describe('who downloads a published month', () => {
    const pub = {
      ...FILES,
      settingsFingerprint: FP.settings,
      eventsFingerprint: FP.events,
      publishedAt: new Date(0),
    };
    const setup = () =>
      fakeDb({
        projects: [
          project('2026-12', null, SPACE.id, 'p-0'),
          project('2026-12', null, OTHER.id, 'p-1'),
        ],
        publications: { 'p-0': pub, 'p-1': pub },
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
      const sheets = await svc.publishedSheets('2026-12', { userId: 'admin', isGlobalAdmin: true });
      expect(sheets).toHaveLength(2);
    });
  });
});
