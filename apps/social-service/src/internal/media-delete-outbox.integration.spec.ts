/**
 * THE MEDIA DELETE OUTBOX, AGAINST A REAL POSTGRESQL.
 *
 * The unit spec fakes the table; this one runs the real SQL of the drain and of the writer claim over
 * the real table (migration 205) in a throwaway schema: the per-row backoff really hides a row that
 * failed recently, the dry-run cursor really advances through the queue, and a writer on a SECOND
 * CONNECTION really blocks on the advisory lock the drain's chunk transaction holds. The
 * interleaving is deterministic: the writer starts from inside the drain's reservation call (the
 * chunk transaction is open) and the test waits for `pg_locks` to show it WAITING, never for a
 * sleep.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files. Locally, against a throwaway
 * PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- media-delete-outbox.integration
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { from, of } from 'rxjs';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { MediaDeleteOutbox, OUTBOX_BATCH, lockMediaReferences } from './media-delete-outbox';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

maybe('the media delete outbox against PostgreSQL', () => {
  const schema = `media_outbox_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  const logger = { log: jest.fn(), debug: jest.fn() };

  const build = (onReserve?: (ids: string[], token: string) => Promise<void>) => {
    const post = jest.fn((url: string, body: { mediaIds: string[]; action?: string }) => {
      if (String(url).includes('reservation')) {
        return from(
          (async () => {
            if (body.action === 'reserve') await onReserve?.(body.mediaIds, '');
            return { data: body.action === 'reserve' ? { reserved: body.mediaIds } : {} };
          })()
        );
      }
      return of({ data: { deleted: body.mediaIds } });
    });
    const references = {
      findReferences: jest.fn(async () => new Map<string, Set<string>>()),
      addAvatarReferences: jest.fn(async () => undefined),
    };
    const outbox = new MediaDeleteOutbox(
      ds as never,
      { post, get: jest.fn() } as never,
      references as never
    );
    const deletes = () =>
      post.mock.calls
        .filter((c) => !String(c[0]).includes('reservation'))
        .flatMap((c) => c[1].mediaIds);
    return { outbox, post, references, deletes };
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
    for (const file of ['205_media_delete_outbox.sql', '278_media_delete_outbox_cause.sql']) {
      await ds.query(readFileSync(join(__dirname, '..', 'migrations', file), 'utf8'));
    }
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
    const { outbox, deletes } = build();
    await outbox.drain(true);
    expect(deletes()).toEqual([uuid(2)]);
    expect(await queued()).toEqual([uuid(1)]);
  });

  it('a row whose backoff has elapsed is taken again', async () => {
    await insert([uuid(1)]);
    await ds.query(
      `UPDATE media_delete_outbox SET attempts = 2, "lastAttemptAt" = now() - interval '2 hours'`
    );
    const { outbox, deletes } = build();
    await outbox.drain(true);
    expect(deletes()).toEqual([uuid(1)]);
    expect(await queued()).toEqual([]);
  });

  it('a writer on its OWN connection blocks while the chunk transaction is open, then cites: the late delete is refused and the row stays', async () => {
    await insert([uuid(1)]);
    // A tiny model of media-service's index section: who holds the reservation, and the one rule
    // that the delete runs only under a standing reservation.
    const reservation = new Map<string, string>();
    const events: string[] = [];
    let writer: Promise<void> | undefined;
    const startWriter = () => {
      writer = ds.transaction(async (tx) => {
        await lockMediaReferences(tx, logger, [uuid(1)]);
        events.push('writer-locked');
        reservation.delete(uuid(1)); // the citation call clears the reservation
      });
      writer.catch(() => undefined);
    };
    const waitUntilWriterWaits = async () => {
      for (let i = 0; i < 400; i += 1) {
        const [{ n }] = await admin
          .query(
            `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`
          )
          .then((r) => r.rows);
        if (n > 0) return;
        await new Promise((r) => setImmediate(r));
      }
      throw new Error('the writer never started waiting on the advisory lock');
    };
    let lockedWhileHeld = true;
    const post = jest.fn(
      (url: string, body: { mediaIds: string[]; action?: string; token?: string }) => {
        if (String(url).includes('reservation')) {
          return from(
            (async () => {
              if (body.action !== 'reserve') return { data: {} };
              reservation.set(uuid(1), body.token ?? '');
              // The chunk transaction is open and holds the lock: the writer must WAIT for it.
              startWriter();
              await waitUntilWriterWaits();
              lockedWhileHeld = events.includes('writer-locked');
              return { data: { reserved: body.mediaIds } };
            })()
          );
        }
        // The delete arrives AFTER the chunk transaction committed: the writer is let in, cites, and
        // the delete under the (now cleared) reservation is refused.
        return from(
          (async () => {
            await writer;
            events.push('delete-called');
            const lost = reservation.get(uuid(1)) !== body.token;
            return {
              data: lost
                ? { deleted: [], reservationLost: body.mediaIds }
                : { deleted: body.mediaIds },
            };
          })()
        );
      }
    );
    const references = {
      findReferences: jest.fn(async () => new Map<string, Set<string>>()),
      addAvatarReferences: jest.fn(async () => undefined),
    };
    const outbox = new MediaDeleteOutbox(
      ds as never,
      { post, get: jest.fn() } as never,
      references as never
    );
    const summary = await outbox.drain(true);
    expect(lockedWhileHeld).toBe(false);
    takeLogged('warn', /was cited after the check/);
    expect(events).toEqual(['writer-locked', 'delete-called']);
    expect(summary).toMatchObject({ deleted: 0, failed: 0, keptCited: 1 });
    // Nothing dropped the row on the writer's say-so: the next drain's scan decides.
    expect(await queued()).toEqual([uuid(1)]);
  });

  it('a writer lock drops no row, and a refused (rolled back) citation leaves the queue untouched', async () => {
    await insert([uuid(1)]);
    await expect(
      ds.transaction(async (tx) => {
        await lockMediaReferences(tx, logger, [uuid(1)]);
        throw new Error('ownership refused');
      })
    ).rejects.toThrow('ownership refused');
    expect(await queued()).toEqual([uuid(1)]);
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
