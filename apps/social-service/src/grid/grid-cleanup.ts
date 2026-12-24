import type { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

/**
 * The rows an `UPDATE`/`DELETE ... RETURNING` answered. node-postgres hands those through TypeORM as
 * `[rows, affectedCount]` and a `SELECT`/`INSERT` as the plain rows, so a caller that iterates the raw
 * answer of a `DELETE` would loop over `[rows, count]`.
 */
export function returnedRows<T>(raw: unknown): T[] {
  if (
    Array.isArray(raw) &&
    raw.length === 2 &&
    Array.isArray(raw[0]) &&
    typeof raw[1] === 'number'
  ) {
    return raw[0] as T[];
  }
  return raw as T[];
}

/** What removing one couple touches, counted before (the dialog) and applied by {@link cleanupCouple}. */
export interface CoupleImpact {
  /** Audience rules naming EXACTLY this formation and this campus: deleted. */
  rules: number;
  /** Rules with a NULL side that still reach this couple: KEPT (they reach other couples too). */
  rulesKept: number;
  /** Nominative read grants on exactly this cell: revoked. */
  grants: number;
  /** The space's governor (association id), cleared; null when it had none. */
  governor: string | null;
  /** Accounts holding this couple in their cursus: left with no space for it. */
  users: number;
  /** Poster maps attached to the space: a non-zero count refuses the removal. */
  posterMaps: number;
}

/** Counts what removing (`formation`, `campus`) would touch. Read-only. */
export async function coupleImpact(
  db: Pick<EntityManager, 'query'>,
  formation: string,
  campus: string
): Promise<CoupleImpact> {
  const [row] = (await db.query(
    `SELECT
       (SELECT count(*) FROM association_audiences WHERE formation = $1 AND campus = $2) AS rules,
       (SELECT count(*) FROM association_audiences
         WHERE (formation = $1 AND campus IS NULL) OR (formation IS NULL AND campus = $2)
            OR (formation IS NULL AND campus IS NULL)) AS rules_kept,
       (SELECT count(*) FROM read_grants WHERE formation = $1 AND campus = $2) AS grants,
       (SELECT "bdeAssociationId" FROM spaces WHERE formation = $1 AND campus = $2) AS governor,
       (SELECT count(*) FROM users
         WHERE jsonb_typeof(cursus) = 'array'
           AND cursus @> jsonb_build_array(jsonb_build_object('formation', $1::text, 'campus', $2::text))) AS users,
       (SELECT count(*) FROM poster_projects p JOIN spaces s ON s.id = p."spaceId"
         WHERE s.formation = $1 AND s.campus = $2) AS poster_maps`,
    [formation, campus]
  )) as Record<string, string | null>[];
  return {
    rules: Number(row.rules),
    rulesKept: Number(row.rules_kept),
    grants: Number(row.grants),
    governor: row.governor ?? null,
    users: Number(row.users),
    posterMaps: Number(row.poster_maps),
  };
}

/**
 * "AUTORISER ET NETTOYER" (owner, 2026-12-24): removes the couple and what named exactly it, inside the
 * caller's transaction, one journal line and one log line per deletion.
 *
 * - the audience rules `(formation, campus)` of this exact couple are deleted; a rule with a NULL side
 *   is NOT touched (it still reaches other couples - the foreign key's `MATCH SIMPLE` agrees);
 * - the nominative read grants on this exact cell are revoked (journaled in `read_grant_journal` too);
 * - the space's governor is cleared (a `dependency_journal` line, source `grid`);
 * - the space row, then the couple, are deleted; the accounts holding the couple keep their profile
 *   and simply have no space for it.
 *
 * The migration 247 (held) performs the same steps in SQL for the four couples the owner removed; the
 * integration test of that file runs both on the same fixtures.
 */
export async function cleanupCouple(
  m: EntityManager,
  formation: string,
  campus: string,
  actor: string | null,
  source: 'admin' | 'migration-247',
  logger: Logger
): Promise<void> {
  const journal = (action: string, detail: Record<string, unknown>) =>
    m.query(
      `INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [actor, source, action, formation, campus, JSON.stringify(detail)]
    );

  const rules = returnedRows<{ associationId: string }>(
    await m.query(
      `DELETE FROM association_audiences WHERE formation = $1 AND campus = $2 RETURNING "associationId"`,
      [formation, campus]
    )
  );
  for (const r of rules) {
    logger.log(`[grid] rule ${formation}:${campus} of ${r.associationId} deleted with its couple`);
    await journal('rule_deleted', { associationId: r.associationId });
  }

  const grants = returnedRows<{ user_id: string }>(
    await m.query(
      `DELETE FROM read_grants WHERE formation = $1 AND campus = $2 RETURNING user_id`,
      [formation, campus]
    )
  );
  for (const g of grants) {
    logger.log(`[grid] read grant ${formation}:${campus} revoked with its couple`);
    await m.query(
      `INSERT INTO read_grant_journal (user_id, campus, formation, action, actor)
       VALUES ($1, $2, $3, 'revoke', $4)`,
      [g.user_id, campus, formation, actor ?? source]
    );
    await journal('grant_revoked', {});
  }

  const [space] = (await m.query(
    `SELECT id, "bdeAssociationId" AS governor FROM spaces WHERE formation = $1 AND campus = $2 FOR UPDATE`,
    [formation, campus]
  )) as { id: string; governor: string | null }[];
  if (space?.governor) {
    logger.log(`[grid] governor of ${formation}:${campus} cleared with its couple`);
    await m.query(`UPDATE spaces SET "bdeAssociationId" = NULL WHERE id = $1`, [space.id]);
    await m.query(
      `INSERT INTO dependency_journal (subject_kind, subject_id, from_id, to_id, actor, source)
       VALUES ('space', $1, $2, NULL, $3, 'grid')`,
      [space.id, space.governor, actor]
    );
    await journal('governor_cleared', { associationId: space.governor });
  }
  if (space) await m.query(`DELETE FROM spaces WHERE id = $1`, [space.id]);

  await m.query(`DELETE FROM formation_campuses WHERE formation = $1 AND campus = $2`, [
    formation,
    campus,
  ]);
  logger.log(`[grid] couple ${formation}:${campus} removed`);
  await journal('couple_detached', {
    rules: rules.length,
    grants: grants.length,
    governor: space?.governor ?? null,
  });
}
