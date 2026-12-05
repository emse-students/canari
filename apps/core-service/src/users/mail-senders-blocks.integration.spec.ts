/**
 * A BLOCK HIDES A MAIL SENDER'S CANARI FACE IN BOTH DIRECTIONS, AGAINST A REAL POSTGRESQL (D13,
 * docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30): `mailSendersOf` reads the
 * REAL `UserBlocksService.invisibleUserIdsFor` query over `user_blocks`, so a block the reader made
 * and a block made against the reader both answer "no member", and lifting it brings the face back.
 * The unit spec plays the block list by hand; only a real query proves the `UNION` reads both rows.
 *
 * GATED ON `CORE_IT_DATABASE_URL`, like the other integration files; the `boot-nest-apps` job in
 * `ci.yml` sets it. Its own tables, in a throwaway schema dropped at the end.
 *
 *   CORE_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- mail-senders-blocks
 */
import { Logger } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { UserBlock } from './entities/user-block.entity';
import { AlumniMerge } from './entities/alumni-merge.entity';
import { UsersService } from './users.service';
import { UserBlocksService } from './user-blocks.service';
import { schoolMailDigestOf } from './school-mail-digest';

const URL = process.env.CORE_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe('a block hides a mail sender face both ways, against PostgreSQL (D13)', () => {
  const schema = `mail_senders_blocks_it_${Math.random().toString(36).slice(2, 10)}`;
  const savedKey = process.env.SCHOOL_MAIL_DIGEST_KEY;
  const savedCohort = process.env.SERVICE_ACCOUNT_USER_ID;
  let ds: DataSource;
  let blocks: Repository<UserBlock>;
  let service: UsersService;

  const JANE = 'jane.doe@etu.emse.fr';
  const JOHN = 'john.roe@emse.fr';
  const asked = () => service.mailSendersOf('reader', [JANE, JOHN]);

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    process.env.SCHOOL_MAIL_DIGEST_KEY = 'k'.repeat(40);
    delete process.env.SERVICE_ACCOUNT_USER_ID;
    const admin = new DataSource({ type: 'postgres', url: URL });
    await admin.initialize();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.destroy();
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [User, UserBlock, AlumniMerge],
      synchronize: true,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    const users = ds.getRepository(User);
    blocks = ds.getRepository(UserBlock);
    service = new UsersService(users, ds, new UserBlocksService(blocks, users));
    await users.insert([
      { id: 'reader', displayName: 'Reader', mailClass: 'student' },
      { id: 'jane', displayName: 'Jane Doe', schoolMailDigest: schoolMailDigestOf(JANE) },
      { id: 'john', displayName: 'John Roe', schoolMailDigest: schoolMailDigestOf(JOHN) },
    ]);
  });

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA ${schema} CASCADE`);
    await ds?.destroy();
    if (savedKey === undefined) delete process.env.SCHOOL_MAIL_DIGEST_KEY;
    else process.env.SCHOOL_MAIL_DIGEST_KEY = savedKey;
    if (savedCohort === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
    else process.env.SERVICE_ACCOUNT_USER_ID = savedCohort;
    jest.restoreAllMocks();
  });

  afterEach(async () => {
    await ds.query('DELETE FROM user_blocks');
  });

  it('answers both members while nobody is blocked', async () => {
    expect(await asked()).toEqual({ [JANE]: 'jane', [JOHN]: 'john' });
  });

  it('hides a sender the READER blocked', async () => {
    await blocks.insert({ blockerId: 'reader', blockedId: 'jane' });
    expect(await asked()).toEqual({ [JOHN]: 'john' });
  });

  it('hides a sender who blocked the READER', async () => {
    await blocks.insert({ blockerId: 'john', blockedId: 'reader' });
    expect(await asked()).toEqual({ [JANE]: 'jane' });
  });

  it('brings the face back once the block is lifted', async () => {
    await blocks.insert({ blockerId: 'reader', blockedId: 'jane' });
    expect(await asked()).toEqual({ [JOHN]: 'john' });
    await ds.query('DELETE FROM user_blocks');
    expect(await asked()).toEqual({ [JANE]: 'jane', [JOHN]: 'john' });
  });
});
