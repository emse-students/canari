import { of } from 'rxjs';
import { callDelivery } from './delivery.client';
import {
  GRACE_MS,
  UnclassifiedMediaPass,
  decideClass,
  type Candidate,
  EXCLUDED_TABLES,
  ID_LOG_CAP,
} from './unclassified-media-pass.service';

jest.mock('./delivery.client', () => ({ callDelivery: jest.fn() }));
const callDeliveryMock = callDelivery as jest.Mock;

/**
 * The classification pass (register C6). The rules are tested pure (`decideClass`), the flow with a
 * fake database and a fake media service: per reference kind, idempotence, dry-run writes nothing.
 */
const NOW = Date.UTC(2026, 11, 8);
const OLD = NOW - 200 * 86_400_000;
const YOUNG = NOW - 1 * 86_400_000;

const ID = {
  doc: '11111111-1111-4111-8111-111111111111',
  feed: '22222222-2222-4222-8222-222222222222',
  reel: '33333333-3333-4333-8333-333333333333',
  form: '44444444-4444-4444-8444-444444444444',
  orphan: '55555555-5555-4555-8555-555555555555',
  fresh: '66666666-6666-4666-8666-666666666666',
};

beforeAll(() => {
  process.env.INTERNAL_SECRET = 'test-secret';
});

/** The group avatars chat-delivery says it cites, by default none. */
function avatars(cited: string[]) {
  callDeliveryMock.mockReset();
  callDeliveryMock.mockImplementation(async (_s, _t, _p, init: { body: { ids: string[] } }) => ({
    cited: init.body.ids.filter((id) => cited.includes(id)),
  }));
}
beforeEach(() => avatars([]));

describe('decideClass', () => {
  it('gives each reference kind its class, and only a never-cited entry becomes ephemeral', () => {
    expect(decideClass(new Set(['association_documents']), OLD, NOW)).toBe('association');
    // A document that is ALSO cited elsewhere stays the stronger keep.
    expect(decideClass(new Set(['posts', 'association_documents']), OLD, NOW)).toBe('association');
    expect(decideClass(new Set(['reel']), OLD, NOW)).toBe('skip-reel');
    expect(decideClass(new Set(['posts']), OLD, NOW)).toBe('archive');
    // A column nobody listed is still a reference.
    expect(decideClass(new Set(['some_future_table']), OLD, NOW)).toBe('archive');
    expect(decideClass(new Set(), OLD, NOW)).toBe('ephemeral');
  });

  it('leaves a young, never-cited entry alone (its post may not be saved yet)', () => {
    expect(decideClass(new Set(), YOUNG, NOW)).toBe('skip-young');
    expect(decideClass(new Set(), NOW - GRACE_MS, NOW)).toBe('ephemeral');
    // Citation wins over youth: a young cited entry is archived, not left to chance.
    expect(decideClass(new Set(['posts']), YOUNG, NOW)).toBe('archive');
  });
});

function harness(cited: Record<string, string[]>, candidates: Candidate[]) {
  const classes: Record<string, string> = {};
  const posts: Array<{ ids: string[]; cls: string }> = [];
  const listParams: Array<Record<string, unknown>> = [];
  const schemaSql: string[] = [];
  const http = {
    get: (_url: string, config?: { params?: Record<string, unknown> }) => {
      listParams.push(config?.params ?? {});
      return of({ data: { items: candidates } });
    },
    post: (
      _url: string,
      body: { mediaIds: string[]; retentionClass: string; onlyIfUnclassified?: boolean }
    ) => {
      // The pass must ask the media service to skip entries classified since its listing.
      if (body.onlyIfUnclassified !== true) throw new Error('write without the guard');
      posts.push({ ids: body.mediaIds, cls: body.retentionClass });
      for (const id of body.mediaIds) classes[id] = body.retentionClass;
      return of({ data: { changed: body.mediaIds.length } });
    },
  };
  const db = {
    manager: {
      query: () =>
        Promise.resolve([
          {
            retention_reel_days: 365,
            retention_live_replay_days: 3,
            retention_chat_reel_days: 30,
            retention_idle_file_days: 90,
            retention_media_tombstone_days: 90,
          },
        ]),
    },
    transaction: (fn: (tx: { query: (sql: string) => Promise<unknown> }) => Promise<unknown>) =>
      fn({
        query: (sql: string) => (sql.startsWith('SET LOCAL') ? Promise.resolve([]) : db.query(sql)),
      }),
    query: (sql: string): Promise<unknown> => {
      if (sql.includes('information_schema')) {
        schemaSql.push(sql);
        return Promise.resolve(
          Object.keys(cited).map((t) => ({ table_name: t, column_name: 'c' }))
        );
      }
      const table = /FROM "([^"]+)"/.exec(sql)?.[1] ?? '';
      const label = sql.includes(`'reel'`) && !sql.includes('<>') ? 'reel' : table;
      return Promise.resolve(
        table === 'posts' && label !== 'reel'
          ? (cited.posts ?? []).filter((id) => id !== ID.reel).map((id) => ({ id }))
          : table === 'posts'
            ? (cited.posts ?? []).filter((id) => id === ID.reel).map((id) => ({ id }))
            : (cited[table] ?? []).map((id) => ({ id }))
      );
    },
  };
  const pass = new UnclassifiedMediaPass(db as never, http as never);
  return { pass, posts, classes, listParams, schemaSql };
}

const CANDIDATES: Candidate[] = [
  { mediaId: ID.doc, createdAt: OLD, lastAccessAt: OLD },
  { mediaId: ID.feed, createdAt: OLD, lastAccessAt: OLD },
  { mediaId: ID.reel, createdAt: OLD, lastAccessAt: OLD },
  { mediaId: ID.form, createdAt: OLD, lastAccessAt: OLD },
  { mediaId: ID.orphan, createdAt: OLD, lastAccessAt: OLD },
  { mediaId: ID.fresh, createdAt: YOUNG, lastAccessAt: YOUNG },
];
const CITED = {
  association_documents: [ID.doc],
  posts: [ID.feed, ID.reel],
  form_item_images: [ID.form],
};

describe('UnclassifiedMediaPass', () => {
  it('classifies per reference kind and applies ephemeral ONLY to the never-cited entry', async () => {
    const { pass, classes } = harness(CITED, CANDIDATES);

    const summary = await pass.run(true, NOW);

    expect(classes).toEqual({
      [ID.doc]: 'association',
      [ID.feed]: 'archive',
      [ID.form]: 'archive',
      [ID.orphan]: 'ephemeral',
    });
    expect(summary.counts).toEqual({
      association: 1,
      archive: 2,
      ephemeral: 1,
      'skip-reel': 1,
      'skip-young': 1,
    });
    expect(summary.ephemeralDueNow).toBe(1);
  });

  it('asks for the old sized uploads only on scope all, and reports the bytes per decision', async () => {
    const sized: Candidate[] = [
      { mediaId: ID.orphan, createdAt: OLD, lastAccessAt: OLD, size: 700 },
      { mediaId: ID.doc, createdAt: OLD, lastAccessAt: OLD, size: 50 },
    ];
    const recreated = harness(CITED, sized);
    await recreated.pass.run(false, NOW);
    expect(recreated.listParams[0]).not.toHaveProperty('scope');

    const all = harness(CITED, sized);
    const summary = await all.pass.run(false, NOW, 'all');
    expect(all.listParams[0]).toMatchObject({ scope: 'all' });
    expect(summary.bytes).toMatchObject({ ephemeral: 700, association: 50 });
    expect(summary.ephemeralDueNowBytes).toBe(700);
    expect(all.posts).toEqual([]);
  });

  it('reports an entry with no recorded size as UNMEASURED, never as zero bytes', async () => {
    const mixed: Candidate[] = [
      { mediaId: ID.orphan, createdAt: OLD, lastAccessAt: OLD, size: 700 },
      { mediaId: ID.fresh, createdAt: OLD, lastAccessAt: OLD },
      { mediaId: ID.doc, createdAt: OLD, lastAccessAt: OLD },
    ];
    const { pass } = harness(CITED, mixed);

    const summary = await pass.run(false, NOW, 'all');

    expect(summary.bytes.ephemeral).toBe(700);
    expect(summary.unmeasured).toMatchObject({ ephemeral: 1, association: 1 });
    expect(summary.ephemeralDueNowBytes).toBe(700);
    expect(summary.ephemeralDueNowUnmeasured).toBe(1);
  });

  it('returns and logs the ids it classifies ephemeral, and the subset due now (the quarantine copy is made from them)', async () => {
    const mixed: Candidate[] = [
      { mediaId: ID.orphan, createdAt: OLD, lastAccessAt: OLD, size: 700 },
      { mediaId: ID.fresh, createdAt: OLD, lastAccessAt: YOUNG, size: 5 },
      { mediaId: ID.doc, createdAt: OLD, lastAccessAt: OLD, size: 50 },
    ];
    const { pass } = harness(CITED, mixed);
    const logged: string[] = [];
    jest
      .spyOn((pass as unknown as { logger: { log: (m: string) => void } }).logger, 'log')
      .mockImplementation((m: string) => void logged.push(m));

    const summary = await pass.run(false, NOW, 'all');

    // The citation-free entries are ephemeral; only the long-idle one is due now; the cited one is neither.
    expect([...summary.ephemeralIds].sort()).toEqual([ID.orphan, ID.fresh].sort());
    expect(summary.ephemeralDueNowIds).toEqual([ID.orphan]);
    expect(
      logged.some((m) => m.includes('would classify ephemeral (2)') && m.includes(ID.orphan))
    ).toBe(true);
    expect(logged.some((m) => m.includes('would classify ephemeral due now (1)'))).toBe(true);
    // The summary line stays short: counts, not the lists.
    expect(logged.find((m) => m.includes('pass done'))).not.toContain(ID.orphan);
  });

  it('bounds the ids of one log line and keeps the whole list in the response', async () => {
    const many: Candidate[] = Array.from({ length: ID_LOG_CAP + 5 }, (_, i) => ({
      mediaId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      createdAt: OLD,
      lastAccessAt: OLD,
      size: 1,
    }));
    const { pass } = harness({}, many);
    const logged: string[] = [];
    jest
      .spyOn((pass as unknown as { logger: { log: (m: string) => void } }).logger, 'log')
      .mockImplementation((m: string) => void logged.push(m));
    const summary = await pass.run(false, NOW, 'all');
    expect(summary.ephemeralIds).toHaveLength(ID_LOG_CAP + 5);
    expect(logged.find((m) => m.includes('would classify ephemeral ('))).toContain(
      '... 5 more in the response'
    );
  });

  it('reads every column type of every table but the named media tables (no type allowlist)', async () => {
    const { pass, schemaSql } = harness(CITED, CANDIDATES);

    await pass.run(false, NOW);

    const sql = schemaSql[0];
    // A column type nobody listed must not hide a citation: no data_type allowlist, only bytea out.
    expect(sql).not.toMatch(/data_type\s+IN/);
    expect(sql).not.toContain('udt_name');
    expect(sql).toContain(`data_type <> 'bytea'`);
    // The list is PINNED: adding or removing an excluded table is a reviewed decision, it fails here.
    expect([...EXCLUDED_TABLES].sort()).toEqual([
      'media_chunk_upload_parts',
      'media_delete_outbox',
      'media_erased_owners',
      'media_index_entries',
      'media_index_marks',
      'media_upload_ledger',
      'media_upload_session_parts',
      'media_upload_sessions',
      'migrations',
      'schema_migrations',
    ]);
    expect(sql).toContain(EXCLUDED_TABLES.map((t) => `'${t}'`).join(', '));
    // The old prefix rule would also hide a future media_* table of this service.
    expect(sql).not.toContain('LIKE');
  });

  it('is a dry-run by default of its caller: nothing is written', async () => {
    const { pass, posts } = harness(CITED, CANDIDATES);

    const summary = await pass.run(false, NOW);

    expect(posts).toEqual([]);
    expect(summary.applied).toBe(false);
    expect(summary.counts.ephemeral).toBe(1);
  });

  it('is idempotent: a second run lists only what the first left alone and changes nothing', async () => {
    const first = harness(CITED, CANDIDATES);
    await first.pass.run(true, NOW);
    // The media service now lists only what is still unclassified.
    const left = CANDIDATES.filter((c) => c.mediaId === ID.reel || c.mediaId === ID.fresh);
    const second = harness(CITED, left);

    const summary = await second.pass.run(true, NOW);

    expect(second.posts).toEqual([]);
    expect(summary.counts).toMatchObject({ 'skip-reel': 1, 'skip-young': 1, ephemeral: 0 });
  });

  it('never makes a group avatar ephemeral: chat-delivery cites it, so it is archived', async () => {
    avatars([ID.orphan]);
    const { pass, classes } = harness(CITED, CANDIDATES);

    const summary = await pass.run(true, NOW);

    expect(classes[ID.orphan]).toBe('archive');
    expect(summary.counts.ephemeral).toBe(0);
  });

  it('refuses to classify anything when chat-delivery cannot be asked (no partial picture)', async () => {
    callDeliveryMock.mockReset();
    callDeliveryMock.mockRejectedValue(new Error('unavailable'));
    const { pass, posts } = harness(CITED, CANDIDATES);

    await expect(pass.run(true, NOW)).rejects.toThrow('unavailable');
    expect(posts).toEqual([]);
  });

  it('refuses to classify anything when a table cannot be read (no partial picture)', async () => {
    const { pass, posts } = harness(CITED, CANDIDATES);
    const db = (pass as unknown as { db: { query: (s: string) => Promise<unknown> } }).db;
    const original = db.query;
    db.query = (sql: string) =>
      sql.includes('form_item_images') ? Promise.reject(new Error('denied')) : original(sql);

    await expect(pass.run(true, NOW)).rejects.toThrow('denied');
    expect(posts).toEqual([]);
  });
});
