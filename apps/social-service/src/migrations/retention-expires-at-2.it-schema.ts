import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * THE SCHEMA A SPEC NEEDS FOR THE SECOND SLICE OF TRIGGER-STAMPED EXPIRIES (migration 268): the sweeps of
 * the opening reminders, the handled reports, the live cuts and the bookings delete by "expiresAt", which
 * only the migration's triggers write. A spec that builds one of those tables by hand therefore applies
 * the migration for real, after this helper has made sure everything the file names exists:
 *
 *  - `platform_config` with its row 1 and the four columns of core migration 058 (the settings the
 *    triggers read), whatever else the spec put there;
 *  - the five tables, each created ONLY IF it is absent, with just the columns a trigger touches (a spec
 *    that built the real table keeps its own).
 *
 * Idempotent, like the migration: a spec may call it twice.
 */
export async function applyRetentionExpiresAtSlice2(q: (sql: string) => Promise<unknown>) {
  const dir = join(__dirname);
  const core = join(dir, '..', '..', '..', 'core-service', 'src', 'migrations');
  await q(`CREATE TABLE IF NOT EXISTS platform_config (id int PRIMARY KEY)`);
  await q(readFileSync(join(core, '058_platform_config_retention_trigger_settings_2.sql'), 'utf8'));
  await q(`INSERT INTO platform_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  await q(`CREATE TABLE IF NOT EXISTS opening_reminders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "opensAt" timestamptz NOT NULL)`);
  await q(`CREATE TABLE IF NOT EXISTS content_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    status varchar(20) NOT NULL DEFAULT 'pending', "reviewedAt" timestamptz,
    "createdAt" timestamp NOT NULL DEFAULT now())`);
  await q(
    `CREATE TABLE IF NOT EXISTS live_cuts ("liveId" uuid PRIMARY KEY, "cutAt" timestamptz NOT NULL DEFAULT now())`
  );
  await q(`CREATE TABLE IF NOT EXISTS bookings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "endsAt" timestamptz NOT NULL)`);
  await q(`CREATE TABLE IF NOT EXISTS booking_blocks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "endsAt" timestamptz NOT NULL)`);
  await q(readFileSync(join(dir, '268_retention_expires_at_triggers_2.sql'), 'utf8'));
}
