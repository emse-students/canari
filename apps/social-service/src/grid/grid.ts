import { BadRequestException, Logger } from '@nestjs/common';

/** One campus of the grid: its slug is what profiles and rules store, its label what people read. */
export interface GridCampus {
  slug: string;
  label: string;
}

/** One formation, with the slugs of the campuses it is attached to (its couples). */
export interface GridFormation {
  slug: string;
  label: string;
  campuses: string[];
}

/**
 * THE CAMPUS AND FORMATION GRID (WP-D1b, owner 2026-12-24): campuses, formations and the couples
 * between them, read from the database (`campuses`, `formations`, `formation_campuses`). It replaces
 * the `SPACE_FORMATIONS` / `SPACE_CAMPUSES` constants: nothing in the code names a campus or a
 * formation any more.
 */
export interface Grid {
  campuses: GridCampus[];
  formations: GridFormation[];
}

/** A database handle that can run one query (a `DataSource` or an `EntityManager`). */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

const logger = new Logger('Grid');

/** A grid holding nothing: for a caller that provably never asks it (and says so by passing this). */
export const NO_GRID: Grid = { campuses: [], formations: [] };

/** Whether `slug` names a campus of the grid. */
export function hasCampus(grid: Grid, slug: unknown): boolean {
  return typeof slug === 'string' && grid.campuses.some((c) => c.slug === slug);
}

/** Whether `slug` names a formation of the grid, attached or not. */
export function hasFormation(grid: Grid, slug: unknown): boolean {
  return typeof slug === 'string' && grid.formations.some((f) => f.slug === slug);
}

/** Whether (`formation`, `campus`) is a COUPLE: the formation is attached to that campus. */
export function hasCouple(grid: Grid, formation: unknown, campus: unknown): boolean {
  return (
    typeof formation === 'string' &&
    typeof campus === 'string' &&
    grid.formations.some((f) => f.slug === formation && f.campuses.includes(campus))
  );
}

/** Every couple of the grid, campus by campus then formation by formation (the order the screens use). */
export function couplesOf(grid: Grid): { formation: string; campus: string }[] {
  return grid.campuses.flatMap((c) =>
    grid.formations
      .filter((f) => f.campuses.includes(c.slug))
      .map((f) => ({ formation: f.slug, campus: c.slug }))
  );
}

/**
 * Reads the grid. Three small tables, read per call: the grid is edited at run time by an admin, so a
 * cached copy would be a second source of truth (and two processes would disagree).
 */
export async function loadGrid(db: Queryable): Promise<Grid> {
  const campuses = (await db.query(
    `SELECT slug, label FROM campuses ORDER BY position, slug`
  )) as GridCampus[];
  const formations = (await db.query(
    `SELECT slug, label FROM formations ORDER BY position, slug`
  )) as { slug: string; label: string }[];
  const couples = (await db.query(`SELECT formation, campus FROM formation_campuses`)) as {
    formation: string;
    campus: string;
  }[];
  logger.debug(
    `grid read: ${campuses.length} campus(es), ${formations.length} formation(s), ${couples.length} couple(s)`
  );
  return {
    campuses: campuses.map((c) => ({ slug: c.slug, label: c.label })),
    formations: formations.map((f) => ({
      slug: f.slug,
      label: f.label,
      campuses: campuses
        .map((c) => c.slug)
        .filter((c) => couples.some((x) => x.formation === f.slug && x.campus === c)),
    })),
  };
}

/** The public payload of `GET /api/public/campus-grid`, read by the app AND by MiConnect (parity test). */
export function publicGridPayload(grid: Grid): Grid {
  return {
    campuses: grid.campuses.map((c) => ({ slug: c.slug, label: c.label })),
    formations: grid.formations.map((f) => ({
      slug: f.slug,
      label: f.label,
      campuses: [...f.campuses],
    })),
  };
}

/**
 * Refuses (typed 400) a rule or a cell that names a campus, a formation or a couple the grid does not
 * hold. A NULL side is "any" and is never checked on its own; a couple is checked only when both sides
 * are set. The database refuses the same with a foreign key: this is the answer the client can read.
 */
export function assertRuleInGrid(
  grid: Grid,
  rule: { formation?: string | null; campus?: string | null }
): void {
  const formation = rule.formation ?? null;
  const campus = rule.campus ?? null;
  const refuse = (code: string, message: string) => {
    logger.warn(`[grid] refused ${formation ?? '*'}:${campus ?? '*'}: ${code}`);
    return new BadRequestException({ statusCode: 400, code, message });
  };
  if (campus !== null && !hasCampus(grid, campus)) {
    throw refuse('GRID_UNKNOWN_CAMPUS', `Unknown campus: ${campus}`);
  }
  if (formation !== null && !hasFormation(grid, formation)) {
    throw refuse('GRID_UNKNOWN_FORMATION', `Unknown formation: ${formation}`);
  }
  if (formation !== null && campus !== null && !hasCouple(grid, formation, campus)) {
    throw refuse('GRID_UNKNOWN_COUPLE', `${formation} is not attached to ${campus}`);
  }
}
