/**
 * THE OPERATOR'S ONE-SHOT for a BRAND-NEW estate: writes the `import` mark of `media_index_marks`
 * (digest `fresh-start`) so media-service may boot on an empty index.
 *
 *   bun dist/cli/mark-fresh-index.js [--acknowledge-bucket-objects=N]
 *
 * WHY IT EXISTS. Since 2026-12-26 the boot refuses a database with no `import` mark (the legacy JSON
 * import is gone). An estate that never had a legacy file has no mark and TYPEORM_SYNCHRONIZE is
 * banned on estates, so this is its one explicit, logged way in - never an automatic fresh start: an
 * empty index beside a populated media bucket would name none of its objects.
 *
 * WHAT IT REFUSES ({@link judgeFreshMark}, shared with the specs): any row in the index tables (a
 * lost import, not a new estate); a non-empty bucket unless the operator passes the exact count this
 * command prints. Idempotent: an existing mark is left alone. Every decision is logged.
 */
import { Logger } from '@nestjs/common';
import { FRESH_START_DIGEST, type IndexBackend } from '../media/media-index';
import { PostgresIndexBackend, mediaIndexPool } from '../media/media-index-postgres';
import { StorageService } from '../media/storage.service';

const logger = new Logger('MarkFreshIndex');

/** The `--acknowledge-bucket-objects=N` value, null when absent; a malformed one throws. */
export function parseAcknowledged(argv: readonly string[]): number | null {
  const arg = argv.find((a) => a.startsWith('--acknowledge-bucket-objects='));
  if (arg === undefined) return null;
  const value = arg.slice(arg.indexOf('=') + 1);
  if (!/^\d+$/.test(value)) {
    throw new Error(`--acknowledge-bucket-objects must be a whole number, got "${value}"`);
  }
  return Number.parseInt(value, 10);
}

/**
 * Counts the bucket, judges and (when allowed) writes the mark; returns what it did. Throws
 * {@link FreshMarkRefusedError} when refused - the caller exits non-zero.
 */
export async function runMarkFresh(
  backend: Pick<IndexBackend<object>, 'markFresh'>,
  countBucketObjects: () => Promise<number>,
  argv: readonly string[]
): Promise<'already' | 'marked'> {
  const acknowledged = parseAcknowledged(argv);
  const bucketObjects = await countBucketObjects();
  logger.log(
    `[INDEX] mark-fresh-index: the media bucket holds ${bucketObjects} object(s), acknowledged ${acknowledged ?? 'none'}`
  );
  try {
    const done = await backend.markFresh(bucketObjects, acknowledged);
    logger.warn(
      done === 'marked'
        ? `[INDEX] mark-fresh-index: the import mark was written (digest ${FRESH_START_DIGEST}) - this estate starts with an empty index`
        : '[INDEX] mark-fresh-index: the import mark is already there - nothing written'
    );
    return done;
  } catch (err) {
    logger.error(err instanceof Error ? err.message : String(err));
    throw err;
  }
}

async function main(): Promise<void> {
  const pool = mediaIndexPool();
  const backend = new PostgresIndexBackend<object>(pool);
  try {
    // The tables must exist (the deploy's migration step): same check as the boot.
    await backend.prepareSchema();
    const storage = new StorageService();
    await runMarkFresh(
      backend,
      async () => (await storage.listObjects()).length,
      process.argv.slice(2)
    );
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().then(
    () => process.exit(0),
    (err: unknown) => {
      logger.error(`mark-fresh-index failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  );
}
