import type { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

/**
 * What an MLS push tells Google and Apple - the server's switch for the content-free wake-up push
 * (owner, 2026-11-02; docs/wiki/backlog.d/push-payloads-content-free-push.md).
 *
 * `platform_config.push_mode` is owned by core-service (migration `018_platform_config_push_mode.sql`,
 * edited at `/admin/platform` by a global admin) and READ here, straight out of the shared database,
 * exactly as `calls-mode.ts` reads its column. The two values are held together by the column's CHECK
 * constraint; core's `PushMode` type is the same list (`pushModesAgree.test.ts`).
 *
 * - `full`: every push carries what it always has (`buildPushDataFields`). The switch's revert value.
 * - `wake`: a push to a device whose registration declared the matching wake version
 *   ({@link MLS_WAKE_VERSION} for an MLS frame, {@link ENVELOPE_WAKE_VERSION} for a
 *   `sendPushToUser` push) carries only `type`, its key and `silent`; the device fetches the rest
 *   (`GET /mls/push/wake`). A device below that version keeps getting `full` - its binary would drop
 *   the wake (docs/wiki/protocols/content-free-push.md).
 */
export type PushMode = 'full' | 'wake';

/** The two values, the same list as the column's CHECK (asserted across every copy). */
export const PUSH_MODES: readonly PushMode[] = ['full', 'wake'];

/**
 * The wake a binary understands, as its registration declares it (`push_token.wakeVersion`,
 * migration 046). Cumulative: a binary at {@link ENVELOPE_WAKE_VERSION} understands the MLS wake too.
 *
 * - {@link MLS_WAKE_VERSION}: an MLS frame may be sent as a wake (`queuedMessageId`) - step 1.
 * - {@link ENVELOPE_WAKE_VERSION}: a `sendPushToUser` push may be too (`envelopeId`) - WP-W3.
 */
export const MLS_WAKE_VERSION = 1;
/** See {@link MLS_WAKE_VERSION}. The highest version this server serves. */
export const ENVELOPE_WAKE_VERSION = 2;

/**
 * Whether a token's binary understands the ENVELOPE wake (`envelopeId`), by its declared
 * `wakeVersion` - the one test every envelope sender applies. `wakeCapable` is read by nothing
 * (WP-W3c step 1, 2026-12-22): it is still written, for one release, so a rollback to `1.12.1`
 * sends what it always did, and its column is dropped by the held migration that follows.
 */
export function isEnvelopeCapable(token: { wakeVersion: number }): boolean {
  return token.wakeVersion >= ENVELOPE_WAKE_VERSION;
}

/**
 * The wake version a registration declares, from its body.
 *
 * - `wakeVersion`, an integer from 0 up: the declaration of a binary that knows versions. A version
 *   above the highest this server serves is stored as that highest, because versions are cumulative
 *   (a future binary understands everything below it) - a newer app against an older server is
 *   woken for what the server can send, never for what it cannot.
 * - anything else, an absent field included, is 0 (the step-1 `wake: true` declaration of a build
 *   below the `1.12.0` floor is no longer read: that device gets the full push) - a build that predates the wake, or a downgrade,
 *   is never sent a frame it would drop. `malformed` says the body tried and failed, so the
 *   registration can accuse it.
 */
export function parseWakeVersion(body: { wakeVersion?: unknown }): {
  version: number;
  malformed: boolean;
} {
  const declared = body.wakeVersion;
  if (declared !== undefined) {
    if (typeof declared === 'number' && Number.isInteger(declared) && declared >= 0) {
      return { version: Math.min(declared, ENVELOPE_WAKE_VERSION), malformed: false };
    }
    return { version: 0, malformed: true };
  }
  return { version: 0, malformed: false };
}

/** Whether this process has already accused a missing `platform_config` row (see `readPushMode`). */
let missingRowAccused = false;

/**
 * The mode as the database holds it RIGHT NOW. Read for every push that has a wake-capable
 * destination, never cached: turning the switch off must hold from the next push.
 *
 * Absent row: `wake`, and that is not a guess - it is the value the row is CREATED with (the
 * column's `DEFAULT 'wake'` since migration 054, and core's `DEFAULT_ROW`), and core creates the row at boot, so an
 * absent row is a database core-service has not started against yet and the switch has never been
 * moved. Accused at ERROR ONCE PER PROCESS (`[PUSH_MODE]`), never once per push: the defect is one
 * fact about the database, and a line per push would bury it. A value outside the two, and a failed
 * query, THROW: the caller does not send that device's push and its fan-out logs the error; the
 * frame stays queued and is delivered at the device's next open. A value nobody can read is never
 * guessed in either direction.
 */
export async function readPushMode(manager: EntityManager, logger: Logger): Promise<PushMode> {
  const rows: { push_mode?: unknown }[] = await manager.query(
    `SELECT push_mode FROM platform_config WHERE id = 1 LIMIT 1`
  );
  if (rows.length === 0) {
    if (!missingRowAccused) {
      missingRowAccused = true;
      logger.error(
        '[PUSH_MODE] platform_config row 1 is MISSING - push_mode read as wake, the value the row is created with ' +
          '(has core-service booted against this database?); said once per process'
      );
    }
    return 'wake';
  }
  const value = rows[0]?.push_mode;
  if (typeof value === 'string' && (PUSH_MODES as readonly string[]).includes(value)) {
    return value as PushMode;
  }
  throw new Error(`platform_config.push_mode holds an unknown value: ${String(value)}`);
}
