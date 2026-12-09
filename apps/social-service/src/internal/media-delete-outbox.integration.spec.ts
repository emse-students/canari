/**
 * THE MEDIA DELETE OUTBOX, AGAINST A REAL POSTGRESQL.
 *
 * The unit spec fakes the table; this one runs the real SQL of the drain and of the writer claim over
 * the real table (migration 204) in a throwaway schema: the per-row backoff really hides a row that
 * failed recently, a writer claim really un-queues the id, and the dry-run cursor really advances
 * through the queue. The interleaving is deterministic: the claim runs from inside the scan the
 * drain calls (the window between its batch read and its delete), never after a sleep.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files. Locally, against a throwaway
 * PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- media-delete-outbox.integration
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { of } from 'rxjs';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { MediaDeleteOutbox, OUTBOX_BATCH, claimMediaReferences } from './media-delete-outbox';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

maybe('the media delete outbox against PostgreSQL', () => {
  const schema = `media_outbox_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  const logger = { log: jest.fn(), debug: jest.fn() };

  const build = (onScan?: () => Promise<void>) => {
    const post = jest.fn((_u: string, body: { mediaIds: string[] }) =>
      of({ data: { deleted: body.mediaIds } })
    );
    const references = {
      findReferences: jest.fn(async () => {
        await onScan?.();
        return new Map<string, Set<string>>();
      }),
      addAvatarReferences: jest.fn(async () => undefined),
    };
    const outbox = new MediaDeleteOutbox(
      ds as never,
      { post, get: jest.fn() } as never,
      references as never
    );
    return { outbox, post, references };
  };
  const insert = (ids: string[]) =>
    ds.query(
      `INSERT INTO media_delete_outbox ("mediaId", reason) SELECT unnest($1::uuid[]), 'it'`,
      [ids]
    );
  const queued = async (): Promise<string[]> =>
    (await ds.query(`SELECT "mediaId" FROM media_delete_outbox ORDER BY 1`)).map(
      (r: { mediaId: string }) => r.mediaId
    );

  beforeAll(async () => {
    process.env.INTERNAL_SECRET = 'it-secret';
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [],
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.query(
      readFileSync(join(__dirname, '..', 'migrations', '204_media_delete_outbox.sql'), 'utf8')
    );
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  beforeEach(() => ds.query(`TRUNCATE media_delete_outbox`));

  it('a row that failed a moment ago waits (backoff), a never-tried row is taken', async () => {
    await insert([uuid(1), uuid(2)]);
    await ds.query(
      `UPDATE media_delete_outbox SET attempts = 3, "lastAttemptAt" = now() WHERE "mediaId" = $1`,
      [uuid(1)]
    );
    const { outbox, post } = build();
    await outbox.drain(true);
    const sent = post.mock.calls.flatMap((c) => c[1].mediaIds);
    expect(sent).toEqual([uuid(2)]);
    expect(await queued()).toEqual([uuid(1)]);
  });

  it('a row whose backoff has elapsed is taken again', async () => {
    await insert([uuid(1)]);
    await ds.query(
      `UPDATE media_delete_outbox SET attempts = 2, "lastAttemptAt" = now() - interval '2 hours'`
    );
    const { outbox, post } = build();
    await outbox.drain(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(await queued()).toEqual([]);
  });

  it('a writer that claims the id between the batch read and the delete stops the delete', async () => {
    await insert([uuid(1), uuid(2)]);
    // The claim runs from the drain's own scan, on its own connection: it must WAIT for the drain's
    // chunk transaction lock only if the drain holds it, and un-queue the id either way.
    const { outbox, post } = build(async () => {
      await ds.transaction((tx) => claimMediaReferences(tx, logger, [uuid(1)]));
    });
    await outbox.drain(true);
    const sent = post.mock.calls.flatMap((c) => c[1].mediaIds);
    expect(sent).not.toContain(uuid(1));
    expect(sent).toContain(uuid(2));
    expect(await queued()).not.toContain(uuid(1));
  });

  it('the dry run pages through a queue longer than one batch and wraps', async () => {
    const total = OUTBOX_BATCH + 20;
    await insert(Array.from({ length: total }, (_, i) => uuid(i + 1)));
    const { outbox, references } = build();
    const first = await outbox.drain(false);
    const second = await outbox.drain(false);
    const third = await outbox.drain(false);
    expect(first.queued).toBe(OUTBOX_BATCH);
    expect(second.queued).toBe(20);
    expect(third.queued).toBe(OUTBOX_BATCH);
    expect(references.findReferences).toHaveBeenCalled();
    expect(await queued()).toHaveLength(total);
  });
});
