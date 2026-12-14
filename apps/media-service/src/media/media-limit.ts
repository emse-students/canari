import { ServiceUnavailableException, type Logger } from '@nestjs/common';

/**
 * The upload ceiling as media-service learns it (owner, 2026-12-14;
 * docs/wiki/decisions/2026-12-14/the-upload-ceiling-is-a-platform-setting.md).
 *
 * `platform_config.media_max_mb` is owned by core-service (migration 049, moved at `/admin/platform`)
 * and read from the database by social-service; media-service has no database, so it asks
 * social-service's internal relay (`GET /api/internal/media-limit`, `InternalMediaLimitController`)
 * on EVERY upload and every `GET /media/limits`, as {@link fetchLivesMode} asks for the lives switch.
 * No cache: a changed ceiling holds from the next request, and the cost is one Docker-network hop.
 *
 * This replaces the `MEDIA_MAX_SIZE_MB` env var and the policy constant that capped it: there is ONE
 * number, and it lives in the platform settings.
 */

/**
 * The largest value the platform setting can hold, MB - the column's CHECK. It is the ONE static
 * bound left in this service: multer's `fileSize` is fixed at decoration time, so the single-shot
 * route lets multer parse up to it and the handler enforces the real, per-request ceiling.
 */
export const MEDIA_MAX_MB_HARD = 1000;

/** How long the relay may take, in milliseconds: a Docker-network hop, so anything slower is a failure. */
export const MEDIA_LIMIT_TIMEOUT_MS = 2_000;

/** Every Nest service in this repo serves its routes under this prefix (each `main.ts`). */
const GLOBAL_PREFIX = 'api';

/** The relay's URL on social-service, the global prefix inserted exactly once (as `livesModeUrl`). */
export function mediaLimitUrl(): string {
  const base = (process.env.SOCIAL_SERVICE_URL ?? 'http://social-service:3014').replace(/\/+$/, '');
  const withPrefix = base.endsWith(`/${GLOBAL_PREFIX}`) ? base : `${base}/${GLOBAL_PREFIX}`;
  return `${withPrefix}/internal/media-limit`;
}

/**
 * The ceiling in force RIGHT NOW, in bytes, measured on the ciphertext. FAILS CLOSED: an unreachable
 * relay, a non-2xx answer, a timeout or a value outside 1..{@link MEDIA_MAX_MB_HARD} MB throw a 503
 * (logged with the cause) - an upload is refused, never bounded by a guess.
 */
export async function fetchMediaMaxBytes(logger: Logger): Promise<number> {
  let res: Response;
  try {
    res = await fetch(mediaLimitUrl(), {
      headers: { 'x-internal-secret': process.env.INTERNAL_SECRET ?? '' },
      signal: AbortSignal.timeout(MEDIA_LIMIT_TIMEOUT_MS),
    });
  } catch (e) {
    logger.warn(
      `[MEDIA_LIMIT] the upload ceiling could not be read from social-service: ${e instanceof Error ? e.message : String(e)} - upload refused`
    );
    throw new ServiceUnavailableException();
  }
  if (!res.ok) {
    logger.warn(
      `[MEDIA_LIMIT] social-service answered ${res.status} for the upload ceiling - upload refused`
    );
    throw new ServiceUnavailableException();
  }
  const body = (await res.json().catch(() => null)) as { maxMb?: unknown } | null;
  const maxMb = body?.maxMb;
  if (
    typeof maxMb !== 'number' ||
    !Number.isInteger(maxMb) ||
    maxMb < 1 ||
    maxMb > MEDIA_MAX_MB_HARD
  ) {
    logger.error(
      `[MEDIA_LIMIT] social-service relayed an unusable upload ceiling: ${String(maxMb)} - upload refused`
    );
    throw new ServiceUnavailableException();
  }
  return maxMb * 1024 * 1024;
}
