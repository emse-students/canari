/**
 * THE PAIRING MAILBOX AGAINST A REAL POSTGRESQL - migration 245, the service and the routes' controller.
 *
 * Test 8 of docs/wiki/protocols/vss-referent-pc-slices.md: only the account that CLAIMED an address may post or
 * read it; a read is idempotent until the acknowledgement or the expiry; the account column goes with the row, on
 * either; and a read refuses an expired row with NO sweep having run. The round trip at the end is the PC's
 * whole use: the phone posts, the PC reads twice, acknowledges, and finds nothing.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- vss-pairing.integration
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpException, NotFoundException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { ERASURE_ROW_STATEMENTS } from '../internal/account-erasure';
import { VssPairingController } from './vss-pairing.controller';
import { VssPairingService } from './vss-pairing.service';
import {
  PAIRING_LIVE_PER_ACCOUNT,
  PAIRING_MESSAGES_PER_ADDRESS,
  PAIRING_MESSAGE_MAX_BYTES,
} from './vss-pairing';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const PHONE = 'account-referent';
const STRANGER = 'account-stranger';
let counter = 0;
/** A fresh address: 32 bytes as the 64 hex digits a route carries. */
const freshAddress = () => (++counter).toString(16).padStart(64, '0');
const message = (text: string) => Buffer.from(text).toString('base64');

maybe('the pairing mailbox against PostgreSQL (migration 245)', () => {
  const schema = `vss_pairing_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let db: DataSource;
  let routes: VssPairingController;

  /** The HTTP status and code of a refusal. */
  async function refusal(run: Promise<unknown>): Promise<[number, string | undefined]> {
    try {
      await run;
    } catch (e) {
      if (!(e instanceof HttpException)) throw e;
      const { code } = (e.getResponse() as { code?: string }) ?? {};
      return [e.getStatus(), code];
    }
    throw new Error('it was accepted');
  }

  const owners = async (address: string): Promise<{ userId: string }[]> =>
    db.query('SELECT "userId" FROM vss_pairing_owners WHERE "address" = $1', [
      Buffer.from(address, 'hex'),
    ]);
  const messageCount = async (address: string): Promise<number> =>
    (
      await db.query('SELECT count(*)::int AS n FROM vss_pairing_messages WHERE "address" = $1', [
        Buffer.from(address, 'hex'),
      ])
    )[0].n;
  const expire = (address: string) =>
    db.query(
      `UPDATE vss_pairing_owners SET "expiresAt" = now() - interval '1 second' WHERE "address" = $1`,
      [Buffer.from(address, 'hex')]
    );
  /** A claimed address, as the PC leaves it before it draws its QR. */
  const claimed = async (account = PHONE) => {
    const address = freshAddress();
    await routes.claim(account, address);
    return address;
  };

  beforeAll(async () => {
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
    const migration = readFileSync(
      join(__dirname, '../migrations', '245_vss_pairing_mailbox.sql'),
      'utf8'
    );
    await db.query(migration);
    await db.query(migration); // idempotent: a second run is a no-op
    routes = new VssPairingController(new VssPairingService(db));
  });

  // Each test starts with no open pairing, so the per-account bound is only ever the one under test.
  afterEach(async () => {
    await db.query('DELETE FROM vss_pairing_owners');
  });

  afterAll(async () => {
    await db?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it('round trip: the PC claims, the phone posts, the PC reads again and again, acknowledges, and finds nothing', async () => {
    const address = freshAddress();
    expect(await routes.read(PHONE, address)).toEqual({ state: 'none', messages: [] });
    expect(await routes.claim(PHONE, address)).toEqual({ state: 'claimed' });
    // Nothing yet is a live pairing with no message, not an absent one.
    expect(await routes.read(PHONE, address)).toEqual({ state: 'live', messages: [] });
    expect(await routes.claim(PHONE, address)).toEqual({ state: 'claimed' }); // a reloaded PC: kept once
    await routes.post(PHONE, address, { message: message('anchor') });
    // Idempotent until the acknowledgement, so a lost answer can be read again.
    expect(await routes.read(PHONE, address)).toEqual({
      state: 'live',
      messages: [message('anchor')],
    });
    expect(await routes.read(PHONE, address)).toEqual({
      state: 'live',
      messages: [message('anchor')],
    });
    await routes.acknowledge(PHONE, address);
    expect(await routes.read(PHONE, address)).toEqual({ state: 'none', messages: [] });
    await routes.acknowledge(PHONE, address); // idempotent
  });

  it('a phone-side join (a read) of a stale address inserts nothing, however often it is repeated', async () => {
    const address = freshAddress();
    // The phone only READS: nothing is claimed, so a second scan or a double tap finds nobody both times and
    // takes no pairing slot. A claim by the phone would make the second look live (same account).
    expect(await routes.read(PHONE, address)).toEqual({ state: 'none', messages: [] });
    expect(await routes.read(PHONE, address)).toEqual({ state: 'none', messages: [] });
    expect(await owners(address)).toEqual([]);
  });

  it('refuses an onlooker who posts or claims first: only the claiming account owns the address', async () => {
    const address = freshAddress();
    // Nothing is claimed yet: no account can post, the squatter included.
    expect(await refusal(routes.post(STRANGER, address, { message: message('squat') }))).toEqual([
      404,
      'not-claimed',
    ]);
    takeLogged('warn', '[VSS] pairing post refused: not-claimed');
    await routes.claim(PHONE, address);
    expect(await refusal(routes.post(STRANGER, address, { message: message('squat') }))).toEqual([
      403,
      'not-your-mailbox',
    ]);
    takeLogged('warn', '[VSS] pairing post refused: not-your-mailbox');
    expect(await refusal(routes.claim(STRANGER, address))).toEqual([409, 'pairing-taken']);
    takeLogged('warn', '[VSS] pairing claim refused: pairing-taken');
    // The owner's phone is not shut out.
    await routes.post(PHONE, address, { message: message('mine') });
    expect(await routes.read(PHONE, address)).toEqual({
      state: 'live',
      messages: [message('mine')],
    });
    // A read sees an empty address and an acknowledgement removes nothing.
    expect(await routes.read(STRANGER, address)).toEqual({ state: 'none', messages: [] });
    await routes.acknowledge(STRANGER, address);
    expect(await routes.read(PHONE, address)).toEqual({
      state: 'live',
      messages: [message('mine')],
    });
  });

  it('answers the loser of a cross-account claim race with pairing-taken', async () => {
    const address = freshAddress();
    const results = await Promise.allSettled([
      routes.claim(PHONE, address),
      routes.claim(STRANGER, address),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((lost.reason as HttpException).getStatus()).toBe(409);
    expect((lost.reason as HttpException).getResponse()).toEqual({ code: 'pairing-taken' });
    takeLogged('warn', /^\[VSS\] pairing claim refused: pairing-taken$/);
  });

  it('keeps the same bytes once, and the messages in order', async () => {
    const address = await claimed();
    await routes.post(PHONE, address, { message: message('one') });
    await routes.post(PHONE, address, { message: message('one') });
    await routes.post(PHONE, address, { message: message('two') });
    expect(await routes.read(PHONE, address)).toEqual({
      state: 'live',
      messages: [message('one'), message('two')],
    });
  });

  it('deletes the account column and the messages with the owner row, on the acknowledgement', async () => {
    const address = await claimed();
    await routes.post(PHONE, address, { message: message('x') });
    expect(await owners(address)).toEqual([{ userId: PHONE }]);
    await routes.acknowledge(PHONE, address);
    expect(await owners(address)).toEqual([]);
    expect(await messageCount(address)).toBe(0);
  });

  it('truncates the expiry to the minute, so the row carries no exact claim time', async () => {
    const address = await claimed();
    const [{ s }] = await db.query(
      'SELECT extract(second FROM "expiresAt")::float AS s FROM vss_pairing_owners WHERE "address" = $1',
      [Buffer.from(address, 'hex')]
    );
    expect(s).toBe(0);
  });

  it('refuses an expired pairing with no sweep having run, and the sweep then deletes it with its account', async () => {
    const address = await claimed();
    await routes.post(PHONE, address, { message: message('late') });
    await expire(address);
    // A DISTINCT answer, from the database clock: not the empty list of "nothing yet".
    expect(await routes.read(PHONE, address)).toEqual({ state: 'expired', messages: [] });
    expect(await routes.read(STRANGER, address)).toEqual({ state: 'none', messages: [] });
    expect(await refusal(routes.post(PHONE, address, { message: message('later') }))).toEqual([
      404,
      'not-claimed',
    ]);
    takeLogged('warn', '[VSS] pairing post refused: not-claimed');
    // Still stored: only the clock ended it.
    expect(await owners(address)).toEqual([{ userId: PHONE }]);
    const service = new VssPairingService(db);
    expect(await service.sweep()).toBe(1);
    expect(await service.sweep()).toBe(0);
    expect(await owners(address)).toEqual([]);
    expect(await messageCount(address)).toBe(0);
    expect(await routes.read(PHONE, address)).toEqual({ state: 'none', messages: [] });
  });

  it("keeps an expired address its owner's until the sweep: a stranger is refused, the owner learns it ran out", async () => {
    const address = await claimed();
    await routes.post(PHONE, address, { message: message('old') });
    await expire(address);
    // A stranger never takes an expired address, however long ago it ended.
    expect(await refusal(routes.claim(STRANGER, address))).toEqual([409, 'pairing-taken']);
    takeLogged('warn', '[VSS] pairing claim refused: pairing-taken');
    expect(await owners(address)).toEqual([{ userId: PHONE }]);
    // The owner's own claim replaces it, and is told so (its anchor may be lost): the old messages are gone.
    expect(await routes.claim(PHONE, address)).toEqual({ state: 'replaced-expired' });
    takeLogged('warn', '[VSS] pairing claim replaces an expired pairing of the same account');
    expect(await routes.read(PHONE, address)).toEqual({ state: 'live', messages: [] });
  });

  it('lets a stranger take an expired address only once the sweep removed it', async () => {
    const address = await claimed();
    await expire(address);
    await new VssPairingService(db).sweep();
    expect(await routes.claim(STRANGER, address)).toEqual({ state: 'claimed' });
    expect(await routes.read(PHONE, address)).toEqual({ state: 'none', messages: [] });
  });

  it('holds the bound of open pairings against claims of one account at once (the account lock)', async () => {
    const account = 'account-racing';
    const results = await Promise.allSettled(
      Array.from({ length: PAIRING_LIVE_PER_ACCOUNT + 3 }, () =>
        routes.claim(account, freshAddress())
      )
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(PAIRING_LIVE_PER_ACCOUNT);
    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(refused).toHaveLength(3);
    for (const r of refused) {
      expect((r.reason as HttpException).getResponse()).toEqual({ code: 'too-many-pairings' });
    }
    takeLogged('warn', '[VSS] pairing claim refused: too-many-pairings', 3);
    expect(
      (
        await db.query('SELECT count(*)::int AS n FROM vss_pairing_owners WHERE "userId" = $1', [
          account,
        ])
      )[0].n
    ).toBe(PAIRING_LIVE_PER_ACCOUNT);
  });

  it('bounds an address, an account and a message', async () => {
    const full = await claimed();
    for (let i = 0; i < PAIRING_MESSAGES_PER_ADDRESS; i++) {
      await routes.post(PHONE, full, { message: message(`m${i}`) });
    }
    expect(await refusal(routes.post(PHONE, full, { message: message('one too many') }))).toEqual([
      409,
      'mailbox-full',
    ]);
    takeLogged('warn', '[VSS] pairing post refused: mailbox-full');

    const account = 'account-many';
    for (let i = 0; i < PAIRING_LIVE_PER_ACCOUNT; i++) await claimed(account);
    expect(await refusal(routes.claim(account, freshAddress()))).toEqual([
      409,
      'too-many-pairings',
    ]);
    takeLogged('warn', '[VSS] pairing claim refused: too-many-pairings');

    const big = Buffer.alloc(PAIRING_MESSAGE_MAX_BYTES + 1, 1).toString('base64');
    expect(await refusal(routes.post(PHONE, full, { message: big }))).toEqual([
      400,
      'message-size',
    ]);
    takeLogged('warn', '[VSS] pairing post refused: message-size');
  });

  it('answers a malformed address as an absent route, before any query', async () => {
    await expect(routes.read(PHONE, 'not-hex')).rejects.toBeInstanceOf(NotFoundException);
    await expect(routes.claim(PHONE, 'ab')).rejects.toBeInstanceOf(NotFoundException);
    await expect(routes.post(PHONE, 'ab', { message: message('x') })).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('is erased with the account, by the real erasure statement, messages included', async () => {
    const address = await claimed('account-erased');
    await routes.post('account-erased', address, { message: message('x') });
    const statement = ERASURE_ROW_STATEMENTS.find((x) => x.label === 'vss_pairing_owners');
    expect(statement).toBeDefined();
    await db.query(statement!.sql, ['account-erased']);
    expect(await owners(address)).toEqual([]);
    expect(await messageCount(address)).toBe(0);
  });
});
