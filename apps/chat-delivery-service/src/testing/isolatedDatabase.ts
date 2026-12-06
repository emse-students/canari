import { DataSource, type EntitySchema } from 'typeorm';

/** The entity classes (or schemas) a synchronised isolated source builds its tables from. */
type Entities = Array<Function | EntitySchema>;

/** `url` pointed at another database of the same server. */
function urlForDatabase(url: string, database: string): string {
  const u = new globalThis.URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

/**
 * A throwaway DATABASE (named `name`) holding a schema of the same name, torn down by
 * {@link dropIsolatedDatabase}. A database of its own, and not only a schema, for any suite that
 * applies a migration using `CREATE INDEX CONCURRENTLY` (034): that statement waits for EVERY
 * older transaction of the WHOLE database, whichever schema it works in, so on a cold server the
 * other spec files' slow first `synchronize` transactions (parallel jest workers) held it past
 * the migration's 5 s `lock_timeout` and cancelled it. Nothing else runs in this database, so
 * there is nothing to wait for. `name` must be a plain lowercase identifier.
 *
 * @param entities - given with `synchronize`, the entities whose tables are created; omit for a
 *   bare schema the spec fills by hand.
 */
export async function isolatedSource(
  url: string,
  name: string,
  entities?: Entities
): Promise<DataSource> {
  const admin = new DataSource({ type: 'postgres', url });
  await admin.initialize();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.destroy();
  const own = urlForDatabase(url, name);
  const setup = new DataSource({ type: 'postgres', url: own });
  await setup.initialize();
  await setup.query(`CREATE SCHEMA ${name}`);
  await setup.destroy();
  const ds = new DataSource({
    type: 'postgres',
    url: own,
    entities: entities ?? [],
    synchronize: entities !== undefined,
    extra: { options: `-c search_path=${name}` },
  });
  await ds.initialize();
  return ds;
}

/** Drops the database {@link isolatedSource} created; close its own connection first or not (FORCE). */
export async function dropIsolatedDatabase(url: string, name: string): Promise<void> {
  const admin = new DataSource({ type: 'postgres', url });
  await admin.initialize();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.destroy();
}
