// A FRESH database holds what the LIVE estates hold: the migrations named `*_fresh_database_matches_live*`
// repair what the baselines (built by `synchronize` before the chain) left out, and are no-ops on a database
// that already holds the target, which is what production and dev are. The proof against the estates' own
// schema dumps is `cli.mjs compare` (docs/wiki/infrastructure/migration-baseline.md); this pins its result
// so a later change cannot bring the gap back.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ORM_SERVICES,
  REPO,
  buildFromBaseline,
  cleanBuilds,
  compileService,
  dumpSchema,
  newDb,
  newerFiles,
  readBaselines,
  runMigrationFile,
  synchronizeService,
} from './lib.mjs';

const MINUTES = 60_000;
const baselines = readBaselines();
const repairs = newerFiles(baselines).filter((f) => /_fresh_database_matches_live/.test(f));
const without = newerFiles(baselines).filter((f) => !repairs.includes(f));

const FOREIGN_KEYS = [
  'association_audiences_associationId_fkey',
  'association_role_history_association_id_fkey',
  'channel_message_fanout_messageId_fkey',
  'dm_group_last_message_groupId_fkey',
  'form_respondents_formId_fkey',
  'form_seat_holds_formId_fkey',
  'member_repost_notices_postId_fkey',
  'member_reposts_postId_fkey',
  'minesweeper_replays_scoreId_fkey',
  'partnership_codes_cardId_fkey',
  'post_republications_associationId_fkey',
  'post_republications_postId_fkey',
  'post_told_postId_fkey',
  'poster_entries_associationId_fkey',
  'poster_entries_posterProjectId_fkey',
  'poster_entries_zoneId_fkey',
  'poster_zones_posterProjectId_fkey',
  'proposals_fromAssociationId_fkey',
  'proposals_toAssociationId_fkey',
  'FK_push_envelope_push_token',
  'spaces_bdeAssociationId_fkey',
];
const CHECKS = [
  'distribution_departures_outcome_check',
  'lydia_refunds_amountCents_check',
  'lydia_refunds_kind_check',
  'lydia_refunds_status_check',
  'pin_reset_attempt_state_check',
  'post_told_via_check',
  'CHK_profile_correction_status',
  'CHK_proposals_decided',
  'CHK_proposals_not_to_self',
  'CHK_proposals_status',
  'CHK_user_blocks_not_self',
];
/** `table.column` and the type the live estates hold. */
const COLUMN_TYPES = {
  'association_role_history.created_at': 'timestamp with time zone',
  'document_reviewer_grants.createdAt': 'timestamp with time zone',
  'group_invites.createdAt': 'timestamp with time zone',
  'legacy_cotisations.createdAt': 'timestamp with time zone',
  'partnership_cards.createdAt': 'timestamp with time zone',
  'partnership_cards.updatedAt': 'timestamp with time zone',
  'partnership_codes.createdAt': 'timestamp with time zone',
  'poster_projects.createdAt': 'timestamp with time zone',
  'poster_projects.updatedAt': 'timestamp with time zone',
  'user_blocks.createdAt': 'timestamp with time zone',
  'workspace_invites.createdAt': 'timestamp with time zone',
  'association_products.iconUrl': 'character varying(500)',
  'channels.writePolicy': 'character varying(32)',
  'partnership_cards.iconUrl': 'character varying(500)',
  'post_notifications.associationId': 'uuid',
  'post_notifications.associationLogoUrl': 'text',
};

/** An index of the live estates and a fragment of its definition. */
const INDEXES = {
  IDX_admin_flag_changes_at: 'at DESC, id DESC',
  IDX_platform_config_changes_at: 'at DESC, id DESC',
  IDX_bio_erasures_untold: 'NULLS FIRST',
  IDX_post_notifications_recipient_created: '"createdAt" DESC',
  IDX_dm_user_dismissed_groups_user: '("userId")',
};

/** Each unique index or constraint a repair removes: its service, table, and the twin that keeps it unique. */
const TWINS = [
  ['chat-delivery', 'mls_commit_log', 'IDX_mls_commit_log_group_epoch'],
  ['chat-delivery', 'group_invites', 'idx_group_invites_token'],
  ['core', 'restore_credentials', 'uq_restore_credentials_session'],
  ['core', 'user_blocks', 'IDX_user_blocks_pair'],
  ['social', 'minesweeper_scores', 'REL_4a5c921b75fb3874e7c818a76c'],
  ['social', 'workspace_invites', 'idx_workspace_invites_token'],
];

/** Doubles production and dev both carry, so a fresh database carries them too. */
const LIVE_DOUBLES = [
  'purchase_records: IDX_40189675ab265373734104b7e1, IDX_purchase_records_userId',
  'revoked_device: IDX_97ab2d10d70d035cb56f1b407c, IDX_revoked_device_user',
  'user_tags: IDX_1ab9c2a1f3ce0444387dd71ff8, IDX_user_tags_userId',
  'webhook_deliveries: IDX_7ccab35ec1f228bcf68df85304, IDX_webhook_deliveries_productId',
];

const names = async (db, sql) => new Set((await db.query(sql)).rows.map((r) => r.n));

/** The columns of {@link COLUMN_TYPES} that `db` types otherwise, one line each. */
async function wrongTypes(db) {
  const { rows } = await db.query(
    `SELECT c.relname || '.' || a.attname AS n, format_type(a.atttypid, a.atttypmod) AS t FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0`
  );
  const types = new Map(rows.map((r) => [r.n, r.t]));
  return Object.entries(COLUMN_TYPES)
    .filter(([column, type]) => types.get(column) !== type)
    .map(([column, type]) => `column ${column} is ${types.get(column)}, not ${type}`);
}

/** What of the live estates' schema `db` does not hold, one line each; empty means it holds all of it. */
async function missing(db) {
  const out = [];
  const constraints = await names(
    db,
    "SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace"
  );
  for (const n of [...FOREIGN_KEYS, ...CHECKS])
    if (!constraints.has(n)) out.push(`constraint ${n}`);
  out.push(...(await wrongTypes(db)));
  const defs = new Map(
    (
      await db.query(
        "SELECT indexname AS n, indexdef AS d FROM pg_indexes WHERE schemaname = 'public'"
      )
    ).rows.map((r) => [r.n, r.d])
  );
  // The live estates hold this one as a unique INDEX, not as a constraint.
  if (constraints.has('UQ_device_signature_key'))
    out.push('UQ_device_signature_key is a constraint');
  for (const [index, part] of Object.entries(INDEXES))
    if (!defs.get(index)?.includes(part)) out.push(`index ${index}`);
  const noDefault = await db.query(
    "SELECT 1 FROM information_schema.columns WHERE table_name = 'platform_config' AND column_name = 'id' AND column_default IS NULL"
  );
  if (noDefault.rows.length !== 1) out.push('platform_config.id carries a default');
  return out;
}

/** Groups of indexes of one table with one definition, as `table: a, b`. */
async function duplicateIndexes(db) {
  const { rows } = await db.query(
    `SELECT tablename AS t, string_agg(indexname, ', ' ORDER BY indexname COLLATE "C") AS n FROM pg_indexes
      WHERE schemaname = 'public' GROUP BY tablename, regexp_replace(indexdef, 'INDEX \\S+ ON', 'INDEX ON') HAVING count(*) > 1
      ORDER BY 1, 2`
  );
  return rows.map((r) => `${r.t}: ${r.n}`);
}

/** Objects by identity: a statement that drops and re-creates one changes its oid even when the dump does not. */
const identities = async (db) =>
  (
    await db.query(
      `SELECT relname AS n, oid::int AS o, pg_relation_filenode(oid)::int AS f FROM pg_class WHERE relnamespace = 'public'::regnamespace
     UNION ALL SELECT conname, oid::int, NULL FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`
    )
  ).rows;

let fresh;
beforeAll(async () => {
  fresh = await buildFromBaseline({ baselines, newer: newerFiles(baselines) });
}, 10 * MINUTES);
afterAll(async () => {
  await fresh?.close();
});

describe('a fresh database holds the schema of the live estates', () => {
  test('the repair files are there to be asserted on', () => {
    expect(repairs.length).toBeGreaterThan(0);
  });

  test('every foreign key, check, column type, index and default is the live one', async () => {
    expect(await missing(fresh)).toEqual([]);
  });

  test(
    'MUTATION: without the repair files they are reported missing',
    async () => {
      const db = await buildFromBaseline({ baselines, newer: without });
      try {
        expect((await missing(db)).length).toBe(
          FOREIGN_KEYS.length +
            CHECKS.length +
            Object.keys(COLUMN_TYPES).length +
            Object.keys(INDEXES).length +
            2
        );
      } finally {
        await db.close();
      }
    },
    10 * MINUTES
  );

  test('no entity decorator left a second copy of an index: the only doubles are the live ones', async () => {
    expect(await duplicateIndexes(fresh)).toEqual(LIVE_DOUBLES);
  });

  test(
    'MUTATION: a repair refuses to remove the last unique index on a set of columns',
    async () => {
      const db = await buildFromBaseline({ baselines, newer: without });
      try {
        for (const [service, table, twin] of TWINS) {
          const path = repairs.find(
            (f) => f.startsWith(`apps/${service}-service/`) && !f.endsWith('_types.sql')
          );
          // runMigrationFile ends with ROLLBACK, which puts the removed twin back.
          await db.exec('BEGIN');
          await db.exec(
            twin.startsWith('REL_')
              ? `ALTER TABLE "${table}" DROP CONSTRAINT "${twin}"`
              : `DROP INDEX "${twin}"`
          );
          await expect(
            runMigrationFile(db, path, readFileSync(join(REPO, path), 'utf8'))
          ).rejects.toThrow(new RegExp(`last unique index on its columns of ${table}`));
        }
      } finally {
        await db.close();
      }
    },
    10 * MINUTES
  );

  test(
    'the entities alone declare the live column types, as a synchronize-built test database has them',
    async () => {
      const db = await newDb();
      try {
        for (const service of ORM_SERVICES) {
          compileService(service, { rebuild: true });
          await synchronizeService(db, service, { port: 54398 });
        }
        expect(await wrongTypes(db)).toEqual([]);
      } finally {
        await db.close();
        cleanBuilds();
      }
    },
    10 * MINUTES
  );

  test('the WP3 backup table is removed where it exists, and its file is a no-op where it does not', async () => {
    const path = 'apps/core-service/src/migrations/063_drop_users_pre_wp3.sql';
    const sql = readFileSync(join(REPO, path), 'utf8');
    const there = async () =>
      (await fresh.query("SELECT to_regclass('public.users_pre_wp3') IS NOT NULL AS t")).rows[0].t;
    await fresh.exec('CREATE TABLE users_pre_wp3 (id varchar(255))');
    expect(await there()).toBe(true);
    await runMigrationFile(fresh, path, sql);
    expect(await there()).toBe(false);
    await runMigrationFile(fresh, path, sql);
  });

  test(
    'a second run changes nothing and re-creates nothing, as on production and dev',
    async () => {
      const schema = await dumpSchema(fresh);
      const before = await identities(fresh);
      for (const path of repairs)
        await runMigrationFile(fresh, path, readFileSync(join(REPO, path), 'utf8'));
      expect(await identities(fresh)).toEqual(before);
      // pg_dump writes a random `\restrict` token into every dump.
      const strip = (dump) => dump.replace(/^\\(un)?restrict .*$/gm, '');
      expect(strip(await dumpSchema(fresh))).toBe(strip(schema));
    },
    10 * MINUTES
  );
});
