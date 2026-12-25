import { Logger } from '@nestjs/common';

/**
 * The campus and formation grid as core-service reads it (WP-D1b, owner 2026-12-24): the three tables
 * `campuses`, `formations` and `formation_campuses` of the shared database, which social-service owns
 * and the platform admin edits. This is a READ only; the twin in social-service is `grid/grid.ts`.
 *
 * Nothing in the code names a campus or a formation: a profile is checked against what this reads.
 */
export interface Grid {
  campuses: { slug: string; label: string }[];
  formations: { slug: string; label: string; campuses: string[] }[];
}

/** A database handle that can run one query (a `DataSource`, an `EntityManager` or a repository's manager). */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

const logger = new Logger('Grid');

/** Whether `slug` names a campus of the grid. */
export function hasCampus(grid: Grid, slug: unknown): slug is string {
  return typeof slug === 'string' && grid.campuses.some((c) => c.slug === slug);
}

/** Whether `slug` names a formation of the grid. */
export function hasFormation(grid: Grid, slug: unknown): slug is string {
  return typeof slug === 'string' && grid.formations.some((f) => f.slug === slug);
}

/** Whether the formation is attached to the campus: the pair is a couple of the grid. */
export function hasCouple(grid: Grid, formation: unknown, campus: unknown): boolean {
  if (typeof formation !== 'string' || typeof campus !== 'string') return false;
  return grid.formations.find((f) => f.slug === formation)?.campuses.includes(campus) ?? false;
}

/** Reads the grid, per call: it is edited at run time, so a cached copy would be a second truth. */
export async function loadGrid(db: Queryable): Promise<Grid> {
  const campuses = (await db.query(`SELECT slug, label FROM campuses ORDER BY position, slug`)) as {
    slug: string;
    label: string;
  }[];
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
