/**
 * THE CLASSIFICATION PASS'S REFERENCE SCAN, AGAINST A REAL POSTGRESQL.
 *
 * The unit spec checks the SQL string; this one runs it. It plants a media id in columns of unusual
 * types (a plain uuid, a varchar, a json and a jsonb nested three levels deep, a text[] and a uuid[]
 * array) and asserts `findReferences` finds each as cited: a column type nobody listed is the one that
 * would lose a file. It also pins the two deliberate blind spots: a bytea column and the media-service's
 * own bookkeeping tables are never read.
 *
 * The scan reads the `public` schema, so the planted tables live there with a unique prefix and are
 * dropped afterwards. GATED ON `SOCIAL_IT_DATABASE_URL` (a THROWAWAY database):
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- unclassified-media-pass.integration
 */
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { UnclassifiedMediaPass } from './unclassified-media-pass.service';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

maybe('the classification pass reference scan against PostgreSQL', () => {
  const prefix = `pass_it_${Math.random().toString(36).slice(2, 8)}`;
  const planted = ['uuid', 'varchar', 'json', 'jsonb', 'textarr', 'uuidarr', 'bytea'].map(
    (kind) => `${prefix}_${kind}`
  );
  const ledger = 'media_upload_ledger';
  let createdLedger = false;
  let admin: Client;
  let ds: DataSource;
  let pass: UnclassifiedMediaPass;

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    const t = (kind: string) => `public.${prefix}_${kind}`;
    await admin.query(`CREATE TABLE ${t('uuid')} (id serial PRIMARY KEY, ref uuid)`);
    await admin.query(`CREATE TABLE ${t('varchar')} (id serial PRIMARY KEY, ref varchar(80))`);
    await admin.query(`CREATE TABLE ${t('json')} (id serial PRIMARY KEY, doc json)`);
    await admin.query(`CREATE TABLE ${t('jsonb')} (id serial PRIMARY KEY, doc jsonb)`);
    await admin.query(`CREATE TABLE ${t('textarr')} (id serial PRIMARY KEY, refs text[])`);
    await admin.query(`CREATE TABLE ${t('uuidarr')} (id serial PRIMARY KEY, refs uuid[])`);
    await admin.query(`CREATE TABLE ${t('bytea')} (id serial PRIMARY KEY, blob bytea)`);
    await admin.query(`INSERT INTO ${t('uuid')} (ref) VALUES ($1)`, [uuid(1)]);
    await admin.query(`INSERT INTO ${t('varchar')} (ref) VALUES ($1)`, [`media/${uuid(2)}.png`]);
    await admin.query(`INSERT INTO ${t('json')} (doc) VALUES ($1)`, [
      JSON.stringify({ cover: { id: uuid(3) } }),
    ]);
    await admin.query(`INSERT INTO ${t('jsonb')} (doc) VALUES ($1)`, [
      JSON.stringify({ a: { b: [{ c: { img: uuid(4) } }] } }),
    ]);
    await admin.query(`INSERT INTO ${t('textarr')} (refs) VALUES ($1)`, [[uuid(5), 'unrelated']]);
    await admin.query(`INSERT INTO ${t('uuidarr')} (refs) VALUES ($1)`, [[uuid(6)]]);
    await admin.query(`INSERT INTO ${t('bytea')} (blob) VALUES ($1)`, [Buffer.from(uuid(7))]);
    // A media-service bookkeeping table holds every id as its SUBJECT: it must never count as a citation.
    const exists = await admin.query(`SELECT to_regclass('public.${ledger}') AS t`);
    if (!exists.rows[0].t) {
      await admin.query(`CREATE TABLE public.${ledger} (media_id text)`);
      createdLedger = true;
    }
    await admin.query(`INSERT INTO public.${ledger} VALUES ($1)`, [uuid(8)]);
    ds = new DataSource({ type: 'postgres', url: URL, entities: [] });
    await ds.initialize();
    pass = new UnclassifiedMediaPass(ds as never, {} as never);
  });

  afterAll(async () => {
    await ds?.destroy();
    for (const table of planted) await admin?.query(`DROP TABLE IF EXISTS public.${table}`);
    if (createdLedger) await admin?.query(`DROP TABLE IF EXISTS public.${ledger}`);
    else if ((await admin?.query(`SELECT to_regclass('public.${ledger}') AS t`))?.rows[0].t) {
      await admin.query(`DELETE FROM public.${ledger} WHERE media_id = $1`, [uuid(8)]);
    }
    await admin?.end();
  });

  it.each([
    [1, 'a uuid column', 'uuid'],
    [2, 'a varchar column (an id inside a path)', 'varchar'],
    [3, 'a json column', 'json'],
    [4, 'a jsonb column, nested three levels deep', 'jsonb'],
    [5, 'a text[] array', 'textarr'],
    [6, 'a uuid[] array', 'uuidarr'],
  ])('finds an id planted in %s as cited (%s)', async (n, _label, kind) => {
    const found = await pass.findReferences([uuid(n)]);
    expect([...(found.get(uuid(n)) ?? [])]).toEqual([`${prefix}_${kind}`]);
  });

  it('does not find an id nothing cites, in a bytea column, or in a media-service bookkeeping table', async () => {
    const found = await pass.findReferences([uuid(7), uuid(8), uuid(9)]);
    // bytea is excluded by design (a media id is text); the ledger holds ids as its subject.
    expect(found.size).toBe(0);
  });

  it('reads an id in any case, and reports every table that cites it', async () => {
    await admin.query(`INSERT INTO public.${prefix}_varchar (ref) VALUES ($1)`, [
      uuid(1).toUpperCase(),
    ]);
    const found = await pass.findReferences([uuid(1)]);
    expect([...(found.get(uuid(1)) ?? [])].sort()).toEqual(
      [`${prefix}_uuid`, `${prefix}_varchar`].sort()
    );
  });
});
