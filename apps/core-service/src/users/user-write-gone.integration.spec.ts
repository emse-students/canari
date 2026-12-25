/**
 * A USER WRITE UPDATES ITS COLUMNS AND NEVER SAVES THE ROW IT READ, AGAINST A REAL POSTGRESQL.
 *
 * Every path that writes an existing user row writes the COLUMNS it owns, keyed by the id, and treats
 * 0 rows updated as "the row is gone". A TypeORM `save` of an entity read earlier is not that: it
 * writes back every column a concurrent writer changed since the read, and inserts the row again
 * when it was deleted meanwhile. Each case lets a concurrent writer commit between the service's
 * read and its write - the writer runs from inside the service's own repository call, so the
 * interleaving is deterministic (never a sleep) - and asserts what the row holds afterwards.
 *
 * And the admin flag's removal, end to end: the person's sessions end with it, so an access token
 * minted while they held the flag authenticates nothing at `/api/auth/verify` afterwards.
 *
 * GATED ON `CORE_IT_DATABASE_URL`, like the other integration files; the `boot-nest-apps` job in
 * `ci.yml` sets it. It needs no existing schema: the tables are created from their entities in a
 * throwaway schema, dropped at the end.
 *
 *   CORE_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- user-write-gone.integration
 */
import { ConflictException, Logger } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { DataSource, Repository } from 'typeorm';
import { AuthSession } from '../auth/entities/auth-session.entity';
import { DeviceRevokedSession } from '../auth/entities/device-revoked-session.entity';
import { AuthSessionsService } from '../auth/auth-sessions.service';
import { SessionPushEndService } from '../auth/session-push-end.service';
import { AuthController } from '../auth/auth.controller';
import { UsersController } from './users.controller';
import { User } from './entities/user.entity';
import { ProfileChange } from './entities/profile-change.entity';
import { AdminFlagChange } from './entities/admin-flag-change.entity';
import { ProfileCorrectionRequest } from './entities/profile-correction-request.entity';
import { UsersService } from './users.service';
import { AccountSuspensionService } from './account-suspension.service';
import { ProfileEditService } from './profile-edit.service';
import type { MiconnectEditorClient } from './miconnect-editor.client';
import type { ReaderFeedPagesClient } from './reader-feed-pages.client';
import type { UserBlocksService } from './user-blocks.service';
import { UserRowGoneError } from './user-write';
import { NotepadChangedException, NotepadMovedException, notepadDigest } from './notepad';
import { applyMigrationsShaping } from '../testing/migrations.it-fixture';
import { createGridTables } from '../testing/grid.it-fixture';

jest.mock('axios');

const URL = process.env.CORE_IT_DATABASE_URL;
const JWT_SECRET = 'user-write-it-secret';
const maybe = URL ? describe : describe.skip;

const PROFILE = {
  miconnectUuid: '11111111-2222-3333-4444-555555555555',
  campus: 'gardanne' as const,
  cursus: [{ formation: 'ISMIN' as const, promo: 2024 }],
  posts: ['ME' as const],
  alumniLinked: null,
  mailClass: 'none' as const,
};
const EDIT = { ...PROFILE, firstName: 'Camille', lastName: 'Durand' };
/** The notepad every seeded account holds, in its pre-encryption plaintext form. */
const LEGACY_NOTE = 'written before encryption';

/** The repository calls a service makes on the user rows: a read, or one of three writes. */
const READS = ['findOne'] as const;
const WRITES = ['update', 'save', 'query'] as const;

maybe('a user write against PostgreSQL', () => {
  const schema = `user_write_it_${Math.random().toString(36).slice(2, 10)}`;
  let ds: DataSource;
  let users: Repository<User>;
  let service: UsersService;
  let profiles: ProfileEditService;
  let sessions: AuthSessionsService;
  let usersRoute: UsersController;
  let auth: AuthController;
  let seq = 0;
  const env = { ...process.env };

  /** The headers `/api/auth/verify` hands nginx for this bearer token. */
  const verify = async (token: string): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {};
    const res = {
      set: (k: string, v: string) => (headers[k] = v),
      status: () => ({ send: () => undefined, json: () => undefined }),
    } as unknown as Response;
    // `get` as Express answers it: verify reads `x-original-uri` through it (the socket credential).
    const reqHeaders: Record<string, string> = { authorization: `Bearer ${token}` };
    const req = {
      headers: reqHeaders,
      get: (name: string) => reqHeaders[name.toLowerCase()],
    } as unknown as Request;
    await auth.verify(req, res);
    return headers;
  };

  /**
   * A fresh account per case: an admin with a name, a profile, a notepad written before encryption
   * (a notepad route answers `NOTEPAD_MOVED` to an account holding none) and no notepad key.
   */
  const seed = async (): Promise<string> => {
    const id = `it-user-${++seq}`;
    await users.insert({
      id,
      displayName: 'Old Name',
      admin: true,
      ...PROFILE,
      promo: 2024,
      notes: LEGACY_NOTE,
    });
    return id;
  };
  const rowOf = (id: string) => users.findOne({ where: { id } });
  /** What an account erasure does to the row: `DELETE FROM users` (`CORE_ERASURE_STATEMENTS`). */
  const erase = (id: string) => ds.query(`DELETE FROM users WHERE id = $1`, [id]);
  /** The admin revoke, as the admin route makes it. */
  const revoke = (id: string) => service.setAdmin(id, false, 'it-other-admin');

  /**
   * Runs `hook` once, at the first moment a concurrent writer can land between the service's read
   * and its write: right after its next read of a user row has answered, or right before its next
   * write when it reads nothing first. Every spy is gone before `hook` runs, so the hook's own calls
   * are real. Answers whether it ran, so a case proves its interleaving happened.
   */
  const interleave = (hook: () => Promise<unknown>): (() => boolean) => {
    let ran = false;
    const spies: jest.SpyInstance[] = [];
    const fire = async () => {
      for (const s of spies) s.mockRestore();
      ran = true;
      await hook();
    };
    const target = users as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    for (const m of READS) {
      const original = target[m].bind(users);
      spies.push(
        jest.spyOn(users, m).mockImplementation((async (...args: unknown[]) => {
          const answer = await original(...args);
          await fire();
          return answer;
        }) as never)
      );
    }
    for (const m of WRITES) {
      const original = target[m].bind(users);
      spies.push(
        jest.spyOn(users, m).mockImplementation((async (...args: unknown[]) => {
          await fire();
          return original(...args);
        }) as never)
      );
    }
    // A flag write reads nothing and writes through a transaction's own repository, so the
    // transaction is its first observable step.
    const transaction = ds.transaction.bind(ds) as (...a: unknown[]) => Promise<unknown>;
    spies.push(
      jest.spyOn(ds, 'transaction').mockImplementation((async (...args: unknown[]) => {
        await fire();
        return transaction(...args);
      }) as never)
    );
    return () => ran;
  };

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    const admin = new DataSource({ type: 'postgres', url: URL });
    await admin.initialize();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.destroy();
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        User,
        ProfileChange,
        AdminFlagChange,
        ProfileCorrectionRequest,
        AuthSession,
        DeviceRevokedSession,
      ],
      synchronize: true,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await createGridTables(ds);
    users = ds.getRepository(User);
    const blocks = { invisibleUserIdsFor: async () => [] } as unknown as UserBlocksService;
    service = new UsersService(users, ds, blocks);
    // authentik answers and accepts every write: only Canari's row is under test here.
    const editor = {
      assertAvailable: () => undefined,
      findUserByUuid: async () => ({ pk: 1, attributes: {} }),
      writeUser: async () => undefined,
    } as unknown as MiconnectEditorClient;
    profiles = new ProfileEditService(users, ds, editor, {
      dropFor: async () => undefined,
    } as unknown as ReaderFeedPagesClient);

    // `session_push_endings`, as production gets it (every session end records into it): from EVERY
    // migration that shapes it. `auth_sessions` comes from its entity.
    await applyMigrationsShaping(ds, 'session_push_endings', 2);
    const axios = jest.requireMock('axios') as { delete: jest.Mock };
    axios.delete = jest.fn().mockResolvedValue({ data: { removed: 0 } });
    sessions = new AuthSessionsService(
      ds.getRepository(AuthSession),
      new SessionPushEndService(ds),
      ds.getRepository(DeviceRevokedSession)
    );
    const erasure = { erasureState: async () => 'none' };
    const unused = {} as never;
    usersRoute = new UsersController(
      service,
      unused,
      unused,
      profiles,
      unused,
      erasure as never,
      sessions,
      unused,
      unused,
      unused
    );
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.NODE_ENV = 'test';
    process.env.ALLOW_INSECURE_COOKIES = 'false';
    const platform = { getConfig: async () => ({}), isAccessBlockedByMaintenance: () => false };
    auth = new AuthController(
      service,
      platform as never,
      sessions,
      { enabled: false } as never,
      erasure as never,
      unused,
      {} as never, // HandoffService: no handoff route here
      new AccountSuspensionService(ds)
    );
  }, 60_000);

  afterAll(async () => {
    process.env = { ...env };
    jest.restoreAllMocks();
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
  }, 60_000);

  /** Each user write, run against a row a concurrent writer changes or deletes under it. */
  const WRITERS: Array<[string, (id: string) => Promise<unknown>]> = [
    ['a notepad save', (id) => service.setNotes(id, 'CIPHERTEXT')],
    ['a first notepad key', (id) => service.getOrCreateNotesKey(id)],
    ['a profile write', (id) => service.update(id, { bio: 'hello' })],
    [
      'a sign-in refreshing its claims',
      (id) => service.findOrCreateFromOidc(id, 'New Name', null, null, PROFILE),
    ],
    ['an admin profile edit', (id) => profiles.applyEdit(id, 'it-admin', EDIT)],
    ['an admin flag write', (id) => service.setAdmin(id, true, 'it-other-admin')],
  ];

  // The admin flag write is the revoke's own column, so the revoke case is meaningless for it.
  it.each(WRITERS.filter(([name]) => name !== 'an admin flag write'))(
    '%s across a revoke leaves the flag revoked',
    async (_name, write) => {
      const id = await seed();
      const ran = interleave(() => revoke(id));
      await write(id);
      expect(ran()).toBe(true);
      expect((await rowOf(id))?.admin).toBe(false);
    }
  );

  it.each(WRITERS)('%s across an erasure is refused and leaves no row', async (_name, write) => {
    const id = await seed();
    const ran = interleave(() => erase(id));
    const outcome = await write(id).then(
      () => 'written',
      (e: unknown) => e
    );
    expect(ran()).toBe(true);
    expect(outcome).toBeInstanceOf(UserRowGoneError);
    expect(await rowOf(id)).toBeNull();
    expect(await ds.getRepository(ProfileChange).count({ where: { userId: id } })).toBe(0);
  });

  it('two first notepad key calls answer the same key, and it is the stored one', async () => {
    const id = await seed();
    let inner: string | undefined;
    const ran = interleave(async () => {
      inner = await service.getOrCreateNotesKey(id);
    });
    const outer = await service.getOrCreateNotesKey(id);
    expect(ran()).toBe(true);
    expect(inner).toMatch(/^[0-9a-f]{64}$/);
    expect(outer).toBe(inner);
    expect((await rowOf(id))?.notesKey).toBe(inner);
  });

  it('a move deletes the notepad it names, its plaintext and its key, in one statement', async () => {
    const id = await seed();
    await service.getOrCreateNotesKey(id);
    await service.moveNotes(id, notepadDigest(LEGACY_NOTE));
    expect(await rowOf(id)).toMatchObject({ notes: null, notesCiphertext: null, notesKey: null });
    // The routes have retired for this account: nothing read, nothing written, no key minted.
    await expect(service.getNotes(id)).rejects.toBeInstanceOf(NotepadMovedException);
    await expect(service.setNotes(id, 'CIPHERTEXT')).rejects.toBeInstanceOf(NotepadMovedException);
    await expect(service.getOrCreateNotesKey(id)).rejects.toBeInstanceOf(NotepadMovedException);
    expect((await rowOf(id))?.notesCiphertext).toBeNull();
  });

  it("a save landing between a move's read and its delete keeps the notepad", async () => {
    const id = await seed();
    const ran = interleave(() => service.setNotes(id, 'SAVED SINCE'));
    const outcome = await service.moveNotes(id, notepadDigest(LEGACY_NOTE)).then(
      () => 'moved',
      (e: unknown) => e
    );
    expect(ran()).toBe(true);
    expect(outcome).toBeInstanceOf(NotepadChangedException);
    expect(await rowOf(id)).toMatchObject({ notesCiphertext: 'SAVED SINCE', notes: null });
  });

  it("removing the flag ends the person's sessions: a token minted before authenticates nothing", async () => {
    const id = await seed();
    const opened = await sessions.create(id);
    const token = jwt.sign(
      { sub: id, admin: true, type: 'access', sid: opened.sessionId },
      JWT_SECRET,
      {
        expiresIn: '1h',
      }
    );
    expect(await verify(token)).toMatchObject({ 'X-Logged-In': 'true', 'X-Global-Admin': 'true' });

    await usersRoute.setAdmin(id, 'it-other-admin', { admin: false });

    expect((await rowOf(id))?.admin).toBe(false);
    expect(await verify(token)).toMatchObject({
      'X-Logged-In': 'false',
      'X-Global-Admin': 'false',
    });
    expect(await ds.getRepository(AuthSession).count({ where: { userId: id } })).toBe(0);
  });

  it('a grant and a removal each leave ONE journal row, written with the flag', async () => {
    const id = await seed();
    await service.setAdmin(id, false, 'it-other-admin');
    await service.setAdmin(id, true, 'it-other-admin');
    const rows = await ds
      .getRepository(AdminFlagChange)
      .find({ where: { targetId: id }, order: { at: 'ASC', id: 'ASC' } });
    expect(rows.map((r) => [r.actorId, r.action])).toEqual([
      ['it-other-admin', 'removed'],
      ['it-other-admin', 'granted'],
    ]);
    expect((await rowOf(id))?.admin).toBe(true);
    expect(
      (await service.listAdminFlagChanges()).rows.filter((r) => r.targetId === id)
    ).toHaveLength(2);
  });

  it('the journal pages on (at, id): every row once, newest first, ties included', async () => {
    const id = await seed();
    // Five rows sharing ONE instant, so only the id can tell them apart, plus an older one.
    for (let i = 0; i < 5; i++) {
      await ds.query(
        `INSERT INTO admin_flag_changes ("actorId", "targetId", "action", "at")
         VALUES ('it-page-actor', $1, 'granted', '2026-12-01T10:00:00.123456Z')`,
        [id]
      );
    }
    await ds.query(
      `INSERT INTO admin_flag_changes ("actorId", "targetId", "action", "at")
       VALUES ('it-page-actor', $1, 'removed', '2026-11-30T10:00:00.000001Z')`,
      [id]
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await service.listAdminFlagChanges({ limit: 2, cursor });
      pages++;
      for (const r of page.rows) if (r.actorId === 'it-page-actor') seen.push(r.id);
      cursor = page.next ?? undefined;
    } while (cursor);
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(new Set(seen).size).toBe(6);
    expect(seen).toHaveLength(6);
    // Newest first: the five tied rows (descending id) before the older one.
    const tied = seen.slice(0, 5);
    expect([...tied].sort().reverse()).toEqual(tied);
    const rows = (await service.listAdminFlagChanges({ limit: 200 })).rows;
    expect(rows.find((r) => r.id === seen[5])?.action).toBe('removed');
    expect(rows.find((r) => r.id === seen[0])?.at).toBe('2026-12-01T10:00:00.123456Z');
  });

  it('the people list pages on (name, id): every account once, in order, unnamed first', async () => {
    const tag = `it-people-${++seq}`;
    // Three accounts sharing ONE name (only the id tells them apart), one unnamed, one admin.
    await users.insert([
      { id: `${tag}-c`, displayName: `${tag} Same`, admin: false },
      { id: `${tag}-a`, displayName: `${tag} Same`, admin: true },
      { id: `${tag}-b`, displayName: `${tag} Same`, admin: false },
      { id: `${tag}-z`, displayName: null, admin: false },
    ]);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.listPeople({ limit: 2, cursor });
      for (const r of page.rows) if (r.id.startsWith(tag)) seen.push(r.id);
      cursor = page.next ?? undefined;
    } while (cursor);
    expect(seen).toEqual([`${tag}-z`, `${tag}-a`, `${tag}-b`, `${tag}-c`]);
    const admins = await service.listPeople({ adminsOnly: true, limit: 200 });
    expect(admins.rows.filter((r) => r.id.startsWith(tag)).map((r) => r.id)).toEqual([`${tag}-a`]);
    const summary = await service.peopleSummary();
    expect(summary.total).toBeGreaterThanOrEqual(4);
    expect(summary.admins).toBeGreaterThanOrEqual(1);
    const names = await service.personNames([`${tag}-a`, 'it-nobody']);
    expect(names).toEqual([{ id: `${tag}-a`, displayName: `${tag} Same` }]);
  });

  it('a journal cursor this server did not write is a 400', async () => {
    await expect(service.listAdminFlagChanges({ cursor: 'not-a-cursor' })).rejects.toMatchObject({
      status: 400,
    });
    const forged = Buffer.from(JSON.stringify({ at: "x'; DROP TABLE users;--", id: 'y' })).toString(
      'base64url'
    );
    await expect(service.listAdminFlagChanges({ cursor: forged })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('a flag write on a row that is gone changes nothing and journals nothing', async () => {
    const id = await seed();
    await erase(id);
    await expect(service.setAdmin(id, false, 'it-other-admin')).rejects.toBeInstanceOf(
      UserRowGoneError
    );
    expect(await ds.getRepository(AdminFlagChange).count({ where: { targetId: id } })).toBe(0);
  });

  it('a journal write that fails rolls the flag back', async () => {
    const id = await seed();
    // An actor id past the column's 255 characters: the journal insert is the failing statement.
    await expect(service.setAdmin(id, false, 'x'.repeat(300))).rejects.toBeDefined();
    expect((await rowOf(id))?.admin).toBe(true);
    expect(await ds.getRepository(AdminFlagChange).count({ where: { targetId: id } })).toBe(0);
  });

  it('creating a user under an id that has a row is a conflict, and the row is left alone', async () => {
    const id = await seed();
    const outcome = await usersRoute.create({ id, displayName: 'Intruder' }).then(
      () => 'created',
      (e: unknown) => e
    );
    expect(outcome).toBeInstanceOf(ConflictException);
    expect(await rowOf(id)).toMatchObject({ displayName: 'Old Name', admin: true });
  });

  it('a write with nobody racing it still writes its columns', async () => {
    const id = await seed();
    await service.setNotes(id, 'CIPHERTEXT');
    await service.update(id, { bio: 'hello' });
    await service.setAdmin(id, false, 'it-other-admin');
    await service.findOrCreateFromOidc(id, 'New Name', null, null, PROFILE);
    expect(await rowOf(id)).toMatchObject({
      notesCiphertext: 'CIPHERTEXT',
      notes: null,
      bio: 'hello',
      admin: false,
      displayName: 'New Name',
    });
  });
});
