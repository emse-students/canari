import { ConflictException, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { SEARCH_FOLD_PARAMS } from './search-fold';

/**
 * NO TWO ACTIVE ENTITIES MAY BE INDISTINGUISHABLE (owner, 2026-12-24: "Interdire deux assos actives
 * du meme nom, de la meme formation, du meme campus", then "Le BDE ICM doit pouvoir atteindre tout
 * Sainte et quand meme etre differencie du BDE FISA"). Two associations, lists or institutions that
 * are both ACTIVE (not archived) and share a normalised name AND the same reach signature (the same
 * set of formation x campus rules, NULL meaning "any") are refused: nothing, not even the small
 * label under the name, could tell them apart. Overlapping but different reaches are ALLOWED (the
 * BDE of all Saint-Etienne and the BDE FISA of FISA@saint-etienne share a name); the display label
 * (frontend `associations/disambiguate.ts`) separates them. Two LISTS whose promo years differ are
 * told apart by the year. An entity that reaches nobody (no rule) is never judged.
 * The readings are written in docs/wiki/association-permissions.md ("Homonyms").
 */
export const NAME_TAKEN_IN_SPACE = 'ASSOCIATION_NAME_TAKEN_IN_SPACE';

const logger = new Logger('AssociationNameSpace');

/** One active homonym with the same reach signature as the entity judged. */
export interface HomonymRow {
  otherId: string;
  type: string;
  promo: number | null;
}

/** What the entity judged is, as far as the year exemption needs. */
export interface NameSubject {
  type: string;
  promo: number | null;
}

/**
 * THE NORMALISED NAME, SQL SIDE: trimmed, inner whitespace collapsed, accents and case folded with
 * the catalogue search's own `translate` table (`search-fold.ts`). `expr` is a SQL expression, the
 * two table parameters are positional placeholders given by the caller.
 */
export function normalisedNameSql(expr: string, fromParam: string, toParam: string): string {
  return `lower(translate(regexp_replace(btrim(${expr}), '\\s+', ' ', 'g'), ${fromParam}, ${toParam}))`;
}

/**
 * THE REACH SIGNATURE, SQL SIDE: the distinct rules of an entity as one sorted string
 * (`ICM|saint-etienne,*|gardanne`), NULL written `*`; NULL when it has no rule.
 */
function reachSignatureSql(id: string): string {
  const rule = `coalesce(rr.formation, '*') || '|' || coalesce(rr.campus, '*')`;
  return `(SELECT string_agg(DISTINCT ${rule}, ',' ORDER BY ${rule}) FROM association_audiences rr WHERE rr."associationId" = ${id})`;
}

/**
 * Does the PROMO YEAR tell two LISTS apart? Only between two LISTS that both carry a year and whose
 * years differ ("Iron Mines" 2013 and 2018 are two lists). A list without a year, or an association
 * beside a list, is not separated by it.
 */
export function promoSeparates(a: NameSubject, b: NameSubject): boolean {
  return a.type === 'list' && b.type === 'list' && a.promo !== null && b.promo !== null
    ? a.promo !== b.promo
    : false;
}

/** The homonym rows that really collide: those the promo year does not separate. Pure. */
export function collidingRows(subject: NameSubject, rows: readonly HomonymRow[]): HomonymRow[] {
  return rows.filter((r) => !promoSeparates(subject, { type: r.type, promo: r.promo }));
}

/**
 * THE QUERY: every ACTIVE entity other than `id` whose normalised name AND reach signature equal
 * `id`'s. A subject with no rule has a NULL signature and matches nothing.
 */
export const HOMONYMS_IN_SPACE_SQL = `
  SELECT o.id AS "otherId", o.type AS type, o.promo AS promo
    FROM associations s
    JOIN associations o
      ON ${normalisedNameSql('o.name', '$2', '$3')} = ${normalisedNameSql('s.name', '$2', '$3')}
     AND o.id <> s.id AND o.archived = false
   WHERE s.id = $1::uuid
     AND ${reachSignatureSql('s.id')} IS NOT NULL
     AND ${reachSignatureSql('o.id')} = ${reachSignatureSql('s.id')}`;

/** The subject's own name, kind and year (the entity judged, read where the write happens). */
export const SUBJECT_SQL = `SELECT type, promo, archived,
  ${normalisedNameSql('name', '$2', '$3')} AS "folded" FROM associations WHERE id = $1::uuid`;

/**
 * Takes the per-name transaction lock, so two concurrent writes of one name are judged one after
 * the other (the second sees the first committed) instead of both passing a check-then-write.
 * Released with the transaction.
 */
async function lockName(manager: EntityManager, folded: string): Promise<void> {
  await manager.query(`SELECT pg_advisory_xact_lock(hashtext('association-name'), hashtext($1))`, [
    folded,
  ]);
}

/**
 * The colliding homonyms of entity `id` as it is stored NOW (so call it inside the transaction that
 * just wrote the row or its rules). Empty for an archived entity: only an active one can collide.
 * Takes the name lock first.
 */
export async function homonymsInSpace(manager: EntityManager, id: string): Promise<HomonymRow[]> {
  const [subject] = (await manager.query(SUBJECT_SQL, [
    id,
    SEARCH_FOLD_PARAMS.foldFrom,
    SEARCH_FOLD_PARAMS.foldTo,
  ])) as { type: string; promo: number | null; archived: boolean; folded: string }[];
  if (!subject) {
    logger.warn(`[NAME_SPACE] ${id.slice(0, 8)}: no such row, nothing to judge`);
    return [];
  }
  if (subject.archived) {
    logger.debug(`[NAME_SPACE] ${id.slice(0, 8)} is archived: it holds no name`);
    return [];
  }
  await lockName(manager, subject.folded);
  const rows = (await manager.query(HOMONYMS_IN_SPACE_SQL, [
    id,
    SEARCH_FOLD_PARAMS.foldFrom,
    SEARCH_FOLD_PARAMS.foldTo,
  ])) as HomonymRow[];
  const colliding = collidingRows(subject, rows);
  logger.debug(
    `[NAME_SPACE] ${id.slice(0, 8)}: ${rows.length} shared-space row(s), ${colliding.length} after the promo year`
  );
  return colliding;
}

/** The typed 409. */
export function nameTakenInSpace(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: NAME_TAKEN_IN_SPACE,
    message: 'Another active association, list or institution has this name and the same audience',
  });
}

/**
 * Refuses (typed 409 {@link NAME_TAKEN_IN_SPACE}, logged at WARN) when entity `id`, as stored now,
 * collides with an active homonym. `since` lists the homonyms that ALREADY collided before the
 * write being judged: an audience change that does not add a collision is let through, so an
 * entity that predates the rule can still be edited, and narrowed to cure itself. Create, rename,
 * unarchive and a promo change pass nothing, so any collision refuses.
 */
export async function assertNameFreeInSpace(
  manager: EntityManager,
  id: string,
  since: ReadonlySet<string> = new Set()
): Promise<void> {
  const fresh = (await homonymsInSpace(manager, id)).filter((r) => !since.has(r.otherId));
  if (fresh.length === 0) return;
  logger.warn(
    `[NAME_SPACE] ${id.slice(0, 8)} refused: same name and same audience as ${fresh.length} active entity(ies)`
  );
  throw nameTakenInSpace();
}

/** The ids of the homonyms an entity collides with now: the baseline an audience write is judged against. */
export async function collidingIds(manager: EntityManager, id: string): Promise<Set<string>> {
  return new Set((await homonymsInSpace(manager, id)).map((r) => r.otherId));
}
