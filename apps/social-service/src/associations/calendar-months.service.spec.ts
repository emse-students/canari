import { ConflictException, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { CalendarMonthsService, type MonthCaller } from './calendar-months.service';
import type { AssociationsService } from './associations.service';
import { CALENDAR_MONTH_ERROR, type SheetSettings } from './calendar-month-rules';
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

interface Project {
  id: string;
  spaceId: string;
  month: string;
  settings: SheetSettings;
  photoMediaId: string | null;
  updatedAt: Date;
}

/**
 * An in-memory stand-in for the two tables and the two scope reads, answering by the SQL it is
 * handed. Enough to judge the service's decisions; the SQL itself is judged on a real database by
 * the reading owed on dev.
 */
function fakeDb(opts: {
  projects?: Project[];
  published?: string[];
  managedBy?: Record<string, (typeof SPACE)[]>;
  reachedBy?: Record<string, Array<{ formation: string; campus: string }>>;
}) {
  const projects = opts.projects ?? [];
  const published = new Set(opts.published ?? []);
  const live = new Set<string>();
  const parts = new Map<string, string>();
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql === MANAGED_CARTE_SPACES_SQL) return opts.managedBy?.[params[0] as string] ?? [];
    if (sql === AGENDA_REACHED_SPACES_SQL) return opts.reachedBy?.[params[0] as string] ?? [];
    if (sql.includes('FOR NO KEY UPDATE')) return [];
    if (sql.startsWith('INSERT INTO calendar_month_publish_parts')) {
      parts.set(`${String(params[0])}|${String(params[1])}`, params[2] as string);
      return [];
    }
    if (sql.startsWith('SELECT kind FROM calendar_month_publish_parts')) {
      return ['pdf', 'png']
        .filter((k) => parts.get(`${String(params[0])}|${k}`) === params[1])
        .map((kind) => ({ kind }));
    }
    if (sql.includes('INSERT INTO calendar_month_publications')) {
      live.add(params[0] as string);
      return [];
    }
    if (sql.startsWith('DELETE FROM calendar_month_publish_parts')) {
      for (const k of parts.keys()) if (k.startsWith(`${String(params[0])}|`)) parts.delete(k);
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
      const [spaceId, month, settings, photoMediaId] = params as [string, string, string, string];
      const row = projects.find((p) => p.spaceId === spaceId && p.month === month);
      if (row) Object.assign(row, { settings: JSON.parse(settings), photoMediaId });
      else
        projects.push({
          id: `p-${month}`,
          spaceId,
          month,
          settings: JSON.parse(settings),
          photoMediaId,
          updatedAt: new Date(0),
        });
      return [];
    }
    if (sql.includes('WHERE "photoMediaId" = $1')) {
      return projects.filter((p) => p.photoMediaId === params[0]).map(() => ({ '?column?': 1 }));
    }
    if (sql.includes('FROM calendar_month_publications WHERE "projectId" = $1')) return [];
    if (sql.includes('WHERE p.month = $1')) {
      return projects
        .filter((p) => p.month === params[0] && published.has(p.id))
        .map((p) => {
          const space = [SPACE, OTHER].find((s) => s.id === p.spaceId)!;
          return { ...p, ...space, id: p.id, spaceId: p.spaceId, publishedAt: new Date(0) };
        });
    }
    if (sql.includes('WHERE pub."projectId" = $1')) {
      const p = projects.find((x) => x.id === params[0] && published.has(x.id));
      if (!p) return [];
      const space = [SPACE, OTHER].find((s) => s.id === p.spaceId)!;
      return [{ month: p.month, spaceId: p.spaceId, ...space, bytes: Buffer.from('%PDF-') }];
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  });
  const manager = { query };
  const db = {
    query,
    manager,
    transaction: async <T>(fn: (m: typeof manager) => Promise<T>) => fn(manager),
  };
  return { db: db as unknown as DataSource, projects, query, live, parts };
}

function service(db: DataSource) {
  const associations = {
    uploadPublicImage: jest.fn(async () => 'new-photo'),
    deleteMediaBestEffort: jest.fn(async () => undefined),
  };
  return {
    svc: new CalendarMonthsService(db, associations as unknown as AssociationsService),
    associations,
  };
}

const project = (month: string, photoMediaId: string | null, spaceId = SPACE.id): Project => ({
  id: `p-${month}`,
  spaceId,
  month,
  settings: SETTINGS,
  photoMediaId,
  updatedAt: new Date(0),
});

describe('CalendarMonthsService', () => {
  it('answers 404 for a space the caller does not manage, never 403', async () => {
    const { db } = fakeDb({ managedBy: { [MANAGER.userId]: [SPACE] } });
    const { svc } = service(db);
    await expect(svc.managedSpace(OTHER.id, MANAGER)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.managedSpace(SPACE.id, MANAGER)).resolves.toEqual(SPACE);
  });

  it('pre-fills a month never saved from the latest EARLIER month of the space', async () => {
    const { db } = fakeDb({ projects: [project('2026-10', 'a'), project('2026-11', 'b')] });
    const { svc } = service(db);
    const state = await svc.editorState(SPACE, '2026-12');
    expect(state.project).toBeNull();
    expect(state.prefill).toEqual({ month: '2026-11', settings: SETTINGS, photoMediaId: 'b' });
  });

  it('copies the pre-filled photo from that month, never from an id the client sent', async () => {
    const { db, projects } = fakeDb({ projects: [project('2026-11', 'b')] });
    const { svc, associations } = service(db);
    await svc.save(SPACE, '2026-12', SETTINGS, { kind: 'month', month: '2026-11' }, 'Bearer t');
    expect(projects.find((p) => p.month === '2026-12')?.photoMediaId).toBe('b');
    expect(associations.deleteMediaBestEffort).not.toHaveBeenCalled();
  });

  it('refuses to copy the photo of a month the space never saved', async () => {
    const { db } = fakeDb({});
    const { svc } = service(db);
    await expect(
      svc.save(SPACE, '2026-12', SETTINGS, { kind: 'month', month: '2026-11' }, 'Bearer t')
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('keeps a dropped photo another month still cites', async () => {
    const { db } = fakeDb({ projects: [project('2026-11', 'b'), project('2026-12', 'b')] });
    const { svc, associations } = service(db);
    await svc.save(SPACE, '2026-12', SETTINGS, { kind: 'none' }, 'Bearer t');
    expect(associations.deleteMediaBestEffort).not.toHaveBeenCalled();
  });

  it('releases a replaced photo no month cites any more', async () => {
    const { db, projects } = fakeDb({ projects: [project('2026-12', 'old')] });
    const { svc, associations } = service(db);
    const file = { buffer: Buffer.from('x'), mimetype: 'image/jpeg' };
    await svc.setPhoto(SPACE, '2026-12', SETTINGS, file, 'Bearer t');
    expect(projects[0].photoMediaId).toBe('new-photo');
    expect(associations.deleteMediaBestEffort).toHaveBeenCalledWith('old', 'Bearer t');
  });

  const ATTEMPT = '33333333-3333-4333-8333-333333333333';
  const FP = { settings: 'a'.repeat(64), events: 'b'.repeat(64) };

  it('refuses to stage or publish a month never saved', async () => {
    const { db } = fakeDb({});
    const { svc } = service(db);
    await expect(
      svc.stagePart(SPACE, '2026-12', 'pdf', ATTEMPT, Buffer.alloc(1))
    ).rejects.toMatchObject({ response: { code: CALENDAR_MONTH_ERROR.NOT_SAVED } });
    await expect(svc.publish(SPACE, '2026-12', ATTEMPT, FP, MANAGER)).rejects.toMatchObject({
      response: { code: CALENDAR_MONTH_ERROR.NOT_SAVED },
    });
  });

  it('refuses a publish whose attempt did not stage both files, and changes nothing', async () => {
    const { db, live } = fakeDb({ projects: [project('2026-12', null)] });
    const { svc } = service(db);
    await svc.stagePart(SPACE, '2026-12', 'pdf', ATTEMPT, Buffer.alloc(1));
    await svc.stagePart(
      SPACE,
      '2026-12',
      'png',
      '44444444-4444-4444-8444-444444444444',
      Buffer.alloc(1)
    );
    await expect(svc.publish(SPACE, '2026-12', ATTEMPT, FP, MANAGER)).rejects.toMatchObject({
      response: { code: CALENDAR_MONTH_ERROR.PARTS_MISSING },
    });
    expect(live.size).toBe(0);
  });

  it('publishes the two files of one attempt and clears what was staged', async () => {
    const { db, live, parts } = fakeDb({ projects: [project('2026-12', null)] });
    const { svc } = service(db);
    await svc.stagePart(SPACE, '2026-12', 'pdf', ATTEMPT, Buffer.alloc(1));
    await svc.stagePart(SPACE, '2026-12', 'png', ATTEMPT, Buffer.alloc(1));
    await svc.publish(SPACE, '2026-12', ATTEMPT, FP, MANAGER);
    expect([...live]).toEqual(['p-2026-12']);
    expect(parts.size).toBe(0);
  });

  describe('who downloads a published month', () => {
    const setup = () =>
      fakeDb({
        projects: [project('2026-12', null), project('2026-12', null, OTHER.id)].map((p, i) => ({
          ...p,
          id: `p-${i}`,
        })),
        published: ['p-0', 'p-1'],
        reachedBy: { [READER.userId]: [{ formation: 'ICM', campus: 'saint-etienne' }] },
      });

    it("lists only the sheets of the spaces the reader's agenda reaches", async () => {
      const { svc } = service(setup().db);
      const sheets = await svc.publishedSheets('2026-12', READER);
      expect(sheets.map((s) => s.formation)).toEqual(['ICM']);
    });

    it('lists every sheet for the platform admin', async () => {
      const { svc } = service(setup().db);
      const sheets = await svc.publishedSheets('2026-12', { userId: 'admin', isGlobalAdmin: true });
      expect(sheets).toHaveLength(2);
    });

    it("answers 404 for the file of another space's sheet", async () => {
      const { svc } = service(setup().db);
      await expect(svc.publishedFile('p-1', 'pdf', READER)).rejects.toBeInstanceOf(
        NotFoundException
      );
      await expect(svc.publishedFile('p-0', 'pdf', READER)).resolves.toMatchObject({
        month: '2026-12',
      });
    });
  });
});
