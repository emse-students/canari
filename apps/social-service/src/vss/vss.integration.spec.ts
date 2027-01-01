/**
 * THE REPORTING SCHEME AGAINST A REAL POSTGRESQL - migration 222 and the store.
 *
 * The bytes are those real apps would send: Rust wrote `vss-story.txt`, a whole case from the first
 * referent to a new follow-up code (`frontend/mls-core/src/vss/vectors.rs`). This receives them in
 * order, and at each stage asks who sees what.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's `test-social-integration`
 * sets it. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- vss.integration
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { BLOB_CHUNK_STORED_BYTES } from './vss-blobs';
import { sha256 } from './vss-codec';
import { isWork } from './vss-work';
import { VssService, weekOf } from './vss.service';

// The dispositif's disk cap, made small enough to reach: eight chunks (the attachment tests below).
const CAP_CHUNKS = 8;
jest.mock('./vss-blobs', () => {
  const actual = jest.requireActual('./vss-blobs');
  return { ...actual, BLOB_BYTES_CAP: 8 * actual.BLOB_CHUNK_STORED_BYTES };
});

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const FIXTURES = join(__dirname, '../../../../frontend/mls-core/tests/fixtures');
const story = readFileSync(join(FIXTURES, 'vss-story.txt'), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((line) => line.split(' '));
const ID = '07070707-0707-0707-0707-070707070707';
const base64 = (hex: string) => Buffer.from(hex, 'hex').toString('base64');

maybe('the reporting scheme against PostgreSQL (migration 222)', () => {
  const schema = `vss_it_${Math.random().toString(36).slice(2, 10)}`;
  const savedSecret = process.env.VSS_WORK_SECRET;
  let admin: Client;
  let db: DataSource;
  let vss: VssService;
  /** Reports the counter says were filed this hour. */
  let filed = 0;
  const idle: string[][] = [];
  /** The next line of the story, and the document the next chain entry publishes. */
  let next = 1;
  let document: string | undefined;
  const opened: { id: string; entry: string }[] = [];
  const codes: { locator: string; token: string }[] = [];
  /** Every call the neutral activity push was asked for, in order (the push itself is not run here). */
  const told: string[][] = [];
  const activity = {
    tell: async (accounts: string[]) => {
      told.push(accounts);
    },
  };

  /** The HTTP status and code of a refusal. One with a code is logged, by that code; a 404 is not. */
  async function refusal(run: Promise<unknown>): Promise<[number, string | undefined]> {
    try {
      await run;
    } catch (e) {
      if (!(e instanceof HttpException)) throw e;
      const { code } = e.getResponse() as { code?: string };
      if (code === 'too-many') takeLogged('error', /^\[VSS\] \d+ reports filed this hour/);
      else if (e.getStatus() === 409) takeLogged('warn', /^\[VSS\] .* starts again: /);
      else if (code) takeLogged('warn', new RegExp(`^\\[VSS\\] .*refused: ${code}$`));
      return [e.getStatus(), code];
    }
    throw new Error('it was accepted');
  }

  async function paid(entry: string) {
    const openHash = sha256(Buffer.from(entry, 'hex'));
    const { challenge, bits } = await vss.challenge(ID, openHash);
    let nonce = 0n;
    while (!isWork(Buffer.from(challenge, 'base64'), nonce, bits)) nonce++;
    return { entry: base64(entry), challenge, nonce: nonce.toString(16).padStart(16, '0') };
  }

  async function send([kind, ...words]: string[]) {
    if (kind === 'chain') {
      await vss.appendChain(words[0], ID, { entry: base64(words[1]), document });
      document = undefined;
    } else if (kind === 'document') {
      document = words[0];
    } else if (kind === 'open') {
      await vss.deposit(ID, await paid(words[1]));
      opened.push({ id: words[0], entry: words[1] });
    } else if (kind === 'spare' || kind === 'unpublished') {
      return;
    } else if (kind === 'idle') {
      idle.push(words);
    } else if (kind === 'referent') {
      await vss.referentAppend(words[0], words[1], base64(words[2]));
    } else {
      const code = { locator: words[0], token: words[1] };
      codes.push(code);
      await vss.depositorAppend({ ...code, entry: base64(words[2]) });
    }
  }

  /** Receives the story up to a stage. */
  async function playTo(stage: string) {
    for (; story[next][0] !== 'stage'; next++) await send(story[next]);
    expect(story[next++][1]).toBe(stage);
  }

  const sees = async (account: string) =>
    (await vss.listDossiers(account, ID))
      .map((d) => opened.findIndex((o) => o.id === d.id))
      .sort((a, b) => a - b);

  beforeAll(async () => {
    process.env.VSS_WORK_SECRET = 'a-test-secret';
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    db = new DataSource({
      type: 'postgres',
      url: URL,
      synchronize: false,
      extra: { options: `-c search_path=${schema},public` },
    });
    await db.initialize();
    const migration = readFileSync(join(__dirname, '../migrations/222_vss_dossiers.sql'), 'utf8');
    await db.query(migration);
    await db.query(migration); // idempotent: a second run is a no-op
    const blobs = readFileSync(join(__dirname, '../migrations/233_vss_dossier_blobs.sql'), 'utf8');
    await db.query(blobs);
    await db.query(blobs);
    const life = readFileSync(join(__dirname, '../migrations/237_vss_dossier_life.sql'), 'utf8');
    await db.query(life);
    await db.query(life);
    vss = new VssService(
      db,
      {
        evalScript: async (script: string) => (script.includes('DECR') ? --filed : ++filed),
        get: async () => String(filed),
      } as never,
      activity as never
    );
  });

  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.VSS_WORK_SECRET;
    else process.env.VSS_WORK_SECRET = savedSecret;
    await db?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it('waits for the root the administrator named, then takes reports', async () => {
    const { id } = await vss.create('admin', { name: 'Test', root: 'root', demonstration: true });
    await db.query('UPDATE vss_dispositifs SET "id" = $1 WHERE "id" = $2', [ID, id]);
    expect(await vss.listOpen()).toEqual([]);
    expect(await vss.listMine('root')).toMatchObject([{ id: ID, opened: false }]);
    expect(await refusal(vss.open(ID))).toEqual([404, undefined]);

    const genesis = { entry: base64(story[1][2]) };
    expect(await refusal(vss.appendChain('ana', ID, genesis))).toEqual([400, 'not-as-created']);
    expect(await vss.listMine('admin')).toEqual([]);

    await playTo('filed');
    expect(await vss.listOpen()).toMatchObject([{ id: ID, name: 'Test' }]);
    const open = await vss.open(ID);
    expect(open.chain).toHaveLength(4);
    expect(open.document).toBe('{"questions":[]}');
  });

  it('neither lists nor serves a scheme of the classical format', async () => {
    const old = '08080808-0808-0808-0808-080808080808';
    const genesis = readFileSync(join(FIXTURES, 'vss-classical-genesis.hex'), 'utf8').trim();
    const { id } = await vss.create('admin', { name: 'Old', root: 'root', demonstration: true });
    await db.query('UPDATE vss_dispositifs SET "id" = $1 WHERE "id" = $2', [old, id]);
    await db.query(
      'INSERT INTO vss_chain_entries ("dispositifId", "seq", "entry") VALUES ($1, 0, $2)',
      [old, Buffer.from(genesis, 'hex')]
    );
    expect(await vss.listOpen()).toMatchObject([{ id: ID }]);
    expect(await vss.listMine('root')).toMatchObject([{ id: ID }]);
    takeLogged('warn', /of the classical format - not listed$/);
    expect(await refusal(vss.open(old))).toEqual([410, 'retired-scheme']);
    expect(await refusal(vss.appendChain('root', old, { entry: 'AAAA' }))).toEqual([
      410,
      'retired-scheme',
    ]);
    expect(await refusal(vss.listDossiers('root', old))).toEqual([410, 'retired-scheme']);
    await db.query('DELETE FROM vss_dispositifs WHERE "id" = $1', [old]);
  });

  it('shows each referent the dossiers they read, and no trace of another', async () => {
    expect(await sees('ana')).toEqual([0, 1]);
    expect(await sees('root')).toEqual([0, 1]);
    expect(await sees('bob')).toEqual([1]);
    for (const account of ['admin', 'nobody']) expect(await sees(account)).toEqual([]);
    const [quiet] = opened;
    expect(await refusal(vss.referentRead('bob', quiet.id))).toEqual([404, undefined]);
    expect(await refusal(vss.referentRead('bob', 'f'.repeat(64)))).toEqual([404, undefined]);
    expect(await refusal(vss.referentAppend('bob', quiet.id, 'AAAA'))).toEqual([404, undefined]);
    const read = await vss.referentRead('ana', quiet.id);
    expect(read).toEqual({
      dispositif: ID,
      entries: [base64(quiet.entry)],
      length: 1,
      // The weeks the server keeps are served beside the log: a dossier never closed has none.
      life: { closedWeek: null, destroyWeek: null, eraseDueWeek: null },
      filedRetentionYears: 5,
    });
  });

  it('names the account a report names to its readers alone, by the same refusal as the dossier', async () => {
    await db.query(
      `CREATE TABLE users ("id" varchar PRIMARY KEY, "displayName" text, "firstName" text, "lastName" text)`
    );
    await db.query(
      `INSERT INTO users VALUES ('signer', ' Sam ', 'Samuel', 'X'), ('plain', NULL, 'Pat', 'Y')`
    );
    const [quiet] = opened;
    expect(await vss.signerName('ana', quiet.id, 'signer')).toEqual({ name: 'Sam' });
    expect(await vss.signerName('ana', quiet.id, 'plain')).toEqual({ name: 'Pat Y' });
    expect(await vss.signerName('ana', quiet.id, 'gone')).toEqual({ name: null });
    // Not a reader: the dossier does not exist for them, and neither does the name.
    expect(await refusal(vss.signerName('bob', quiet.id, 'signer'))).toEqual([404, undefined]);
    await db.query('DROP TABLE users');
  });

  it('takes a report once, paid for, and as it was signed', async () => {
    const [quiet] = opened;
    const deposit = await paid(quiet.entry);
    expect(filed).toBe(2);
    await vss.deposit(ID, deposit); // the answer was lost: the same one again
    expect(await sees('root')).toEqual([0, 1]);

    const free = { ...deposit, nonce: '0'.repeat(16) };
    expect(await refusal(vss.deposit(ID, free))).toEqual([400, 'work']);
    const bent = `${quiet.entry.slice(0, -2)}${quiet.entry.endsWith('00') ? '01' : '00'}`;
    expect(await refusal(vss.deposit(ID, await paid(bent)))).toEqual([422, 'void:Signature']);
    // A refused report is not counted, or sixty forgeries would close the door to everybody.
    expect(filed).toBe(2);
  });

  it('keeps no key nobody needed', async () => {
    const [[account, dossier, entry]] = idle;
    expect(await refusal(vss.referentAppend(account, dossier, base64(entry)))).toEqual([
      400,
      'idle',
    ]);
    // Nor handed back as "lost": a restore is judged by the same room, never a way round it.
    expect(await refusal(vss.restoreDossier(account, dossier, [base64(entry)]))).toEqual([
      400,
      'idle',
    ]);
  });

  it('gives a form by its hash, and nothing under another', async () => {
    const hash = sha256(Buffer.from('{"questions":[]}'));
    expect(await vss.document(ID, hash)).toEqual({ content: '{"questions":[]}' });
    expect(await refusal(vss.document(ID, 'f'.repeat(64)))).toEqual([404, undefined]);
  });

  it('refuses a name no chain could sign', async () => {
    const dto = { name: '\u20ac'.repeat(100), root: 'root', demonstration: true };
    expect(await refusal(vss.create('admin', dto))).toEqual([400, 'name']);
  });

  it('lets in a newcomer by an admission, and answers a depositor by their code alone', async () => {
    await playTo('admitted');
    expect(await sees('cleo')).toEqual([1]);
    const [mine] = codes;
    const read = await vss.depositorRead(mine);
    expect(read.id).toBe(opened[0].id);
    expect(read.entries).toHaveLength(3);
    expect((await vss.depositorRead({ ...mine, from: 2 })).entries).toEqual(read.entries.slice(2));
    expect((await vss.depositorRead({ ...mine, from: 3 })).entries).toEqual([]);
    expect(read.length).toBe(3);
    const wrong = { ...mine, token: '0'.repeat(64) };
    expect(await refusal(vss.depositorRead(wrong))).toEqual([404, undefined]);

    // A referent may not write as the depositor, nor with a colleague's phone.
    const byAna = story.find(([kind, who]) => kind === 'referent' && who === 'ana')!;
    expect(await vss.referentAppend('ana', byAna[2], base64(byAna[3]))).toEqual({ length: 3 });
    const late = story.find(([kind, who]) => kind === 'referent' && who === 'root')!;
    expect(await refusal(vss.referentAppend('root', late[2], base64(late[3])))).toEqual([
      409,
      'chain-behind',
    ]);
  });

  it('shuts out an excluded referent and a departed one at once', async () => {
    await playTo('departed');
    expect(await sees('cleo')).toEqual([]);
    expect(await sees('ana')).toEqual([]);
    expect(await refusal(vss.referentRead('cleo', opened[1].id))).toEqual([404, undefined]);
    expect(await refusal(vss.referentRead('ana', opened[0].id))).toEqual([404, undefined]);
    expect(await vss.listMine('ana')).toEqual([]);
    expect(await sees('root')).toEqual([0, 1]);
  });

  it('refuses as stale no report that another attempt filed meanwhile', async () => {
    // The chain moved since this one was filed, and the first look came too early to see it.
    const looked = jest.spyOn(vss as unknown as { isFiled: () => Promise<boolean> }, 'isFiled');
    looked.mockResolvedValueOnce(false);
    await vss.deposit(ID, await paid(opened[0].entry));
    expect(looked).toHaveBeenCalledTimes(2);
    looked.mockRestore();
  });

  it('moves a dossier to its new code, and the old one opens nothing', async () => {
    await playTo('rotated');
    const [old, , latest] = codes.slice(1);
    expect(await refusal(vss.depositorRead(old))).toEqual([404, undefined]);
    const read = await vss.depositorRead(latest);
    expect(read.id).toBe(opened[1].id);
    expect(read.entries).toHaveLength(5);
  });

  it('keeps no time finer than a week', async () => {
    const columns: { data_type: string }[] = await db.query(
      `SELECT data_type FROM information_schema.columns
        WHERE table_schema = $1 AND table_name LIKE 'vss_dossier%'`,
      [schema]
    );
    expect(columns.length).toBeGreaterThan(8);
    expect(columns.filter((c) => c.data_type.startsWith('timestamp'))).toEqual([]);
    const weeks = await db.query('SELECT DISTINCT "week"::text FROM vss_dossier_entries');
    expect(weeks).toEqual([{ week: weekOf(new Date()) }]);
    expect(weekOf(new Date('2026-12-20T23:59:59Z'))).toBe('2026-12-14');
    expect(weekOf(new Date('2026-12-21T00:00:00Z'))).toBe('2026-12-21');
  });

  it('answers a long log in pages', async () => {
    const { id } = opened[1];
    const mine = codes[codes.length - 1];
    const { length } = await vss.depositorRead(mine);
    await db.query(
      `INSERT INTO vss_dossier_entries ("dossierId", "seq", "entry", "week")
       SELECT $1, n, decode(repeat('ab', 600000), 'hex'), '2026-12-14' FROM generate_series($2::int, $2::int + 2) n`,
      [Buffer.from(id, 'hex'), length]
    );
    const page = await vss.depositorRead({ ...mine, from: length });
    expect(page.entries).toHaveLength(2);
    expect(page.length).toBe(length + 3);
    const rest = await vss.depositorRead({ ...mine, from: length + 2 });
    expect(rest.entries).toHaveLength(1);
  });

  it('judges reports sent all at once one after the other', async () => {
    // The hour looks quiet to every one of them, and only the count they take tells the truth.
    const [, entry] = story.find(([kind]) => kind === 'spare')!;
    const deposit = await paid(entry);
    filed = 0;
    const racing = new VssService(
      db,
      {
        get: async () => '0',
        evalScript: async (script: string) => (script.includes('DECR') ? --filed : ++filed),
      } as never,
      activity as never
    );
    filed = 60;
    await expect(racing.deposit(ID, deposit)).rejects.toMatchObject({
      status: 409,
      response: { code: 'price-rose' },
    });
    // Its place is given back, and nothing was kept.
    expect(filed).toBe(60);
    filed = 59;
    await racing.deposit(ID, deposit);
    expect(filed).toBe(60);
  });

  it('refuses a report filed under a form the scheme never published, and keeps nothing', async () => {
    const [, entry] = story.find(([kind]) => kind === 'unpublished')!;
    const before = await db.query('SELECT count(*)::int AS n FROM vss_dossiers');
    filed = 0;
    expect(await refusal(vss.deposit(ID, await paid(entry)))).toEqual([400, 'form']);
    const after = await db.query('SELECT count(*)::int AS n FROM vss_dossiers');
    expect(after[0].n).toBe(before[0].n);
  });

  it('refuses a price paid before the flood', async () => {
    filed = 0;
    const cheap = await paid(opened[0].entry.replace(/..$/, 'ff'));
    filed = 90;
    await expect(vss.deposit(ID, cheap)).rejects.toMatchObject({
      status: 409,
      response: { code: 'price-rose' },
    });
  });

  it('stops at the hourly wall', async () => {
    // Not filed yet as far as the store knows: the same report under a changed signature. Paid in a
    // quiet hour: the wall answers before the price, and a price of the flood is a search of random
    // length that outlasted the test's minute in CI.
    filed = 0;
    const [quiet] = opened;
    const bent = `${quiet.entry.slice(0, -2)}${quiet.entry.endsWith('00') ? '01' : '00'}`;
    const deposit = await paid(bent);
    filed = 500;
    expect(await refusal(vss.deposit(ID, deposit))).toEqual([429, 'too-many']);
  });

  it('takes back from a referent what a restored server lost, and from nobody else', async () => {
    const toldBefore = told.length;
    const rows = async (table: string, key: string, id: unknown): Promise<string[]> =>
      (await db.query(`SELECT "entry" FROM ${table} WHERE "${key}" = $1 ORDER BY "seq"`, [id])).map(
        (r: { entry: Buffer }) => r.entry.toString('base64')
      );

    // The chain, as a backup older than its last two entries left it.
    const chain = await rows('vss_chain_entries', 'dispositifId', ID);
    const lostActs = chain.slice(-2);
    await db.query('DELETE FROM vss_chain_entries WHERE "dispositifId" = $1 AND "seq" >= $2', [
      ID,
      chain.length - 2,
    ]);
    expect(await refusal(vss.restoreChain('nobody', ID, lostActs))).toEqual([404, undefined]);
    expect(await rows('vss_chain_entries', 'dispositifId', ID)).toHaveLength(chain.length - 2);
    expect(await vss.restoreChain('root', ID, lostActs)).toEqual({ length: chain.length });
    takeLogged('warn', /^\[VSS\] chain of .*: 2 lost entries handed back$/);
    expect(await vss.restoreChain('root', ID, lostActs)).toEqual({ length: chain.length });
    expect(await rows('vss_chain_entries', 'dispositifId', ID)).toEqual(chain);

    // A dossier that lost its last entry: handed back by a referent who reads it. Not the second one,
    // which the paging test filled with bytes that are no entry.
    const rootReads = (await vss.listDossiers('root', ID)).map((d) => d.id);
    const target = opened.find((o, at) => at !== 1 && rootReads.includes(o.id));
    if (!target) throw new Error('root reads no clean dossier of the story');
    const other = opened.find((o) => o.id !== target.id)!;
    const id = Buffer.from(target.id, 'hex');
    const log = await rows('vss_dossier_entries', 'dossierId', id);
    await db.query('DELETE FROM vss_dossier_entries WHERE "dossierId" = $1 AND "seq" = $2', [
      id,
      log.length - 1,
    ]);
    const lost = log.slice(-1);
    const outsider = (
      await Promise.all(
        ['ana', 'bob', 'cleo', 'nobody'].map(async (a) => ({
          a,
          reads: (await vss.listDossiers(a, ID).catch(() => [])).some((d) => d.id === target.id),
        }))
      )
    ).find((x) => !x.reads)!.a;
    expect(await refusal(vss.restoreDossier(outsider, target.id, lost))).toEqual([404, undefined]);
    expect(await vss.restoreDossier('root', target.id, lost)).toEqual({ length: log.length });
    takeLogged('warn', /^\[VSS\] a dossier of .*: 1 lost entries handed back$/);
    expect(await rows('vss_dossier_entries', 'dossierId', id)).toEqual(log);
    // Another dossier's entry does not continue this log: refused, not kept.
    const stranger = [base64(other.entry)];
    expect(await refusal(vss.restoreDossier('root', target.id, stranger))).toEqual([
      409,
      'broken-chain',
    ]);
    // Handing back what a restore lost is no news to anybody: no push asked for.
    expect(told).toHaveLength(toldBefore);
    expect(await rows('vss_dossier_entries', 'dossierId', id)).toEqual(log);
  });

  it('tells the referents of an opening or a message, once each, and of nothing else (owner, 2026-12-19)', () => {
    // Whatever the story did - openings, messages, admissions, exclusions, keys, restores - only the
    // first two asked for a push, and each asked with accounts that are sorted and unique.
    expect(told.length).toBeGreaterThan(0);
    for (const accounts of told) {
      expect(accounts.length).toBeGreaterThan(0);
      expect(accounts).toEqual([...new Set(accounts)].sort());
      expect(accounts).not.toContain('admin');
    }
  });

  it('stops at the disk cap counting chunks stored, and two uploads never both take the last room', async () => {
    // Two dossiers of the story still open under their codes.
    const open: { code: { locator: string; token: string }; id: string }[] = [];
    for (const candidate of codes) {
      const read = await vss.depositorRead(candidate).catch(() => null);
      if (read && !open.some((o) => o.id === read.id)) open.push({ code: candidate, id: read.id });
    }
    if (open.length < 2) throw new Error('the story leaves fewer than two dossiers open');
    const [a, b] = open;
    const put = (code: (typeof open)[0]['code'], blob: string, count: number, index: number) =>
      vss.putBlobChunk({
        ...code,
        blob,
        count,
        index,
        data: Buffer.alloc(BLOB_CHUNK_STORED_BYTES, index + 1).toString('base64'),
      });
    // A first chunk reserves nothing: a 24-chunk file begun takes one chunk of the cap.
    await put(b.code, 'bb'.repeat(16), 24, 0);
    for (let index = 0; index < CAP_CHUNKS - 2; index++)
      await put(a.code, 'aa'.repeat(16), 8, index);
    // One chunk of room left, asked for at once from both dossiers: exactly one is kept.
    const raced = await Promise.allSettled([
      put(a.code, 'aa'.repeat(16), 8, CAP_CHUNKS - 2),
      put(b.code, 'bb'.repeat(16), 24, 1),
    ]);
    expect(raced.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const [lost] = raced.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect((lost.reason as HttpException).getResponse()).toEqual({ code: 'storage-full' });
    takeLogged('error', /attachments are at their disk cap$/);
    takeLogged('warn', /refused: storage-full$/);
    expect((await db.query('SELECT count(*)::int AS "n" FROM vss_dossier_blobs'))[0].n).toBe(
      CAP_CHUNKS
    );
    await db.query('DELETE FROM vss_dossier_blobs');
  });

  it('keeps the chunks of an attachment for its depositor and its readers, gone with the dossier', async () => {
    let code: { locator: string; token: string } | undefined;
    let dossier = '';
    const rootReads = (await vss.listDossiers('root', ID)).map((d) => d.id);
    for (const candidate of [...codes].reverse()) {
      const read = await vss.depositorRead(candidate).catch(() => null);
      if (read && rootReads.includes(read.id)) {
        code = candidate;
        dossier = read.id;
        break;
      }
    }
    if (!code) throw new Error('no code of the story opens a dossier root reads');
    const blob = 'ab'.repeat(16);
    const chunk = (fill: number) => ({
      ...code,
      blob,
      count: 2,
      index: 0,
      data: Buffer.alloc(BLOB_CHUNK_STORED_BYTES, fill).toString('base64'),
    });
    await vss.putBlobChunk(chunk(1));
    await vss.putBlobChunk(chunk(1)); // sent again: kept once
    expect(await refusal(vss.putBlobChunk(chunk(2)))).toEqual([400, 'taken']);
    expect(await refusal(vss.putBlobChunk({ ...chunk(1), count: 4 }))).toEqual([400, 'blob-size']);
    const held = [{ blob, count: 2, held: [0] }];
    expect(await vss.heldBlobs(code)).toEqual(held);
    expect(await vss.referentBlobs('root', dossier)).toEqual(held);
    expect((await vss.referentBlobChunk('root', dossier, blob, 0)).data).toBe(chunk(1).data);
    expect((await vss.depositorBlobChunk({ ...code, blob, index: 0 })).data).toBe(chunk(1).data);
    expect(await refusal(vss.referentBlobChunk('nobody', dossier, blob, 0))).toEqual([
      404,
      undefined,
    ]);
    expect(await refusal(vss.depositorBlobChunk({ ...code, blob, index: 1 }))).toEqual([
      404,
      undefined,
    ]);
    expect(await refusal(vss.heldBlobs({ ...code, token: '00'.repeat(32) }))).toEqual([
      404,
      undefined,
    ]);
    for (const other of ['1', '2', '3', '4']) {
      await vss.putBlobChunk({ ...chunk(1), blob: other.repeat(32) });
    }
    expect(await refusal(vss.putBlobChunk({ ...chunk(1), blob: 'cd'.repeat(16) }))).toEqual([
      400,
      'too-many-files',
    ]);
    await db.query('DELETE FROM vss_dossiers WHERE "id" = $1', [Buffer.from(dossier, 'hex')]);
    expect((await db.query('SELECT count(*)::int AS "n" FROM vss_dossier_blobs'))[0].n).toBe(0);
  });
});
