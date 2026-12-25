// The grid migrations 247 then 248 seed, read from the SQL itself. A module of its own so a test that only
// wants the grid (tools/dev-seed/seed.test.ts) does not run the parity test by importing it.

/** The grid the migrations seed: 247's inserts, then 248's removals, read from the SQL itself. */
export function seededGrid(seedSql, removalSql) {
  const tuples = (block) => [...block.matchAll(/\('([^']+)',\s*'([^']+)',\s*(\d+)\)/g)].map((m) => ({ slug: m[1], label: m[2], position: Number(m[3]) }));
  const campusBlock = /INSERT INTO campuses \(slug, label, position\) VALUES([\s\S]*?)ON CONFLICT/.exec(seedSql)?.[1];
  const formationBlock = /INSERT INTO formations \(slug, label, position\) VALUES([\s\S]*?)ON CONFLICT/.exec(seedSql)?.[1];
  if (!campusBlock || !formationBlock) throw new Error('migration 247 no longer seeds campuses and formations as this test reads them: update it');
  // The couples are every formation on every campus - the TEN pairs of the old closed lists.
  if (!/INSERT INTO formation_campuses \(formation, campus\)\s+SELECT f\.slug, c\.slug FROM formations f CROSS JOIN campuses c/.test(seedSql)) {
    throw new Error('migration 247 no longer seeds the couples as the full cross product: update this test');
  }
  const removedBlock = /FROM \(VALUES\s*([\s\S]*?)\) AS t \(formation, campus\)/.exec(removalSql)?.[1];
  if (!removedBlock) throw new Error('migration 248 no longer lists the removed couples as this test reads them: update it');
  const removed = [...removedBlock.matchAll(/\('([^']+)',\s*'([^']+)'\)/g)].map((m) => `${m[1]}|${m[2]}`);
  const campuses = tuples(campusBlock).sort((a, b) => a.position - b.position);
  const formations = tuples(formationBlock).sort((a, b) => a.position - b.position);
  return {
    campuses: campuses.map((c) => ({ slug: c.slug, label: c.label })),
    formations: formations.map((f) => ({
      slug: f.slug,
      label: f.label,
      campuses: campuses.map((c) => c.slug).filter((c) => !removed.includes(`${f.slug}|${c}`)),
    })),
  };
}
