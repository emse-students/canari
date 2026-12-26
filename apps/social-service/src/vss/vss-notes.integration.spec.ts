/**
 * THE REFERENTS' NOTES AGAINST A REAL POSTGRESQL - migration 234 and the store.
 *
 * Rust wrote `vss-notes-story.txt` (`frontend/mls-core/src/vss/notes_vectors.rs`): a chain, a report,
 * notes, an exclusion and the new key it forces. This receives them in order and asks who reads what,
 * on the referents' routes alone: the depositor's routes serve no note.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like `vss.integration.spec.ts`:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- vss-notes.integration
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { sha256 } from './vss-codec';
import { isWork } from './vss-work';
import { VssService } from './vss.service';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const FIXTURES = join(__dirname, '../../../../frontend/mls-core/tests/fixtures');
const story = readFileSync(join(FIXTURES, 'vss-notes-story.txt'), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((line) => line.split(' '));
const ID = '07070707-0707-0707-0707-070707070707';
const base64 = (hex: string) => Buffer.from(hex, 'hex').toString('base64');
const lines = (kind: string) => story.filter(([k]) => k === kind);

maybe('the referents notes against PostgreSQL (migration 234)', () => {
  const schema = `vss_notes_it_${Math.random().toString(36).slice(2, 10)}`;
  const savedSecret = process.env.VSS_WORK_SECRET;
  let admin: Client;
  let db: DataSource;
  let vss: VssService;
  let filed = 0;
  const [[, dossier, opening]] = lines('open');

  /** The HTTP status and code of a refusal; one with a code is logged, by that code. */
  async function refusal(run: Promise<unknown>): Promise<[number, string | undefined]> {
    try {
      await run;
    } catch (e) {
      if (!(e instanceof HttpException)) throw e;
      const { code } = e.getResponse() as { code?: string };
      if (e.getStatus() === 409) takeLogged('warn', /^\[VSS\] .* starts again: /);
      else if (code) takeLogged('warn', new RegExp(`^\\[VSS\\] .*refused: ${code}$`));
      return [e.getStatus(), code];
    }
    throw new Error('it was accepted');
  }

  const noteRows = async (): Promise<string[]> =>
    (
      await db.query(
        'SELECT "entry" FROM vss_dossier_notes WHERE "dossierId" = $1 ORDER BY "seq"',
        [Buffer.from(dossier, 'hex')]
      )
    ).map((r: { entry: Buffer }) => r.entry.toString('base64'));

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
    for (const file of [
      '222_vss_dossiers.sql',
      '234_vss_dossier_notes.sql',
      '237_vss_dossier_life.sql',
    ]) {
      const migration = readFileSync(join(__dirname, '../migrations', file), 'utf8');
      await db.query(migration);
      await db.query(migration); // idempotent: a second run is a no-op
    }
    vss = new VssService(
      db,
      {
        evalScript: async (script: string) => (script.includes('DECR') ? --filed : ++filed),
        get: async () => String(filed),
      } as never,
      // The push of an opening is the main suite's to check; here it is only not run.
      { tell: async () => undefined } as never
    );
    const { id } = await vss.create('admin', { name: 'Test', root: 'root', demonstration: true });
    await db.query('UPDATE vss_dispositifs SET "id" = $1 WHERE "id" = $2', [ID, id]);
    // The story publishes the form the report is filed under: a `document` line goes with the next entry.
    let document: string | undefined;
    for (const [kind, account, entry] of story.filter(([k]) => k === 'chain' || k === 'document')) {
      if (kind === 'document') {
        document = account;
        continue;
      }
      await vss.appendChain(account, ID, { entry: base64(entry), document });
      document = undefined;
    }
    const { challenge, bits } = await vss.challenge(ID, sha256(Buffer.from(opening, 'hex')));
    let nonce = 0n;
    while (!isWork(Buffer.from(challenge, 'base64'), nonce, bits)) nonce++;
    await vss.deposit(ID, {
      entry: base64(opening),
      challenge,
      nonce: nonce.toString(16).padStart(16, '0'),
    });
  });

  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.VSS_WORK_SECRET;
    else process.env.VSS_WORK_SECRET = savedSecret;
    await db?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it('keeps the notes the referents write, once, and serves them to the referents alone', async () => {
    const [[, ana, opened]] = lines('note');
    expect(await vss.notesRead('root', dossier)).toEqual({ entries: [], length: 0 });
    expect(await refusal(vss.notesAppend('root', dossier, base64(opened)))).toEqual([
      400,
      'not-your-device',
    ]);
    expect(await vss.notesAppend(ana, dossier, base64(opened))).toEqual({ length: 1 });
    expect(await vss.notesAppend(ana, dossier, base64(opened))).toEqual({ length: 1 });
    expect(await vss.notesRead('bob', dossier)).toEqual({ entries: [base64(opened)], length: 1 });
    expect(await refusal(vss.notesRead('nobody', dossier))).toEqual([404, undefined]);
    // The notes are not the dossier's log: its own route serves only the report.
    expect((await vss.referentRead('root', dossier)).length).toBe(1);
  });

  it('refuses after an exclusion a note sealed before it, and takes the new key', async () => {
    const [[, locator, token, exclusion]] = lines('depositor');
    await vss.depositorAppend({ locator, token, entry: base64(exclusion) });
    const [[, , stale]] = lines('stale');
    expect(await refusal(vss.notesAppend('root', dossier, base64(stale)))).toEqual([
      409,
      'broken-chain',
    ]);
    // THE RESIDUAL A RESTORE LEAVES (vss-notes, "A restore and freshness"): a hand-back is judged
    // without the freshness of now, since a lost note quotes the heads of its own time - so until the
    // next note lands, the same stale note handed back by a reader is kept. Pinned, then undone.
    const before = (await noteRows()).length;
    expect(await vss.restoreNotes('root', dossier, [base64(stale)])).toEqual({
      length: before + 1,
    });
    takeLogged('warn', /^\[VSS\] notes of .*: 1 lost entries handed back$/);
    await db.query('DELETE FROM vss_dossier_notes WHERE "dossierId" = $1 AND "seq" = $2', [
      Buffer.from(dossier, 'hex'),
      before,
    ]);
    // Excluded from the dossier, ana reads its notes no more.
    expect(await refusal(vss.notesRead('ana', dossier))).toEqual([404, undefined]);
    for (const [, account, entry] of lines('note').slice(1)) {
      await vss.notesAppend(account, dossier, base64(entry));
    }
    expect(await noteRows()).toEqual(lines('note').map(([, , entry]) => base64(entry)));
  });

  it('takes back from a referent the notes a restored server lost', async () => {
    const kept = await noteRows();
    await db.query('DELETE FROM vss_dossier_notes WHERE "dossierId" = $1 AND "seq" = $2', [
      Buffer.from(dossier, 'hex'),
      kept.length - 1,
    ]);
    const lost = kept.slice(-1);
    expect(await refusal(vss.restoreNotes('ana', dossier, lost))).toEqual([404, undefined]);
    expect(await vss.restoreNotes('root', dossier, lost)).toEqual({ length: kept.length });
    takeLogged('warn', /^\[VSS\] notes of .*: 1 lost entries handed back$/);
    expect(await vss.restoreNotes('root', dossier, lost)).toEqual({ length: kept.length });
    expect(await noteRows()).toEqual(kept);
  });

  it('goes with its dossier', async () => {
    await db.query('DELETE FROM vss_dossier_entries WHERE "dossierId" = $1', [
      Buffer.from(dossier, 'hex'),
    ]);
    await db.query('DELETE FROM vss_dossiers WHERE "id" = $1', [Buffer.from(dossier, 'hex')]);
    expect(await noteRows()).toEqual([]);
  });
});
