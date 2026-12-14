import type { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

/** The column's CHECK bounds, MB: held to core's `MEDIA_MAX_MB` by `mediaMaxMbAgree.test.ts`. */
export const MEDIA_MAX_MB_BOUNDS = { min: 10, max: 1000 } as const;

/**
 * The largest upload, in MB, as the platform holds it RIGHT NOW (owner, 2026-12-14;
 * docs/wiki/decisions/2026-12-14/the-upload-ceiling-is-a-platform-setting.md).
 *
 * `platform_config.media_max_mb` is owned by core-service (migration 049, moved at `/admin/platform`)
 * and READ here, straight out of the shared database, because media-service has no database and asks
 * this service's internal relay (`GET /api/internal/media-limit`) on every upload and every
 * `GET /api/media/limits`. Never cached: a changed ceiling holds from the next request.
 *
 * NO DEFAULT: a missing row (core has not booted against this database) and a value outside the
 * column's bounds (the CHECK forbids it) THROW, so the upload is refused rather than bounded by a
 * guess. Logged at ERROR with the cause.
 */
export async function readMediaMaxMb(manager: EntityManager, logger: Logger): Promise<number> {
  const rows: { media_max_mb?: unknown }[] = await manager.query(
    `SELECT media_max_mb FROM platform_config WHERE id = 1 LIMIT 1`
  );
  const value = rows[0]?.media_max_mb;
  if (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MEDIA_MAX_MB_BOUNDS.min &&
    value <= MEDIA_MAX_MB_BOUNDS.max
  ) {
    return value;
  }
  logger.error(
    `[MEDIA_LIMIT] platform_config.media_max_mb is unusable (${rows.length === 0 ? 'row 1 is MISSING' : String(value)}) - uploads are refused until it is readable`
  );
  throw new Error(`platform_config.media_max_mb is unusable: ${String(value)}`);
}
