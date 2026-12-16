import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { EXCLUDED_TABLES } from './unclassified-media-pass.service';

/**
 * The classification pass skips media-service's own bookkeeping tables, named one by one (never by a
 * prefix). The list must follow media-service's schema: a NEW table there is invisible to the pass
 * until someone names it here, and a named table that no longer exists is a stale entry. This reads
 * the CREATE TABLE statements of media-service's baseline and migrations and ties the two.
 */
const MEDIA_SQL_DIR = join(__dirname, '..', '..', '..', 'media-service', 'src');

/** Excluded tables that are NOT media-service's: social-service's own queue and the migration ledgers. */
const NOT_MEDIA_SERVICE = ['media_delete_outbox', 'migrations', 'schema_migrations'];

function createdTables(): string[] {
  const files = [
    join(MEDIA_SQL_DIR, 'baseline', 'baseline.sql'),
    ...readdirSync(join(MEDIA_SQL_DIR, 'migrations'))
      .filter((f) => f.endsWith('.sql'))
      .map((f) => join(MEDIA_SQL_DIR, 'migrations', f)),
  ];
  const names = new Set<string>();
  for (const file of files) {
    const sql = readFileSync(file, 'utf8');
    for (const m of sql.matchAll(
      /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:public\.)?"?([a-z_0-9]+)"?/gi
    )) {
      names.add(m[1].toLowerCase());
    }
  }
  return [...names].sort();
}

describe('EXCLUDED_TABLES follows media-service schema', () => {
  it('names every table media-service creates, and nothing it does not', () => {
    const created = createdTables();
    expect(created.length).toBeGreaterThan(0);
    const named = EXCLUDED_TABLES.filter((t) => !NOT_MEDIA_SERVICE.includes(t)).sort();
    // A new media_* table of media-service fails here: name it in EXCLUDED_TABLES (it holds ids as
    // its subject) or, if it can hold a CITATION, say why in a decision and keep it scanned.
    expect(named).toEqual(created);
  });
});
