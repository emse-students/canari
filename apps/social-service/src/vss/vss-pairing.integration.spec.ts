/**
 * THE PAIRING MAILBOX AGAINST A REAL POSTGRESQL - migration 244, the service and the routes' controller.
 *
 * Test 8 of docs/wiki/protocols/vss-referent-pc-slices.md: only the account that opened an address may post or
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

maybe('the pairing mailbox against PostgreSQL (migration 244)', () => {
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

  const rows = async (address: string): Promise<{ userId: string }[]> =>
    db.query('SELECT "userId" FROM vss_pairing_messages WHERE "address" = $1', [
      Buffer.from(address, 'hex'),
    ]);
  const expire = (address: string) =>
    db.query(
      `UPDATE vss_pairing_messages SET "expiresAt" = now() - interval '1 second' WHERE "address" = $1`,
      [Buffer.from(address, 'hex')]
    );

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
      join(__dirname, '../migrations', '244_vss_pairing_mailbox.sql'),
      'utf8'
    );
    await db.query(migration);
    await db.query(migration); // idempotent: a second run is a no-op
    routes = new VssPairingController(new VssPairingService(db));
  });

  afterAll(async () => {
    await db?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it('round trip: the phone posts, the PC reads again and again, acknowledges, and finds nothing', async () => {
    const address = freshAddress();
    expect(await routes.read(PHONE, address)).toEqual({ messages: [] });
    await routes.post(PHONE, address, { message: message('anchor') });
    // The PC is the same account: idempotent until the acknowledgement, so a lost answer can be read again.
    expect(await routes.read(PHONE, address)).toEqual({ messages: [message('anchor')] });
    expect(await routes.read(PHONE, address)).toEqual({ messages: [message('anchor')] });
    await routes.acknowledge(PHONE, address);
    expect(await routes.read(PHONE, address)).toEqual({ messages: [] });
    // Idempotent: a second acknowledgement is not an error.
    await routes.acknowledge(PHONE, address);
  });

  it('keeps the same bytes once, and the messages in order', async () => {
    const address = freshAddress();
    await routes.post(PHONE, address, { message: message('one') });
    await routes.post(PHONE, address, { message: message('one') });
    await routes.post(PHONE, address, { message: message('two') });
    expect(await routes.read(PHONE, address)).toEqual({
      messages: [message('one'), message('two')],
    });
  });

  it('serves an address to the account that opened it alone', async () => {
    const address = freshAddress();
    await routes.post(PHONE, address, { message: message('mine') });
    expect(await refusal(routes.post(STRANGER, address, { message: message('theirs') }))).toEqual([
      404,
      undefined,
    ]);
    takeLogged('warn', '[VSS] pairing post refused: not-your-mailbox');
    // A read sees an empty address, so a guess of the address learns nothing; an acknowledgement removes nothing.
    expect(await routes.read(STRANGER, address)).toEqual({ messages: [] });
    await routes.acknowledge(STRANGER, address);
    expect(await routes.read(PHONE, address)).toEqual({ messages: [message('mine')] });
  });

  it('deletes the account column with the row, on the acknowledgement', async () => {
    const address = freshAddress();
    await routes.post(PHONE, address, { message: message('x') });
    expect(await rows(address)).toEqual([{ userId: PHONE }]);
    await routes.acknowledge(PHONE, address);
    expect(await rows(address)).toEqual([]);
  });

  it('refuses an expired row with no sweep having run, and the sweep then deletes it with its account', async () => {
    const address = freshAddress();
    await routes.post(PHONE, address, { message: message('late') });
    await expire(address);
    expect(await routes.read(PHONE, address)).toEqual({ messages: [] });
    // Still stored: only the clock ended it.
    expect(await rows(address)).toEqual([{ userId: PHONE }]);
    const service = new VssPairingService(db);
    // Exactly the rows expired and not yet read away: this address's one (the other tests' were removed).
    expect(await service.sweep()).toBe(1);
    expect(await service.sweep()).toBe(0);
    expect(await rows(address)).toEqual([]);
  });

  it('lets a new pairing reuse an address whose rows expired, even for another account', async () => {
    const address = freshAddress();
    await routes.post(PHONE, address, { message: message('old') });
    await expire(address);
    await routes.post(STRANGER, address, { message: message('new') });
    expect(await routes.read(STRANGER, address)).toEqual({ messages: [message('new')] });
    expect(await routes.read(PHONE, address)).toEqual({ messages: [] });
  });

  it('bounds an address, an account and a message', async () => {
    const full = freshAddress();
    for (let i = 0; i < PAIRING_MESSAGES_PER_ADDRESS; i++) {
      await routes.post(PHONE, full, { message: message(`m${i}`) });
    }
    expect(await refusal(routes.post(PHONE, full, { message: message('one too many') }))).toEqual([
      409,
      'mailbox-full',
    ]);
    takeLogged('warn', '[VSS] pairing post refused: mailbox-full');

    // The account above has one open pairing; open the rest, then one more is refused.
    const account = 'account-many';
    for (let i = 0; i < PAIRING_LIVE_PER_ACCOUNT; i++) {
      await routes.post(account, freshAddress(), { message: message('a') });
    }
    expect(await refusal(routes.post(account, freshAddress(), { message: message('a') }))).toEqual([
      429,
      'too-many-pairings',
    ]);
    takeLogged('warn', '[VSS] pairing post refused: too-many-pairings');

    const big = Buffer.alloc(PAIRING_MESSAGE_MAX_BYTES + 1, 1).toString('base64');
    expect(await refusal(routes.post(PHONE, freshAddress(), { message: big }))).toEqual([
      400,
      'message-size',
    ]);
    takeLogged('warn', '[VSS] pairing post refused: message-size');
  });

  it('answers a malformed address as an absent route, before any query', async () => {
    await expect(routes.read(PHONE, 'not-hex')).rejects.toBeInstanceOf(NotFoundException);
    await expect(routes.post(PHONE, 'ab', { message: message('x') })).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('is erased with the account', async () => {
    const address = freshAddress();
    await routes.post('account-erased', address, { message: message('x') });
    await db.query(`DELETE FROM vss_pairing_messages WHERE "userId" = $1`, ['account-erased']);
    expect(await rows(address)).toEqual([]);
  });
});
