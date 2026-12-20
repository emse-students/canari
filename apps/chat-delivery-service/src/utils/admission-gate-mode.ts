import type { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

/**
 * What the commit gate does with an external commit the server reads as `no-leaf` - the switch of
 * slice 5 of the admission fix-forward (docs/wiki/protocols/admission-fix-forward.md).
 *
 * `platform_config.admission_gate_mode` is owned by core-service (migration
 * `050_platform_config_admission_gate_mode.sql`) and READ here, as `readGroupCallsMode` reads
 * `group_calls_mode`: enforced where the commit lands, never cached.
 *
 * - `count` (the default): the commit is accepted and counted in `uninvited_entries`
 *   (`gate-no-leaf`), slice 4's disarmed reading.
 * - `refuse`: the commit is refused `403 EXTERNAL_ENTRY_NOT_ADMITTED` inside the advance's
 *   transaction; the throw rolls the advance back, so nothing is left behind. An `unread` reading is never
 *   refused in either mode: the server that cannot say admits and counts.
 */
export type AdmissionGateMode = 'count' | 'refuse';

/** The two values, the same list as the column's CHECK (asserted across every copy). */
export const ADMISSION_GATE_MODES: readonly AdmissionGateMode[] = ['count', 'refuse'];

/**
 * The mode as the database holds it RIGHT NOW. Unlike a call switch, a switch that cannot be read is
 * read as `count` and logged at ERROR: the refusal is the new, riskier direction, so an unreadable
 * switch must never arm it. An absent row, a failed read and an unknown value are all that.
 */
export async function readAdmissionGateMode(
  manager: EntityManager,
  logger: Logger
): Promise<AdmissionGateMode> {
  try {
    const rows: { admission_gate_mode?: unknown }[] = await manager.query(
      `SELECT admission_gate_mode FROM platform_config WHERE id = 1 LIMIT 1`
    );
    if (rows.length === 0) {
      logger.error(
        '[ADMISSION_GATE] platform_config row 1 is MISSING - the gate reads as count, it refuses nothing'
      );
      return 'count';
    }
    const value = rows[0]?.admission_gate_mode;
    if (typeof value === 'string' && (ADMISSION_GATE_MODES as readonly string[]).includes(value)) {
      return value as AdmissionGateMode;
    }
    logger.error(
      `[ADMISSION_GATE] platform_config.admission_gate_mode holds an unknown value (${String(value)}) - read as count`
    );
    return 'count';
  } catch (e) {
    logger.error(
      `[ADMISSION_GATE] the switch could not be read - read as count, it refuses nothing: ${String(
        e
      )
        .replace(/\s+/g, ' ')
        .slice(0, 160)}`
    );
    return 'count';
  }
}
