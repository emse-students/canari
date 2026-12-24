import type { DataSource } from 'typeorm';

/**
 * THE GRID IN A CORE INTEGRATION SPEC (WP-D1b): the campus and formation tables belong to
 * social-service's migrations (247), so a core spec that builds its own throwaway schema from core's
 * entities has none, and every profile write reads them (`users/grid.ts`). This creates the same three
 * tables in the spec's schema and seeds the six couples the owner kept (saint-etienne: ICM, FISA, PDIS,
 * Autre; gardanne: ISMIN, Autre). Idempotent.
 */
export async function createGridTables(ds: DataSource): Promise<void> {
  await ds.query(`CREATE TABLE IF NOT EXISTS campuses (
    slug varchar(32) PRIMARY KEY, label varchar(64) NOT NULL, position int NOT NULL DEFAULT 0)`);
  await ds.query(`CREATE TABLE IF NOT EXISTS formations (
    slug varchar(16) PRIMARY KEY, label varchar(64) NOT NULL, position int NOT NULL DEFAULT 0)`);
  await ds.query(`CREATE TABLE IF NOT EXISTS formation_campuses (
    formation varchar(16) NOT NULL REFERENCES formations (slug),
    campus varchar(32) NOT NULL REFERENCES campuses (slug),
    PRIMARY KEY (formation, campus))`);
  await ds.query(
    `INSERT INTO campuses (slug, label, position) VALUES ('saint-etienne', 'Saint-Etienne', 0), ('gardanne', 'Gardanne', 1) ON CONFLICT DO NOTHING`
  );
  await ds.query(
    `INSERT INTO formations (slug, label, position) VALUES ('ICM', 'ICM', 0), ('ISMIN', 'ISMIN', 1), ('FISA', 'FISA', 2), ('PDIS', 'PDIS', 3), ('Autre', 'Autre', 4) ON CONFLICT DO NOTHING`
  );
  await ds.query(
    `INSERT INTO formation_campuses (formation, campus) VALUES
       ('ICM', 'saint-etienne'), ('FISA', 'saint-etienne'), ('PDIS', 'saint-etienne'),
       ('Autre', 'saint-etienne'), ('ISMIN', 'gardanne'), ('Autre', 'gardanne') ON CONFLICT DO NOTHING`
  );
}
