/**
 * THE LIFE OF A DOSSIER AGAINST A REAL POSTGRESQL - migration 237, the columns the server acts on, the
 * sweep that deletes by them and the one reminder.
 *
 * The first half receives the bytes real apps would send (`vss-life-story.txt`, written by Rust: only
 * entries that stand) and reads, after each, what the server keeps. The second half seeds rows in the
 * states the sweep must and must not delete, and PROVOKES it: a dossier outside the allowlist is
 * never deleted, one cancelled between the read and the delete survives, a failing dossier does not
 * stop the others, and the reminder fires once.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- vss-life.integration
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { PostgresQueryRunner } from 'typeorm/driver/postgres/PostgresQueryRunner';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { sha256 } from './vss-codec';
import { SWEEP_BATCH, VssLifeService } from './vss-life.service';
import { VssChain } from './vss-chain';
import { destroyWeek, eraseDueWeek } from './vss-life';
import { isWork } from './vss-work';
import { VssService, weekOf } from './vss.service';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const FIXTURES = join(__dirname, '../../../../frontend/mls-core/tests/fixtures');
const story = readFileSync(join(FIXTURES, 'vss-life-story.txt'), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((line) => line.split(' '));
const ID = '07070707-0707-0707-0707-070707070707';
const base64 = (hex: string) => Buffer.from(hex, 'hex').toString('base64');
const MIGRATIONS = [
  '222_vss_dossiers.sql',
  '233_vss_dossier_blobs.sql',
  '234_vss_dossier_notes.sql',
  '237_vss_dossier_life.sql',
  '239_vss_dossier_state_check.sql',
];

/** A Monday `weeks` weeks from the current one. */
function weeksFrom(weeks: number): string {
  const day = new Date(`${weekOf(new Date())}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 7 * weeks);
  return day.toISOString().slice(0, 10);
}
const noon = (week: string) => new Date(`${week}T12:00:00Z`);

type Run = () => Promise<unknown>;
/**
 * Watches every statement the database is sent, from the pool or from a transaction alike (the sweep
 * deletes inside one), and lets `handler` run code after it or fail it. Restored by `jest.restoreAllMocks`.
 */
function spySql(
  handler: (sql: string, params: unknown[] | undefined, run: Run) => Promise<unknown>
) {
  const original = Reflect.get(
    PostgresQueryRunner.prototype,
    'query'
  ) as PostgresQueryRunner['query'];
  jest.spyOn(PostgresQueryRunner.prototype, 'query').mockImplementation(function (
    this: PostgresQueryRunner,
    sql: string,
    params?: unknown[] | object
  ) {
    const list = params as unknown[] | undefined;
    return handler(sql, list, () => original.call(this, sql, list)) as never;
  });
}

maybe('the life of a dossier against PostgreSQL (migration 237)', () => {
  const schema = `vss_life_it_${Math.random().toString(36).slice(2, 10)}`;
  const savedSecret = process.env.VSS_WORK_SECRET;
  let admin: Client;
  let db: DataSource;
  let vss: VssService;
  let filed = 0;
  /** Every call the neutral push was asked for. */
  const told: string[][] = [];
  const activity = {
    tell: async (accounts: string[]) => {
      told.push(accounts);
    },
  };
  let life: VssLifeService;
  let dossier = '';

  const columns = async (id = dossier) => {
    const [row] = await db.query(
      `SELECT "state", "retentionYears", "closedWeek"::text AS "closedWeek", "destroyWeek"::text AS "destroyWeek",
              "eraseDueWeek"::text AS "eraseDueWeek", "reminded", "held", "filedRetentionYears",
              "filedEraseDelayDays" FROM vss_dossiers WHERE "id" = $1`,
      [Buffer.from(id, 'hex')]
    );
    return row;
  };
  /** What a device is told to forget: the ids, and the references its confirmation carries back. */
  const forgetList = async (account: string, device: string, after = '') => {
    const { destroyed } = await vss.listDestroyed(account, ID, device, after);
    return { ids: destroyed.map((d) => d.id), refs: destroyed };
  };
  const exists = async (id: string) =>
    (await db.query('SELECT 1 FROM vss_dossiers WHERE "id" = $1', [Buffer.from(id, 'hex')]))
      .length > 0;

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
    for (const file of MIGRATIONS) {
      const sql = readFileSync(join(__dirname, '../migrations', file), 'utf8');
      await db.query(sql);
      await db.query(sql); // idempotent: a second run is a no-op
    }
    vss = new VssService(
      db,
      {
        evalScript: async (script: string) => (script.includes('DECR') ? --filed : ++filed),
        get: async () => String(filed),
      } as never,
      activity as never
    );
    life = new VssLifeService(db, activity as never);
  });

  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.VSS_WORK_SECRET;
    else process.env.VSS_WORK_SECRET = savedSecret;
    await db?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it('keeps, after each entry of a whole life, the weeks the server acts on', async () => {
    const { id } = await vss.create('admin', { name: 'Test', root: 'root', demonstration: true });
    await db.query('UPDATE vss_dispositifs SET "id" = $1 WHERE "id" = $2', [ID, id]);
    let document: string | undefined;
    const week = weekOf(new Date());
    const refusals: unknown[] = [];
    const badForms: unknown[] = [];
    const filedRows: unknown[] = [];
    const heldAfter: unknown[] = [];
    const heldAfterReferent: unknown[] = [];
    const revocationsLeft: unknown[] = [];
    const checks: { words: string[]; row: Awaited<ReturnType<typeof columns>> }[] = [];
    for (const [kind, ...words] of story) {
      if (kind === 'chain') {
        await vss.appendChain(words[0], ID, { entry: base64(words[1]), document });
        document = undefined;
      } else if (kind === 'document') {
        document = words.join(' ');
      } else if (kind === 'open') {
        const openHash = sha256(Buffer.from(words[1], 'hex'));
        const { challenge, bits } = await vss.challenge(ID, openHash);
        let nonce = 0n;
        while (!isWork(Buffer.from(challenge, 'base64'), nonce, bits)) nonce++;
        await vss.deposit(ID, {
          entry: base64(words[1]),
          challenge,
          nonce: nonce.toString(16).padStart(16, '0'),
        });
        dossier = words[0];
        // The numbers of the form it was filed under are on the row from the deposit...
        filedRows.push(await columns());
        // ...so the depositor's gestures never read a document: the form is GONE from here on, and
        // every erase, withdrawal and closure below still works, by the row.
        await db.query('DELETE FROM vss_documents WHERE "dispositifId" = $1', [ID]);
      } else if (kind === 'referent') {
        // A referent writing never ends a hold: only the depositor's entry settles what a restore lost.
        await db.query('UPDATE vss_dossiers SET "held" = true WHERE "id" = $1', [
          Buffer.from(dossier, 'hex'),
        ]);
        if (revocationsLeft.length === 0) {
          const [reader] = await db.query(
            'SELECT "device" FROM vss_dossier_readers WHERE "dossierId" = $1 LIMIT 1',
            [Buffer.from(dossier, 'hex')]
          );
          await db.query(
            'INSERT INTO vss_dossier_revocations ("dossierId", "dispositifId", "device", "generation") VALUES ($1, $2, $3, 1)',
            [Buffer.from(dossier, 'hex'), ID, reader.device]
          );
        }
        await vss.referentAppend(words[0], dossier, base64(words[1]));
        heldAfterReferent.push((await columns()).held);
        // A device that is a reader again loses the notice that it was removed: the first entry kept
        // writes the readers, and the notice planted here for a device that reads is gone with it.
        if (revocationsLeft.length === 0) {
          revocationsLeft.push(
            (
              await db.query('SELECT 1 FROM vss_dossier_revocations WHERE "dossierId" = $1', [
                Buffer.from(dossier, 'hex'),
              ])
            ).length
          );
        }
      } else if (kind === 'short-close') {
        // A closure shorter than the retention of the form it was filed under: refused, and kept nowhere.
        refusals.push(
          await vss.referentAppend(words[0], dossier, base64(words[1])).then(
            () => null,
            (e: unknown) => e
          )
        );
        takeLogged('warn', '[VSS] refused: retention');
        // The hand-back route runs the same judge: it is no way round the lower bound.
        refusals.push(
          await vss.restoreDossier(words[0], dossier, [base64(words[1])]).then(
            () => null,
            (e: unknown) => e
          )
        );
        takeLogged('warn', '[VSS] refused: retention');
      } else if (kind === 'bad-form') {
        // A form whose numbers cannot be read is refused where it is published, so it can never veto
        // a depositor's erase or withdrawal later.
        badForms.push(
          await vss
            .appendChain(words[0], ID, {
              entry: base64(words[1]),
              document: words.slice(2).join(' '),
            })
            .then(
              () => null,
              (e: unknown) => e
            )
        );
        takeLogged('error', '[VSS] a form was refused at publication: out-of-range');
        takeLogged('warn', '[VSS] refused: form-numbers');
      } else if (kind === 'depositor') {
        // A restore held the dossier: the depositor writing again ends the hold.
        await db.query('UPDATE vss_dossiers SET "held" = true WHERE "id" = $1', [
          Buffer.from(dossier, 'hex'),
        ]);
        await vss.depositorAppend({
          locator: words[0],
          token: words[1],
          entry: base64(words[2]),
        });
        heldAfter.push((await columns()).held);
      } else if (kind === 'expect') {
        checks.push({ words, row: await columns() });
      }
    }
    // The same refusal on the append route and on the restore route.
    const retention = expect.objectContaining({ response: { code: 'retention' } });
    expect(refusals).toEqual([retention, retention]);
    expect(badForms).toEqual([expect.objectContaining({ response: { code: 'form-numbers' } })]);
    expect(filedRows).toEqual([
      expect.objectContaining({ filedRetentionYears: 6, filedEraseDelayDays: 21 }),
    ]);
    expect(revocationsLeft).toEqual([0]);
    expect(heldAfterReferent.length).toBeGreaterThan(0);
    expect(heldAfterReferent.every((held) => held === true)).toBe(true);
    await db.query('UPDATE vss_dossiers SET "held" = false WHERE "id" = $1', [
      Buffer.from(dossier, 'hex'),
    ]);
    expect(heldAfter.length).toBeGreaterThan(0);
    expect(heldAfter.every((held) => held === false)).toBe(true);
    expect(checks).toHaveLength(11);
    for (const { words, row } of checks) {
      const [state, years, erase, destroy] = words;
      const closed = state === 'closed';
      expect(row.state).toBe(state);
      // The core knows no years for a withdrawn dossier (the fixture says '-'): the server's are the filed form's.
      expect(row.retentionYears === null ? '-' : String(row.retentionYears)).toBe(
        state === 'withdrawn' ? '6' : years
      );
      expect(row.closedWeek).toBe(closed ? week : null);
      // The retention of a withdrawn dossier runs from the WITHDRAWAL, by the numbers of the form it was
      // filed under (6 years), although the scheme republished another form (1 year) after the filing.
      // A closed one follows the years of its closure or of the last extension.
      const withdrawn = state === 'withdrawn';
      expect(row.destroyWeek === null ? '-' : 'set').toBe(withdrawn ? 'set' : destroy);
      expect(row.destroyWeek).toBe(
        withdrawn ? destroyWeek(week, 6) : closed ? destroyWeek(week, Number(years)) : null
      );
      // The delay is the one of the form the dossier was FILED under (21 days), never a default and
      // never the one the scheme published since (1 day).
      expect(row.eraseDueWeek).toBe(erase === 'set' ? eraseDueWeek(week, 21) : null);
      expect(row.reminded).toBe(false);
    }
  });

  it('holds a dossier only when a restore handed back an erase entry, never for a referent entry', async () => {
    const id = Buffer.from(dossier, 'hex');
    const lost = await db.query(
      'SELECT "seq", "entry" FROM vss_dossier_entries WHERE "dossierId" = $1 ORDER BY "seq" DESC LIMIT 2',
      [id]
    );
    const [erase, exported] = lost; // the depositor's erase-request, and a referent's export record before it
    await db.query('DELETE FROM vss_dossier_entries WHERE "dossierId" = $1 AND "seq" >= $2', [
      id,
      exported.seq,
    ]);
    expect((await columns()).held).toBe(false);
    // A backup restore lost both; a referent's phone still holds them. The referent's own entry holds nothing.
    await vss.restoreDossier('root', dossier, [exported.entry.toString('base64')]);
    takeLogged('warn', /^\[VSS\] a dossier of .*: 1 lost entries handed back$/);
    expect((await columns()).held).toBe(false);
    // The depositor's erase-request may have outlived a lost cancel: its erase waits for the depositor.
    await vss.restoreDossier('root', dossier, [erase.entry.toString('base64')]);
    takeLogged('warn', /^\[VSS\] a dossier of .*: 1 lost entries handed back$/);
    expect((await columns()).held).toBe(true);
    // Nothing handed back, nothing held: a hand-back that adds nothing leaves the flag as it was.
    await db.query('UPDATE vss_dossiers SET "held" = false WHERE "id" = $1', [id]);
    await vss.restoreDossier('root', dossier, [erase.entry.toString('base64')]);
    expect((await columns()).held).toBe(false);
  });

  it('serves the weeks with the log, and the state in the list', async () => {
    const { life: weeks } = await vss.referentRead('root', dossier);
    expect(weeks).toEqual({
      closedWeek: null,
      destroyWeek: destroyWeek(weekOf(new Date()), 6),
      eraseDueWeek: eraseDueWeek(weekOf(new Date()), 21),
    });
    expect(await vss.listDossiers('root', ID)).toMatchObject([{ id: dossier, state: 'withdrawn' }]);
  });

  it('tells a device the depositor removed to forget the dossier, and the sweep then needs nothing from it', async () => {
    const devices = await devicesByAccount();
    const ana = devices.get('ana')!;
    const root = devices.get('root')!;
    const readersOf = async () =>
      (
        await db.query('SELECT "device" FROM vss_dossier_readers WHERE "dossierId" = $1', [
          Buffer.from(dossier, 'hex'),
        ])
      ).map((r: { device: Buffer }) => r.device.toString('hex'));
    expect(await readersOf()).toContain(ana);
    // A reader the chain no longer holds in post: it will never ask, so it is dropped with no notice.
    const departed = Buffer.alloc(32, 7);
    await db.query('INSERT INTO vss_dossier_readers ("dossierId", "device") VALUES ($1, $2)', [
      Buffer.from(dossier, 'hex'),
      departed,
    ]);
    const [, , locator, token, entry] = story.find(([kind]) => kind === 'exclude')!;
    await vss.depositorAppend({ locator, token, entry: base64(entry) });
    expect(await readersOf()).not.toContain(ana);
    expect(await readersOf()).not.toContain(departed.toString('hex'));
    const notices = await db.query('SELECT "device" FROM vss_dossier_revocations');
    expect(notices).toEqual([{ device: Buffer.from(ana, 'hex') }]);
    // A read says nothing (no oracle); the device's forget list names the dossier, the others' do not.
    await expect(vss.referentRead('ana', dossier)).rejects.toMatchObject({ status: 404 });
    const listed = await forgetList('ana', ana);
    expect(listed.ids).toEqual([dossier]);
    expect((await forgetList('root', root)).ids).toEqual([]);
    expect(await vss.ackDestroyed('ana', ID, ana, listed.refs)).toEqual({ confirmed: [dossier] });
    expect(await db.query('SELECT 1 FROM vss_dossier_revocations')).toEqual([]);
    expect((await forgetList('ana', ana)).ids).toEqual([]);
  });

  it('keeps a dossier whose erase is not due yet, then erases it with everything it owns', async () => {
    const due = (await columns()).eraseDueWeek as string;
    expect(await life.sweepOnce(noon(weeksFrom(0)))).toEqual({ erased: 0, reminded: 0 });
    expect(await exists(dossier)).toBe(true);
    const before = weeksFrom(0) < due ? due : weeksFrom(0);
    const day = new Date(noon(before).getTime() - 7 * 86_400_000);
    expect(await life.sweepOnce(day)).toMatchObject({ erased: 0 });
    expect(await exists(dossier)).toBe(true);
    const readers: { device: Buffer }[] = await db.query(
      'SELECT "device" FROM vss_dossier_readers WHERE "dossierId" = $1 ORDER BY "device"',
      [Buffer.from(dossier, 'hex')]
    );
    expect(readers.length).toBeGreaterThan(0);
    expect(await life.sweepOnce(noon(due))).toMatchObject({ erased: 1 });
    expect(await exists(dossier)).toBe(false);
    // The tombstone is written by the same statement as the delete: the id and a week, and one row per
    // reader device that has not yet confirmed. No content.
    const tombs = await db.query(
      'SELECT "dossierId", "week"::text AS "week" FROM vss_dossier_tombstones'
    );
    expect(tombs).toEqual([{ dossierId: Buffer.from(dossier, 'hex'), week: weekOf(noon(due)) }]);
    const owed: { device: Buffer }[] = await db.query(
      'SELECT "device" FROM vss_dossier_tombstone_devices ORDER BY "device"'
    );
    expect(owed.map((r) => r.device.toString('hex'))).toEqual(
      readers.map((r) => r.device.toString('hex'))
    );
    await db.query('DELETE FROM vss_dossier_tombstones');
    const rows = await db.query(
      `SELECT (SELECT count(*) FROM vss_dossier_entries) AS e, (SELECT count(*) FROM vss_dossier_readers) AS r`
    );
    expect([Number(rows[0].e), Number(rows[0].r)]).toEqual([0, 0]);
    // The same run again finds nothing: idempotent from state.
    expect(await life.sweepOnce(noon(due))).toEqual({ erased: 0, reminded: 0 });
  });

  /** The accounts of the scheme's chain with a device in post, and one device of each. */
  async function devicesByAccount(): Promise<Map<string, string>> {
    const chain = VssChain.stored(
      ID.replaceAll('-', ''),
      (
        await db.query(
          'SELECT "entry" FROM vss_chain_entries WHERE "dispositifId" = $1 ORDER BY "seq"',
          [ID]
        )
      ).map((r: { entry: Buffer }) => r.entry)
    );
    const found = new Map<string, string>();
    for (const account of ['root', 'ana', 'bob', 'cleo']) {
      const [device] = chain.devicesOf(account);
      if (device) found.set(account, device);
    }
    return found;
  }

  it('keeps the opaque id of a destroyed dossier only until every reader device confirmed it', async () => {
    const devices = await devicesByAccount();
    const [[first, one], [second, two]] = [...devices.entries()];
    const gone = await seed(50, { state: 'taken', eraseDueWeek: weeksFrom(-1) });
    for (const device of [one, two]) {
      await db.query('INSERT INTO vss_dossier_readers ("dossierId", "device") VALUES ($1, $2)', [
        Buffer.from(gone, 'hex'),
        Buffer.from(device, 'hex'),
      ]);
    }
    expect(await life.sweepOnce()).toMatchObject({ erased: 1 });
    const tombstones = async () => (await db.query('SELECT 1 FROM vss_dossier_tombstones')).length;
    expect(await tombstones()).toBe(1);
    // Each device is told, by an answer, of the dossiers it has not yet confirmed.
    const toOne = await forgetList(first, one);
    expect(toOne.ids).toEqual([gone]);
    expect((await forgetList(second, two)).ids).toEqual([gone]);
    // A read of it answers 410 to a device that owes the confirmation, and 404 to anybody else.
    await expect(vss.referentRead(first, gone)).rejects.toMatchObject({
      status: 410,
      response: { code: 'destroyed' },
    });
    await expect(vss.referentRead('nobody', gone)).rejects.toMatchObject({ status: 404 });
    // An ack for another account's device is refused, and changes nothing.
    await expect(vss.ackDestroyed(first, ID, two, toOne.refs)).rejects.toMatchObject({
      response: { code: 'not-your-device' },
    });
    takeLogged('warn', '[VSS] refused: not-your-device');
    const toTwo = await forgetList(second, two);
    expect(toTwo.ids).toEqual([gone]);
    // One ack: the tombstone survives, for the other device.
    expect(await vss.ackDestroyed(first, ID, one, toOne.refs)).toEqual({ confirmed: [gone] });
    expect(await tombstones()).toBe(1);
    expect((await forgetList(first, one)).ids).toEqual([]);
    expect((await forgetList(second, two)).ids).toEqual([gone]);
    // The last ack deletes it, and an ack retried after that confirms nothing (nothing left to drop).
    expect(await vss.ackDestroyed(second, ID, two, toTwo.refs)).toEqual({ confirmed: [gone] });
    expect(await tombstones()).toBe(0);
    await expect(vss.ackDestroyed(second, ID, two, toTwo.refs)).resolves.toEqual({ confirmed: [] });
    await expect(vss.referentRead(first, gone)).rejects.toMatchObject({ status: 404 });
  });

  it('lists and confirms 300 pending ids a page at a time, and nothing is left', async () => {
    const [[first, one]] = [...(await devicesByAccount()).entries()];
    const device = Buffer.from(one, 'hex');
    const id = (n: number) => {
      const out = Buffer.alloc(32);
      out.writeUInt16BE(n, 30);
      return out;
    };
    for (let n = 1; n <= 300; n++) {
      await db.query(
        'INSERT INTO vss_dossier_tombstones ("dossierId", "dispositifId", "week") VALUES ($1, $2, $3)',
        [id(n), ID, weeksFrom(0)]
      );
      await db.query(
        'INSERT INTO vss_dossier_tombstone_devices ("dossierId", "device", "generation") VALUES ($1, $2, 1)',
        [id(n), device]
      );
    }
    let after = '';
    const pages: number[] = [];
    for (;;) {
      const { ids, refs } = await forgetList(first, one, after);
      if (ids.length === 0) break;
      pages.push(ids.length);
      await vss.ackDestroyed(first, ID, one, refs);
      after = ids[ids.length - 1];
    }
    expect(pages).toEqual([256, 44]);
    expect(await db.query('SELECT 1 FROM vss_dossier_tombstones')).toEqual([]);
    expect(await db.query('SELECT 1 FROM vss_dossier_tombstone_devices')).toEqual([]);
  });

  /** A notice written the way `keep` writes one: stamped with the transaction that wrote it. */
  const notice = (device: Buffer, id: Buffer) =>
    db.query(
      `INSERT INTO vss_dossier_revocations ("dossierId", "dispositifId", "device", "generation")
       VALUES ($1, $2, $3, nextval('vss_forget_generation'))`,
      [id, ID, device]
    );

  it('binds a confirmation to the notice it was listed under: a notice written after the list survives it', async () => {
    const [[account, device]] = [...(await devicesByAccount()).entries()];
    const d = Buffer.from(device, 'hex');
    const id = Buffer.alloc(32, 0x42);
    await notice(d, id);
    const stale = await forgetList(account, device);
    expect(stale.ids).toEqual([id.toString('hex')]);
    // Re-added as a reader (the notice goes), then excluded again (a NEWER notice): the stale
    // confirmation must not delete it, and the phone is told again.
    await db.query('DELETE FROM vss_dossier_revocations WHERE "dossierId" = $1', [id]);
    await notice(d, id);
    expect(await vss.ackDestroyed(account, ID, device, stale.refs)).toEqual({ confirmed: [] });
    expect(await db.query('SELECT 1 FROM vss_dossier_revocations')).toHaveLength(1);
    const again = await forgetList(account, device);
    expect(again.ids).toEqual([id.toString('hex')]);
    expect(Number(again.refs[0].generation)).toBeGreaterThan(Number(stale.refs[0].generation));
    expect(await vss.ackDestroyed(account, ID, device, again.refs)).toEqual({
      confirmed: [id.toString('hex')],
    });
    expect(await db.query('SELECT 1 FROM vss_dossier_revocations')).toEqual([]);
  });

  it('says whether THIS device reads a dossier, for that device only: 200, 410 destroyed, 404, and a refusal for another account', async () => {
    const devices = await devicesByAccount();
    const ana = devices.get('ana')!;
    const root = devices.get('root')!;
    const open = await seed(60, { state: 'taken' });
    await db.query('INSERT INTO vss_dossier_readers ("dossierId", "device") VALUES ($1, $2)', [
      Buffer.from(open, 'hex'),
      Buffer.from(ana, 'hex'),
    ]);
    // Reads for ana's device only: root's device is no reader of it, whatever the account's other devices do.
    await expect(vss.readerProbe('ana', ID, open as never, ana as never)).resolves.toEqual({});
    await expect(vss.readerProbe('root', ID, open as never, root as never)).rejects.toMatchObject({
      status: 404,
    });
    // A destroyed one the device still owes the confirmation of.
    const gone = Buffer.alloc(32, 0x44);
    await db.query(
      'INSERT INTO vss_dossier_tombstones ("dossierId", "dispositifId", "week") VALUES ($1, $2, $3)',
      [gone, ID, weeksFrom(0)]
    );
    await db.query(
      'INSERT INTO vss_dossier_tombstone_devices ("dossierId", "device", "generation") VALUES ($1, $2, 1)',
      [gone, Buffer.from(ana, 'hex')]
    );
    await expect(
      vss.readerProbe('ana', ID, gone.toString('hex') as never, ana as never)
    ).rejects.toMatchObject({ status: 410, response: { code: 'destroyed' } });
    // Unknown dossier, or the device is no reader: 404.
    await expect(
      vss.readerProbe('ana', ID, Buffer.alloc(32, 0x45).toString('hex') as never, ana as never)
    ).rejects.toMatchObject({ status: 404 });
    // Another account's device is refused, like the ack: nothing is learned about it.
    await expect(vss.readerProbe('root', ID, open as never, ana as never)).rejects.toMatchObject({
      response: { code: 'not-your-device' },
    });
    takeLogged('warn', '[VSS] refused: not-your-device');
    await db.query('DELETE FROM vss_dossier_tombstones');
    await db.query('DELETE FROM vss_dossiers WHERE "id" = $1', [Buffer.from(open, 'hex')]);
  });

  it('confirms nothing for a dossier re-added after the list, so the phone keeps it', async () => {
    const [[account, device]] = [...(await devicesByAccount()).entries()];
    const id = Buffer.alloc(32, 0x43);
    await notice(Buffer.from(device, 'hex'), id);
    const listed = await forgetList(account, device);
    await db.query('DELETE FROM vss_dossier_revocations WHERE "dossierId" = $1', [id]);
    expect(await vss.ackDestroyed(account, ID, device, listed.refs)).toEqual({ confirmed: [] });
    expect((await forgetList(account, device)).ids).toEqual([]);
  });

  it('keeps a revocation after the dossier itself was destroyed: the notice does not depend on it', async () => {
    const devices = await devicesByAccount();
    const ana = Buffer.from(devices.get('ana')!, 'hex');
    const gone = await seed(52, { state: 'taken', eraseDueWeek: weeksFrom(-1) });
    await db.query(
      'INSERT INTO vss_dossier_revocations ("dossierId", "dispositifId", "device", "generation") VALUES ($1, $2, $3, 1)',
      [Buffer.from(gone, 'hex'), ID, ana]
    );
    // Readers: ana's device, and one the chain does not hold in post. Only the first is owed anything.
    const departed = Buffer.alloc(32, 5);
    for (const device of [ana, departed]) {
      await db.query('INSERT INTO vss_dossier_readers ("dossierId", "device") VALUES ($1, $2)', [
        Buffer.from(gone, 'hex'),
        device,
      ]);
    }
    expect(await life.sweepOnce()).toMatchObject({ erased: 1 });
    expect(await exists(gone)).toBe(false);
    expect(
      (await db.query('SELECT "device" FROM vss_dossier_tombstone_devices')).map(
        (r: { device: Buffer }) => r.device.toString('hex')
      )
    ).toEqual([ana.toString('hex')]);
    const toAna = await forgetList('ana', ana.toString('hex'));
    expect(toAna.ids).toEqual([gone]);
    await vss.ackDestroyed('ana', ID, ana.toString('hex'), toAna.refs);
    expect(await db.query('SELECT 1 FROM vss_dossier_revocations')).toEqual([]);
    expect(await db.query('SELECT 1 FROM vss_dossier_tombstones')).toEqual([]);
  });

  /** A dossier row in a given state, with an entry and a reader so the cascade has something to take. */
  async function seed(n: number, columnsOf: Record<string, string | number | boolean | null>) {
    const numbered = (length: number) => {
      const out = Buffer.alloc(length);
      out.writeUInt16BE(n, length - 2);
      return out;
    };
    const id = numbered(32);
    const fields = {
      id,
      dispositifId: ID,
      locator: numbered(16),
      tokenHash: numbered(32),
      week: weeksFrom(-10),
      ...columnsOf,
    };
    const names = Object.keys(fields);
    await db.query(
      `INSERT INTO vss_dossiers (${names.map((c) => `"${c}"`).join(', ')})
       VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(fields)
    );
    await db.query(
      'INSERT INTO vss_dossier_entries ("dossierId", "seq", "entry", "week") VALUES ($1, 0, $2, $3)',
      [id, Buffer.from('x'), weeksFrom(-10)]
    );
    return id.toString('hex');
  }

  it('deletes only what its allowlist permits: a dossier in any other state is never touched', async () => {
    const past = weeksFrom(-1);
    const future = weeksFrom(40);
    const closedPast = await seed(1, {
      state: 'closed',
      closedWeek: weeksFrom(-300),
      retentionYears: 5,
      destroyWeek: past,
    });
    const closedFuture = await seed(2, {
      state: 'closed',
      closedWeek: past,
      retentionYears: 5,
      destroyWeek: future,
    });
    const taken = await seed(3, { state: 'taken' });
    // Inconsistent rows no honest write leaves, provoked: a destruction date on a dossier that is not closed.
    const withdrawnPast = await seed(4, { state: 'withdrawn', destroyWeek: past });
    const withdrawnFuture = await seed(10, { state: 'withdrawn', destroyWeek: future });
    const withdrawnNoDate = await seed(11, { state: 'withdrawn' });
    const receivedWithDate = await seed(5, { state: 'received', destroyWeek: past });
    const takenWithDate = await seed(6, { state: 'taken', destroyWeek: past });
    const erasePast = await seed(7, { state: 'taken', eraseDueWeek: past });
    const eraseFuture = await seed(8, { state: 'taken', eraseDueWeek: future });
    const erasedWhileClosedAndKept = await seed(9, {
      state: 'closed',
      destroyWeek: future,
      eraseDueWeek: past,
    });
    const result = await life.sweepOnce();
    expect(result.erased).toBe(4);
    const gone = [closedPast, erasePast, erasedWhileClosedAndKept, withdrawnPast];
    for (const id of gone) expect(await exists(id)).toBe(false);
    for (const id of [
      closedFuture,
      taken,
      withdrawnFuture,
      withdrawnNoDate,
      receivedWithDate,
      takenWithDate,
      eraseFuture,
    ]) {
      expect(await exists(id)).toBe(true);
    }
    expect(gone).toHaveLength(4);
    // The entries of the dossiers that were erased went with them; the others keep theirs.
    const [{ n }] = await db.query('SELECT count(*)::int AS n FROM vss_dossier_entries');
    expect(n).toBe(7);
  });

  it('refuses a state the log can never leave', async () => {
    await expect(seed(99, { state: 'bogus' })).rejects.toThrow(/vss_dossiers_state_check/);
  });

  it('is not blocked by a full batch of dossiers it must keep, at the front of the read', async () => {
    const past = weeksFrom(-1);
    // More candidates than one pass reads, all outside the allowlist (a date on a taken dossier), with
    // ids BELOW the one dossier that is deletable: a read that starts over at the front never gets past them.
    for (let n = 0; n < SWEEP_BATCH + 5; n++)
      await seed(1000 + n, { state: 'taken', destroyWeek: past });
    const behind = await seed(3000, {
      state: 'closed',
      closedWeek: weeksFrom(-400),
      retentionYears: 5,
      destroyWeek: past,
    });
    expect(await life.sweepOnce()).toMatchObject({ erased: 1 });
    expect(await exists(behind)).toBe(false);
    await db.query(
      `DELETE FROM vss_dossiers WHERE "state" = 'taken' AND "destroyWeek" IS NOT NULL`
    );
  });

  it('does not erase a dossier whose erase was cancelled between the read and the delete', async () => {
    const id = await seed(20, { state: 'taken', eraseDueWeek: weeksFrom(-1) });
    let cancelled = false;
    // The cancel lands after the sweep read the row and before it deletes: the delete must match nothing.
    spySql(async (sql, _params, run) => {
      const rows = await run();
      if (!cancelled && sql.includes('FROM vss_dossiers') && sql.includes('LIMIT')) {
        cancelled = true;
        await db.query('UPDATE vss_dossiers SET "eraseDueWeek" = NULL WHERE "id" = $1', [
          Buffer.from(id, 'hex'),
        ]);
      }
      return rows;
    });
    try {
      expect(await life.sweepOnce()).toMatchObject({ erased: 0 });
    } finally {
      jest.restoreAllMocks();
    }
    expect(cancelled).toBe(true);
    expect(await exists(id)).toBe(true);
    expect((await columns(id)).eraseDueWeek).toBeNull();
  });

  /** Runs a sweep with `between` landing after the candidates were read and before the delete. */
  async function sweepWithRaceOn(between: () => Promise<void>) {
    let landed = false;
    spySql(async (sql, _params, run) => {
      const rows = await run();
      if (!landed && sql.includes('FROM vss_dossiers') && sql.includes('LIMIT')) {
        landed = true;
        await between();
      }
      return rows;
    });
    try {
      return await life.sweepOnce();
    } finally {
      jest.restoreAllMocks();
      expect(landed).toBe(true);
    }
  }

  it('does not delete a dossier reopened between the read and the delete', async () => {
    const id = await seed(21, {
      state: 'closed',
      closedWeek: weeksFrom(-400),
      destroyWeek: weeksFrom(-1),
    });
    // Same dates, another state: only the state in the DELETE can tell.
    const result = await sweepWithRaceOn(async () => {
      await db.query('UPDATE vss_dossiers SET "state" = \'taken\' WHERE "id" = $1', [
        Buffer.from(id, 'hex'),
      ]);
    });
    expect(result.erased).toBe(0);
    expect(await exists(id)).toBe(true);
  });

  it('does not delete a dossier whose retention was extended between the read and the delete', async () => {
    const id = await seed(22, {
      state: 'closed',
      closedWeek: weeksFrom(-400),
      destroyWeek: weeksFrom(-1),
    });
    // Same state, a later destruction week: only the week in the DELETE can tell.
    const result = await sweepWithRaceOn(async () => {
      await db.query('UPDATE vss_dossiers SET "destroyWeek" = $2 WHERE "id" = $1', [
        Buffer.from(id, 'hex'),
        weeksFrom(60),
      ]);
    });
    expect(result.erased).toBe(0);
    expect(await exists(id)).toBe(true);
  });

  it('keeps a held dossier whatever is due, and a hold set between the read and the delete', async () => {
    const held = await seed(23, { state: 'taken', eraseDueWeek: weeksFrom(-1), held: true });
    expect(await life.sweepOnce()).toMatchObject({ erased: 0 });
    expect(await exists(held)).toBe(true);
    // Released by the depositor (their next entry), it is due again and goes.
    await db.query('UPDATE vss_dossiers SET "held" = false WHERE "id" = $1', [
      Buffer.from(held, 'hex'),
    ]);
    expect(await life.sweepOnce()).toMatchObject({ erased: 1 });
    expect(await exists(held)).toBe(false);
    // A hold keeps an erase, never the retention: a closed dossier past its destruction week goes.
    const retained = await seed(26, {
      state: 'closed',
      closedWeek: weeksFrom(-400),
      destroyWeek: weeksFrom(-1),
      held: true,
    });
    expect(await life.sweepOnce()).toMatchObject({ erased: 1 });
    expect(await exists(retained)).toBe(false);
    const late = await seed(24, { state: 'taken', eraseDueWeek: weeksFrom(-1) });
    const result = await sweepWithRaceOn(async () => {
      await db.query('UPDATE vss_dossiers SET "held" = true WHERE "id" = $1', [
        Buffer.from(late, 'hex'),
      ]);
    });
    expect(result.erased).toBe(0);
    expect(await exists(late)).toBe(true);
  });

  it('no longer reads a held dossier as a candidate, so it is not looked at every day', async () => {
    const held = await seed(27, { state: 'taken', eraseDueWeek: weeksFrom(-1), held: true });
    const seen: string[] = [];
    spySql(async (sql, _params, run) => {
      const rows = (await run()) as { id?: Buffer }[];
      if (sql.includes('FROM vss_dossiers') && sql.includes('LIMIT')) {
        for (const row of rows) if (row.id) seen.push(row.id.toString('hex'));
      }
      return rows;
    });
    try {
      await life.sweepOnce();
    } finally {
      jest.restoreAllMocks();
    }
    expect(seen).not.toContain(held);
    expect(await exists(held)).toBe(true);
    await db.query('DELETE FROM vss_dossiers WHERE "id" = $1', [Buffer.from(held, 'hex')]);
  });

  it('answers 410, not a broken chain or a 404, for a dossier the sweep destroyed while a referent hands entries back', async () => {
    const id = await seed(25, { state: 'taken', eraseDueWeek: weeksFrom(-1) });
    const chain = VssChain.stored(
      ID.replaceAll('-', ''),
      (
        await db.query(
          'SELECT "entry" FROM vss_chain_entries WHERE "dispositifId" = $1 ORDER BY "seq"',
          [ID]
        )
      ).map((r: { entry: Buffer }) => r.entry)
    );
    for (const device of chain.devicesOf('root')) {
      await db.query('INSERT INTO vss_dossier_readers ("dossierId", "device") VALUES ($1, $2)', [
        Buffer.from(id, 'hex'),
        Buffer.from(device, 'hex'),
      ]);
    }
    const original = (vss as unknown as { dispositif: (...a: unknown[]) => Promise<unknown> })
      .dispositif;
    // A REAL sweep destroys it between the unlocked read and the FOR UPDATE: the tombstone is written
    // with the delete, so the locked read has an answer to give.
    jest
      .spyOn(vss as unknown as { dispositif: typeof original }, 'dispositif')
      .mockImplementation(async function (this: unknown, ...args: unknown[]) {
        await life.sweepOnce();
        return original.apply(this, args);
      });
    try {
      await expect(vss.restoreDossier('root', id, [])).rejects.toMatchObject({
        status: 410,
        response: { code: 'destroyed' },
      });
    } finally {
      jest.restoreAllMocks();
    }
    await db.query('DELETE FROM vss_dossier_tombstones');
  });

  it('goes on to the other dossiers when one fails, logging the failure by its name alone', async () => {
    const bad = await seed(30, { state: 'taken', eraseDueWeek: weeksFrom(-1) });
    const good = await seed(31, { state: 'taken', eraseDueWeek: weeksFrom(-1) });
    spySql(async (sql, params, run) => {
      const first = params?.[0];
      if (
        sql.includes('DELETE FROM vss_dossiers') &&
        Buffer.isBuffer(first) &&
        first.equals(Buffer.from(bad, 'hex'))
      ) {
        throw Object.assign(new Error('a failure that carries a dossier'), { code: '57014' });
      }
      return run();
    });
    try {
      expect(await life.sweepOnce()).toMatchObject({ erased: 1 });
    } finally {
      jest.restoreAllMocks();
    }
    takeLogged('error', '[VSS] a dossier could not be erased: Error 57014');
    expect(await exists(bad)).toBe(true);
    expect(await exists(good)).toBe(false);
  });

  it('releases a device the chain removed DURING the sweep: the scheme lock orders the two, and no row is stranded', async () => {
    const devices = await devicesByAccount();
    const ana = Buffer.from(devices.get('ana')!, 'hex');
    const root = Buffer.from(devices.get('root')!, 'hex');
    const gone = await seed(51, { state: 'taken', eraseDueWeek: weeksFrom(-1) });
    // Alone in the sweep, so the first read of the chain is the one for THIS dossier.
    await db.query('DELETE FROM vss_dossiers WHERE "id" <> $1', [Buffer.from(gone, 'hex')]);
    for (const device of [ana, root]) {
      await db.query('INSERT INTO vss_dossier_readers ("dossierId", "device") VALUES ($1, $2)', [
        Buffer.from(gone, 'hex'),
        device,
      ]);
    }
    await db.query(
      'INSERT INTO vss_dossier_revocations ("dossierId", "dispositifId", "device", "generation") VALUES ($1, $2, $3, 1)',
      [Buffer.alloc(32, 9), ID, ana]
    );
    // A real entry of the chain removes ana right after the sweep has read the chain. Under the scheme
    // lock the removal WAITS for the sweep to commit (so the rows it wrote are released by it); without
    // it the removal would commit first and the sweep would still write a row for the gone device.
    const [, , removal] = story.find(([kind]) => kind === 'remove')!;
    let removed: Promise<unknown> | undefined;
    // The first read of the chain while the sweep runs is the sweep's own. The removal is then PROVEN
    // blocked: a third connection polls (bounded by iterations) until a backend waits on a lock for the
    // scheme row. Without the sweep's FOR SHARE it never blocks, and the poll fails the sweep.
    spySql(async (sql, _params, run) => {
      const out = await run();
      if (!removed && sql.includes('FROM vss_chain_entries')) {
        removed = vss.appendChain('root', ID, { entry: base64(removal) });
        removed.catch(() => undefined);
        let blocked = false;
        for (let i = 0; i < 400 && !blocked; i++) {
          const { rows } = await admin.query(
            `SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'
                AND query LIKE '%FROM vss_dispositifs%FOR UPDATE%'`
          );
          blocked = rows.length > 0;
          if (!blocked) await new Promise((r) => setTimeout(r, 25));
        }
        if (!blocked) throw new Error('the chain removal never waited for the scheme lock');
      }
      return out;
    });
    try {
      expect(await life.sweepOnce()).toMatchObject({ erased: 1 });
    } finally {
      jest.restoreAllMocks();
    }
    await removed;
    expect(await exists(gone)).toBe(false);
    expect(await db.query('SELECT "device" FROM vss_dossier_tombstone_devices')).toEqual([
      { device: root },
    ]);
    expect(await db.query('SELECT 1 FROM vss_dossier_revocations')).toEqual([]);
    await db.query('DELETE FROM vss_dossier_tombstones');
  });

  it('sends the one reminder for a dossier left received, to the root, and never again', async () => {
    await db.query('DELETE FROM vss_dossiers');
    // The scheme's chain: its root is "root".
    const genesis = story.find(([kind]) => kind === 'chain') ?? [];
    await db.query('DELETE FROM vss_chain_entries');
    await db.query(
      'INSERT INTO vss_chain_entries ("dispositifId", "seq", "entry") VALUES ($1, 0, $2)',
      [ID, Buffer.from(genesis[2], 'hex')]
    );
    const old = await seed(40, { state: 'received', week: weeksFrom(-3) });
    const young = await seed(41, { state: 'received', week: weeksFrom(-1) });
    const takenOld = await seed(42, { state: 'taken', week: weeksFrom(-9) });
    const closedOld = await seed(43, {
      state: 'closed',
      week: weeksFrom(-9),
      destroyWeek: weeksFrom(300),
    });
    told.length = 0;
    expect(await life.sweepOnce()).toEqual({ erased: 0, reminded: 1 });
    expect(told).toEqual([['root']]);
    expect((await columns(old)).reminded).toBe(true);
    for (const id of [young, takenOld, closedOld]) expect((await columns(id)).reminded).toBe(false);
    expect(await life.sweepOnce()).toEqual({ erased: 0, reminded: 0 });
    expect(told).toHaveLength(1);
    // Two weeks to the day: the week it was filed in, plus two, is the first that reminds.
    expect(await life.sweepOnce(noon(weeksFrom(1)))).toEqual({ erased: 0, reminded: 1 });
    expect((await columns(young)).reminded).toBe(true);
  });
});
