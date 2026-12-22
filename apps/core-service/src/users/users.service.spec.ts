import { HttpException, Logger } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { InvalidUserIdError } from './user-id';
import { UsersService } from './users.service';
import { NAME_SORT_GROUP, NAME_SORT_KEY } from './userSearch';
import type { UserBlocksService } from './user-blocks.service';
import { User } from './entities/user.entity';
import { AdminFlagChange } from './entities/admin-flag-change.entity';
import { UserRowGoneError } from './user-write';
import { BioErasureAccountBeingErasedError } from './bio-erasure.errors';
import {
  HELD_NOTEPAD_SQL,
  NotepadChangedException,
  NotepadMovedException,
  heldNotepad,
  notepadDigest,
} from './notepad';
import { REVIEW_COHORT_BOUNDARY, ReviewCohortBoundaryException } from '../review-cohort';
import { schoolMailDigestOf } from './school-mail-digest';
import {
  MAIL_SENDER_DAILY_CAP,
  MAIL_SENDER_DAILY_WARN,
  MailSenderVolume,
} from './mail-sender-volume';

/**
 * Blocking is exercised by `user-blocks.service.spec.ts`; here it only has to be present. An
 * account's blocks are erased with it by `AccountErasureService` (`CORE_ERASURE_STATEMENTS`).
 */
function makeBlocksStub() {
  return {
    invisibleUserIdsFor: jest.fn().mockResolvedValue([]),
  } as unknown as UserBlocksService;
}

/**
 * Focused tests for the parameter-tampering guard in `UsersService.search`.
 * Express query parsing can hand a `string[]` or object where a `string` is
 * declared; the guard must reject those before any string operation reaches the
 * fuzzy SQL matcher.
 */
describe('UsersService.search type guard', () => {
  function makeService() {
    const createQueryBuilder = jest.fn();
    const userRepository = {
      createQueryBuilder,
    } as unknown as Repository<User>;
    const dataSource = {} as DataSource;
    const service = new UsersService(userRepository, dataSource, makeBlocksStub());
    return { service, createQueryBuilder };
  }

  it('returns [] and never builds a query for an array-valued param', async () => {
    const { service, createQueryBuilder } = makeService();
    const result = await service.search(['a', 'b'] as unknown as string);
    expect(result).toEqual([]);
    expect(createQueryBuilder).not.toHaveBeenCalled();
  });

  it('returns [] and never builds a query for an object-valued param', async () => {
    const { service, createQueryBuilder } = makeService();
    const result = await service.search({ x: 1 } as unknown as string);
    expect(result).toEqual([]);
    expect(createQueryBuilder).not.toHaveBeenCalled();
  });

  it('returns [] for an empty string without building a query', async () => {
    const { service, createQueryBuilder } = makeService();
    const result = await service.search('');
    expect(result).toEqual([]);
    expect(createQueryBuilder).not.toHaveBeenCalled();
  });
});

/**
 * The batch read names an Alumni duplicate waiting for its merge (D56), so a roster-fed mention
 * list can leave it out as the search does: `merging: true` on that row and nowhere else.
 */
describe('UsersService.findManyPublic merging duplicates', () => {
  function makeService(users: Partial<User>[], merging: string[]) {
    const qb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(merging.map((id) => ({ id }))),
    };
    const userRepository = {
      find: jest.fn().mockResolvedValue(users),
      createQueryBuilder: jest.fn().mockReturnValue(qb),
    } as unknown as Repository<User>;
    return { service: new UsersService(userRepository, {} as DataSource, makeBlocksStub()), qb };
  }

  it('marks the duplicate of an open merge and only that row', async () => {
    const { service } = makeService([{ id: 'dup' }, { id: 'target' }], ['dup']);
    const out = await service.findManyPublic(['dup', 'target']);
    expect(out.find((u) => u.id === 'dup')?.merging).toBe(true);
    expect(out.find((u) => u.id === 'target')).not.toHaveProperty('merging');
  });

  it('asks for the OPEN merges only', async () => {
    const { service, qb } = makeService([{ id: 'a' }], []);
    await service.findManyPublic(['a']);
    expect(String(qb.andWhere.mock.calls[0][0])).toContain('"completedAt" IS NULL');
  });
});

/**
 * The notepad is stored as opaque ciphertext under a per-user key, and is RETIRED into "Mes notes"
 * (`notepad.ts`). These cover what would silently defeat either: leaking the legacy plaintext once
 * an encrypted copy exists, regenerating the key on every read, writing or minting for a notepad
 * that has moved, and deleting a notepad other than the one the mover read.
 */
describe('UsersService notepad', () => {
  /**
   * One stored row. `query` plays the three statements the service writes in PostgreSQL's
   * `[rows, count]` shape - the key's `COALESCE`, the conditional save and the conditional move -
   * against that row, with `HELD_NOTEPAD_SQL`'s rule (ciphertext, else legacy plaintext, '' = none).
   */
  function makeService(user: Partial<User>) {
    const stored = { id: 'u1', ...user } as User;
    let gone = false;
    const save = jest.fn();
    const held = () => (gone ? '' : heldNotepad(stored));
    const query = jest.fn(async (sql: string, params: string[]) => {
      if (gone) return [[], 0];
      if (sql.includes('COALESCE("notesKey"')) {
        stored.notesKey = stored.notesKey ?? params[1];
        return [[{ notesKey: stored.notesKey }], 1];
      }
      if (sql.includes('SET "notesCiphertext" = $2')) {
        if (!held()) return [[], 0];
        stored.notesCiphertext = params[1];
        stored.notes = null;
        return [[{ id: 'u1' }], 1];
      }
      if (sql.includes('"notesKey" = NULL')) {
        if (held() !== params[1]) return [[], 0];
        stored.notes = null;
        stored.notesCiphertext = null;
        stored.notesKey = null;
        return [[{ id: 'u1' }], 1];
      }
      throw new Error(`unexpected statement: ${sql}`);
    });
    const findOne = jest.fn(async () => (gone ? null : { ...stored }));
    const userRepository = { findOne, save, query } as unknown as Repository<User>;
    const service = new UsersService(userRepository, {} as DataSource, makeBlocksStub());
    return { service, stored, save, query, findOne, erase: () => (gone = true) };
  }

  it('returns the ciphertext and hides the legacy plaintext once one exists', async () => {
    const { service } = makeService({ notesCiphertext: 'AAAA', notes: 'my bank pin' });
    await expect(service.getNotes('u1')).resolves.toEqual({
      ciphertext: 'AAAA',
      legacyNotes: '',
    });
  });

  it('hands back the legacy plaintext only while nothing encrypted exists', async () => {
    const { service } = makeService({ notes: 'written before encryption' });
    await expect(service.getNotes('u1')).resolves.toEqual({
      ciphertext: '',
      legacyNotes: 'written before encryption',
    });
  });

  it('answers NOTEPAD_MOVED to a read when no notepad is held', async () => {
    const { service } = makeService({ notesCiphertext: '', notes: null });
    await expect(service.getNotes('u1')).rejects.toBeInstanceOf(NotepadMovedException);
    await expect(service.getNotes('u1')).rejects.toMatchObject({
      response: { code: 'NOTEPAD_MOVED' },
      status: 410,
    });
  });

  it('answers whether a notepad is held without refusing when none is', async () => {
    const none = makeService({ notesCiphertext: '', notes: null });
    await expect(none.service.notepadHeld('u1')).resolves.toEqual({ held: false });
    const cipher = makeService({ notesCiphertext: 'AAAA' });
    await expect(cipher.service.notepadHeld('u1')).resolves.toEqual({ held: true });
    const legacy = makeService({ notes: 'written before encryption' });
    await expect(legacy.service.notepadHeld('u1')).resolves.toEqual({ held: true });
  });

  it('drops the plaintext when a ciphertext is saved over a held notepad', async () => {
    const { service, stored, query, save } = makeService({ notes: 'my bank pin', admin: false });
    await service.setNotes('u1', 'BBBB');
    expect(stored.notesCiphertext).toBe('BBBB');
    expect(stored.notes).toBeNull();
    // ONE statement, conditioned on a notepad still held, naming the two notepad columns only.
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain(`AND ${HELD_NOTEPAD_SQL} IS NOT NULL`);
    expect(save).not.toHaveBeenCalled();
  });

  it('creates no notepad: a save with none held is NOTEPAD_MOVED and writes nothing', async () => {
    const { service, stored } = makeService({});
    await expect(service.setNotes('u1', 'BBBB')).rejects.toBeInstanceOf(NotepadMovedException);
    expect(stored.notesCiphertext).toBeUndefined();
  });

  it('refuses a notepad write to a row that is gone, and writes nothing', async () => {
    const { service, erase, findOne, save } = makeService({ notesCiphertext: 'AAAA' });
    // Read before the erasure, written after it.
    findOne.mockImplementationOnce(async () => ({ id: 'u1', notesCiphertext: 'AAAA' }) as User);
    erase();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(service.setNotes('u1', 'BBBB')).rejects.toBeInstanceOf(UserRowGoneError);
    expect(save).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('generates a 32-byte hex key once for a held notepad, then returns the same one', async () => {
    const { service, query, save } = makeService({ notes: 'legacy' });
    const key = await service.getOrCreateNotesKey('u1');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('COALESCE("notesKey"');

    // A second read must not rotate the key: every stored note would be lost.
    await expect(service.getOrCreateNotesKey('u1')).resolves.toBe(key);
    expect(query).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('serves and mints no key when no notepad is held', async () => {
    const { service, query } = makeService({ notesKey: 'k'.repeat(64) });
    await expect(service.getOrCreateNotesKey('u1')).rejects.toBeInstanceOf(NotepadMovedException);
    expect(query).not.toHaveBeenCalled();
  });

  it('answers the key another first call stored, not the one it minted', async () => {
    const { service, stored, findOne } = makeService({ notes: 'legacy' });
    // This call read the row before the other call's key landed.
    findOne.mockImplementationOnce(async () => {
      const answer = { ...stored };
      stored.notesKey = 'k'.repeat(64);
      return answer;
    });
    await expect(service.getOrCreateNotesKey('u1')).resolves.toBe('k'.repeat(64));
    expect(stored.notesKey).toBe('k'.repeat(64));
  });

  it('mints no key for a row that is gone', async () => {
    const { service, erase, findOne } = makeService({ notes: 'legacy' });
    findOne.mockImplementationOnce(async () => ({ id: 'u1', notes: 'legacy' }) as User);
    erase();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(service.getOrCreateNotesKey('u1')).rejects.toBeInstanceOf(UserRowGoneError);
    warn.mockRestore();
  });

  describe('the move into "Mes notes"', () => {
    it('deletes the notepad, its legacy plaintext and its key when the digest names it', async () => {
      const { service, stored } = makeService({ notesCiphertext: 'AAAA', notesKey: 'k' });
      await service.moveNotes('u1', notepadDigest('AAAA'));
      expect(stored.notesCiphertext).toBeNull();
      expect(stored.notes).toBeNull();
      expect(stored.notesKey).toBeNull();
      // Every route has retired for this account now.
      await expect(service.getNotes('u1')).rejects.toBeInstanceOf(NotepadMovedException);
    });

    it('moves a legacy plaintext notepad by the digest of the plaintext served', async () => {
      const { service, stored } = makeService({ notes: 'written before encryption' });
      await service.moveNotes('u1', notepadDigest('written before encryption'));
      expect(stored.notes).toBeNull();
    });

    it('deletes nothing when the digest names another notepad (saved since its read)', async () => {
      const { service, stored, query } = makeService({ notesCiphertext: 'NEWER' });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await expect(service.moveNotes('u1', notepadDigest('OLDER'))).rejects.toMatchObject({
        response: { code: 'NOTEPAD_CHANGED' },
        status: 409,
      });
      expect(stored.notesCiphertext).toBe('NEWER');
      expect(query).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('deletes nothing when a save lands between the read and the conditional delete', async () => {
      const { service, stored, findOne } = makeService({ notesCiphertext: 'AAAA' });
      // The mover's read sees AAAA; an older build's save lands before its statement runs.
      findOne.mockImplementationOnce(async () => {
        const answer = { ...stored };
        stored.notesCiphertext = 'SAVED';
        return answer;
      });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await expect(service.moveNotes('u1', notepadDigest('AAAA'))).rejects.toBeInstanceOf(
        NotepadChangedException
      );
      expect(stored.notesCiphertext).toBe('SAVED');
      warn.mockRestore();
    });

    it('answers NOTEPAD_MOVED to a second mover: another device moved it first', async () => {
      const { service } = makeService({ notesCiphertext: 'AAAA' });
      await service.moveNotes('u1', notepadDigest('AAAA'));
      await expect(service.moveNotes('u1', notepadDigest('AAAA'))).rejects.toBeInstanceOf(
        NotepadMovedException
      );
    });
  });
});

/** The admin flag is ONE column update plus its journal row, in one transaction. */
describe('UsersService.setAdmin', () => {
  const make = (suspended = false) => {
    const query = jest
      .fn()
      .mockResolvedValue([{ suspendedAt: suspended ? new Date('2026-12-20T10:00:00Z') : null }]);
    const update = jest
      .fn()
      .mockResolvedValueOnce({ affected: 1 })
      .mockResolvedValueOnce({ affected: 0 });
    const findOne = jest.fn();
    const save = jest.fn();
    const insert = jest.fn().mockResolvedValue(undefined);
    const manager = {
      getRepository: () => ({ update, findOne, save }),
      insert,
      query,
    };
    const dataSource = {
      transaction: jest.fn(async (fn: (m: typeof manager) => unknown) => fn(manager)),
    } as unknown as DataSource;
    const service = new UsersService({} as Repository<User>, dataSource, makeBlocksStub());
    return { service, update, findOne, save, insert, query };
  };

  it('updates the flag alone, keyed by the id, and answers 404 for a row that is gone', async () => {
    const { service, update, findOne, save } = make();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await service.setAdmin('u1', false, 'a1');
    expect(update).toHaveBeenCalledWith({ id: 'u1' }, { admin: false });
    await expect(service.setAdmin('u2', true, 'a1')).rejects.toBeInstanceOf(UserRowGoneError);
    expect(findOne).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('journals the change with the actor, and journals nothing for a row that is gone', async () => {
    const { service, insert } = make();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await service.setAdmin('u1', false, 'a1');
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(AdminFlagChange, {
      actorId: 'a1',
      targetId: 'u1',
      action: 'removed',
    });
    await expect(service.setAdmin('u2', true, 'a1')).rejects.toBeInstanceOf(UserRowGoneError);
    expect(insert).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

/** A suspended account is never granted the administrator flag (a suspension is refused for an admin). */
describe('UsersService.setAdmin and a suspended target', () => {
  it('refuses a grant to a suspended account, under the row lock, and writes and journals nothing', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const query = jest.fn().mockResolvedValue([{ suspendedAt: new Date('2026-12-20T10:00:00Z') }]);
    const update = jest.fn();
    const insert = jest.fn();
    const manager = { getRepository: () => ({ update }), insert, query };
    const dataSource = {
      transaction: jest.fn(async (fn: (m: typeof manager) => unknown) => fn(manager)),
    } as unknown as DataSource;
    const service = new UsersService({} as Repository<User>, dataSource, makeBlocksStub());

    await expect(service.setAdmin('u1', true, 'a1')).rejects.toMatchObject({
      response: { code: 'ADMIN_OF_SUSPENDED' },
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FOR UPDATE'), ['u1']);
    expect(update).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('still removes the flag of a suspended account (nothing to protect, and it needs no read)', async () => {
    const query = jest.fn();
    const update = jest.fn().mockResolvedValue({ affected: 1 });
    const insert = jest.fn().mockResolvedValue(undefined);
    const manager = { getRepository: () => ({ update }), insert, query };
    const dataSource = {
      transaction: jest.fn(async (fn: (m: typeof manager) => unknown) => fn(manager)),
    } as unknown as DataSource;
    const service = new UsersService({} as Repository<User>, dataSource, makeBlocksStub());

    await service.setAdmin('u1', false, 'a1');

    expect(query).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({ id: 'u1' }, { admin: false });
  });
});

/** A profile write names the fields it was given, and answers the row as it now stands. */
describe('UsersService.update', () => {
  it('writes only the given fields, never a save of the row read', async () => {
    const stored = { id: 'u1', bio: 'old', admin: false } as User;
    const update = jest.fn(async (_w: unknown, patch: Partial<User>) => {
      Object.assign(stored, patch);
      return { affected: 1 };
    });
    const save = jest.fn();
    const userRepository = {
      update,
      save,
      findOne: jest.fn(async () => ({ ...stored })),
    } as unknown as Repository<User>;
    const service = new UsersService(userRepository, {} as DataSource, makeBlocksStub());
    await expect(service.update('u1', { bio: 'new' })).resolves.toMatchObject({ bio: 'new' });
    expect(update).toHaveBeenCalledWith({ id: 'u1' }, { bio: 'new' });
    expect(save).not.toHaveBeenCalled();
  });

  it('answers 404 for a row that is gone, and writes nothing', async () => {
    const save = jest.fn();
    const userRepository = {
      update: jest.fn().mockResolvedValue({ affected: 0 }),
      save,
      findOne: jest.fn(),
    } as unknown as Repository<User>;
    const service = new UsersService(userRepository, {} as DataSource, makeBlocksStub());
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(service.update('u1', { bio: 'new' })).rejects.toBeInstanceOf(UserRowGoneError);
    expect(save).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('UsersService.eraseBio', () => {
  const record = {
    actorId: 'actor-1',
    actorRole: 'bde-moderator' as const,
    reason: 'insult',
    place: { kind: 'bde', name: 'BDE SE' },
    reasonShown: true,
  };

  /** A DataSource whose transaction runs on a manager holding `bio` for `u1` (or no row at all). */
  function make(bio: string | null | undefined, affected = 1, pendingErasure = 0) {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('pg_advisory_xact_lock')) return [];
      if (sql.includes('account_erasure_jobs')) return [{ pending: pendingErasure, blocked: 0 }];
      return bio === undefined ? [] : [{ bio }];
    });
    const save = jest.fn(async (_e: unknown, row: unknown) => row);
    const update = jest.fn().mockResolvedValue({ affected });
    const manager = {
      query,
      save,
      create: jest.fn((_e: unknown, row: unknown) => row),
      getRepository: jest.fn(() => ({ update })),
    };
    const dataSource = {
      transaction: jest.fn(async (fn: (m: typeof manager) => unknown) => fn(manager)),
    } as unknown as DataSource;
    return {
      service: new UsersService({} as Repository<User>, dataSource, makeBlocksStub()),
      query,
      save,
      update,
    };
  }

  it('records the erased text, actor, role and reason, and sets the bio to NULL, in ONE transaction', async () => {
    const { service, save, update, query } = make('an offensive bio');
    await expect(service.eraseBio('u1', record)).resolves.toBe(true);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FOR UPDATE'), ['u1']);
    // THE RACE: the per-subject erasure lock comes FIRST, then the erasure state, then the row.
    const order = query.mock.calls.map(([sql]) => sql);
    expect(order[0]).toContain('pg_advisory_xact_lock');
    expect(order[1]).toContain('account_erasure_jobs');
    expect(order[2]).toContain('FOR UPDATE');
    expect((query.mock.calls[0] as unknown[])[1]).toEqual(['account-erasure:u1']);
    expect(save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        targetUserId: 'u1',
        actorUserId: 'actor-1',
        actorRole: 'bde-moderator',
        erasedBio: 'an offensive bio',
        reason: 'insult',
        // The place the moderator acted from is kept WITH the act: the notice never re-resolves it.
        placeKind: 'bde',
        placeName: 'BDE SE',
        reasonShown: true,
      })
    );
    expect(update).toHaveBeenCalledWith({ id: 'u1' }, { bio: null });
  });

  it('records NOTHING while the account is being erased (409), and never reads the bio', async () => {
    const { service, save, update, query } = make('text', 1, 1);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await expect(service.eraseBio('u1', record)).rejects.toBeInstanceOf(
      BioErasureAccountBeingErasedError
    );
    expect(save).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(query.mock.calls.some(([sql]) => sql.includes('FOR UPDATE'))).toBe(false);
    log.mockRestore();
  });

  it('writes nothing for a bio already empty', async () => {
    for (const empty of [null, '', '  ']) {
      const { service, save, update } = make(empty);
      await expect(service.eraseBio('u1', record)).resolves.toBe(false);
      expect(save).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('answers 404 for a row that is gone, and records nothing', async () => {
    const { service, save } = make(undefined);
    await expect(service.eraseBio('u1', record)).rejects.toBeInstanceOf(UserRowGoneError);
    expect(save).not.toHaveBeenCalled();
  });

  it('fails as a whole when the update finds no row (the transaction rolls the record back)', async () => {
    const { service } = make('text', 0);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(service.eraseBio('u1', record)).rejects.toBeInstanceOf(UserRowGoneError);
    warn.mockRestore();
  });
});

/**
 * The MiConnect profile is REPLACED at every sign-in (WP3): a claim that vanished at authentik must
 * clear the column, and `promo`/`formation` follow the first cursus entry.
 */
describe('UsersService.create - the administrator mint point', () => {
  it.each(['Élise', 'alice:dev', ''])('refuses an id that is not mintable (%j)', async (id) => {
    const save = jest.fn();
    const userRepository = {
      create: jest.fn().mockImplementation((u: Partial<User>) => u),
      save,
    } as unknown as Repository<User>;
    const service = new UsersService(userRepository, {} as DataSource, makeBlocksStub());
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await expect(service.create({ id } as never)).rejects.toBeInstanceOf(InvalidUserIdError);
    expect(save).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('UsersService.findOrCreateFromOidc profile', () => {
  const profile = {
    miconnectUuid: 'uuid-1',
    campus: 'gardanne' as const,
    cursus: [{ formation: 'ISMIN', promo: 2025 }],
    posts: ['ALUMNI' as const],
    alumniLinked: null,
    mailClass: 'none' as const,
  };

  function makeService(existing: Partial<User> | null, affected = 1) {
    const save = jest.fn().mockImplementation(async (u: User) => u);
    const update = jest.fn().mockResolvedValue({ affected });
    const userRepository = {
      findOne: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockImplementation((u: Partial<User>) => u),
      save,
      update,
    } as unknown as Repository<User>;
    const service = new UsersService(userRepository, {} as DataSource, makeBlocksStub());
    return { service, save, update };
  }

  it('accuses a sign-in that takes away the campus or the whole cursus (no space left)', async () => {
    const stored = { id: 's1', displayName: 'A B', ...profile, promo: 2025, formation: 'ISMIN' };
    const { service } = makeService(stored);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', {
        miconnectUuid: 'uuid-1',
        campus: null,
        cursus: [],
        posts: [],
        alumniLinked: null,
        mailClass: 'none',
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[OIDC_PROFILE_SHRANK]'));
      warn.mockClear();
      // A change that keeps a campus and a cursus is not one.
      const { service: other } = makeService(stored);
      await other.findOrCreateFromOidc('s1', 'A B', 'A', 'B', {
        ...profile,
        campus: 'saint-etienne',
      });
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('[OIDC_PROFILE_SHRANK]'));
    } finally {
      warn.mockRestore();
    }
  });

  it('creates an account carrying the profile and the derived promo/formation', async () => {
    const { service, save } = makeService(null);
    await service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', profile);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ ...profile, promo: 2025, formation: 'ISMIN' })
    );
  });

  it('replaces the stored profile, and clears what the provider stopped sending', async () => {
    const stored = {
      id: 's1',
      displayName: 'A B',
      firstName: 'A',
      lastName: 'B',
      ...profile,
      promo: 2025,
      formation: 'ISMIN',
    };
    const { service, save, update } = makeService(stored);
    const user = await service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', {
      miconnectUuid: 'uuid-1',
      campus: 'saint-etienne',
      cursus: [],
      posts: ['EMSE'],
      alumniLinked: false,
      mailClass: 'student',
    });
    // The changed claims as one column update; the row read is never saved back.
    expect(save).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({ id: 's1' }, expect.not.objectContaining({ admin: true }));
    expect(Object.keys(update.mock.calls[0][1]).sort()).toEqual(
      [
        'alumniLinked',
        'campus',
        'cursus',
        'formation',
        'mailClass',
        'miconnectUuid',
        'posts',
        'promo',
      ].sort()
    );
    expect(user).toMatchObject({
      campus: 'saint-etienne',
      cursus: [],
      posts: ['EMSE'],
      promo: null,
      formation: null,
    });
  });

  it('refreshes the mail class at each sign-in, the class and never an address', async () => {
    const stored = { id: 's1', displayName: 'A B', ...profile, promo: 2025, formation: 'ISMIN' };
    const { service, update } = makeService(stored);
    await service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', { ...profile, mailClass: 'student' });
    expect(update).toHaveBeenCalledWith(
      { id: 's1' },
      expect.objectContaining({ mailClass: 'student' })
    );
    // And a claim for the OTHER class moves it: the mapping's answer, when there is one, is applied.
    const back = makeService({ ...stored, mailClass: 'student' });
    await back.service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', {
      ...profile,
      mailClass: 'staff',
    });
    expect(back.update).toHaveBeenCalledWith(
      { id: 's1' },
      expect.objectContaining({ mailClass: 'staff' })
    );
  });

  it('never downgrades a known class to none on one sign-in without the claim, and accuses it', async () => {
    // A CAS student whose claim vanished once (an edited e-mail, a mapping that threw) keeps the tab.
    const stored = {
      id: 's1',
      displayName: 'A B',
      firstName: 'A',
      lastName: 'B',
      ...profile,
      mailClass: 'student' as const,
      promo: 2025,
      formation: 'ISMIN',
    };
    const { service, update } = makeService(stored);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const user = await service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', profile);
      expect(update).not.toHaveBeenCalled();
      expect(user.mailClass).toBe('student');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[MAIL_CLASS_KEPT]'));
    } finally {
      warn.mockRestore();
    }
    // An account that never had a class (NULL) does get `none`: the one sign-in that can know it.
    const fresh = makeService({ ...stored, mailClass: null });
    await fresh.service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', profile);
    expect(fresh.update).toHaveBeenCalledWith(
      { id: 's1' },
      expect.objectContaining({ mailClass: 'none' })
    );
  });

  it('keeps the school-mail digest with a kept class: the claim vanished, the address did not', async () => {
    const stored = {
      id: 's1',
      displayName: 'A B',
      firstName: 'A',
      lastName: 'B',
      ...profile,
      mailClass: 'student' as const,
      schoolMailDigest: 'd'.repeat(64),
      promo: 2025,
      formation: 'ISMIN',
    };
    const { service, update } = makeService(stored);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const user = await service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', {
        ...profile,
        schoolMailDigest: null,
      });
      expect(update).not.toHaveBeenCalled();
      expect(user.schoolMailDigest).toBe('d'.repeat(64));
    } finally {
      warn.mockRestore();
    }
  });

  it('writes the school-mail digest with the class, and leaves it when the sign-in has none', async () => {
    const stored = { id: 's1', displayName: 'A B', ...profile, promo: 2025, formation: 'ISMIN' };
    const { service, update } = makeService(stored);
    await service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', {
      ...profile,
      mailClass: 'student',
      schoolMailDigest: 'd'.repeat(64),
    });
    expect(update).toHaveBeenCalledWith(
      { id: 's1' },
      expect.objectContaining({ mailClass: 'student', schoolMailDigest: 'd'.repeat(64) })
    );
    // A sign-in that could not compute it (no key) says nothing about it: never cleared.
    const keyless = makeService({ ...stored, schoolMailDigest: 'd'.repeat(64) });
    await keyless.service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', {
      ...profile,
      campus: 'saint-etienne',
    });
    expect(keyless.update.mock.calls[0][1]).not.toHaveProperty('schoolMailDigest');
    // An unchanged digest is no change at all.
    const same = makeService({ ...stored, mailClass: 'student', schoolMailDigest: 'd'.repeat(64) });
    await same.service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', {
      ...profile,
      mailClass: 'student',
      schoolMailDigest: 'd'.repeat(64),
    });
    expect(same.update).not.toHaveBeenCalled();
  });

  it('leaves the stored class alone when the sign-in carried none (scope not granted)', async () => {
    const stored = {
      id: 's1',
      displayName: 'A B',
      firstName: 'A',
      lastName: 'B',
      ...profile,
      mailClass: 'student' as const,
      promo: 2025,
      formation: 'ISMIN',
    };
    const { mailClass: _granted, ...ungranted } = profile;
    const { service, update } = makeService(stored);
    const user = await service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', ungranted);
    expect(update).not.toHaveBeenCalled();
    expect(user.mailClass).toBe('student');
    // And a change elsewhere does not carry the class with it.
    const other = makeService(stored);
    await other.service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', {
      ...ungranted,
      campus: 'saint-etienne',
    });
    expect(other.update.mock.calls[0][1]).not.toHaveProperty('mailClass');
  });

  it('returns the STORED class when the update is refused, and the other claims as before', async () => {
    const stored = { id: 's1', displayName: 'A B', ...profile, promo: 2025, formation: 'ISMIN' };
    const { service, update } = makeService(stored);
    update.mockRejectedValueOnce(new Error('database refused'));
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const user = await service.findOrCreateFromOidc('s1', 'A B 2', 'A', 'B', {
      ...profile,
      campus: 'saint-etienne',
      mailClass: 'student',
    });
    // The class is the one thing the answer must not claim unwritten (the relay reads the column).
    expect(user.mailClass).toBe('none');
    // Every other claim joins the answer whatever the write did, exactly as before the mail class.
    expect(user).toMatchObject({ campus: 'saint-etienne', displayName: 'A B 2' });
    warn.mockRestore();
  });

  it('does not write when nothing changed', async () => {
    const stored = {
      id: 's1',
      displayName: 'A B',
      firstName: 'A',
      lastName: 'B',
      ...profile,
      promo: 2025,
      formation: 'ISMIN',
    };
    const { service, save, update } = makeService(stored);
    await service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', profile);
    expect(save).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('does not write when jsonb handed the cursus keys back in its own order', async () => {
    const stored = {
      id: 's1',
      displayName: 'A B',
      firstName: 'A',
      lastName: 'B',
      ...profile,
      // jsonb orders keys shorter first: promo before formation.
      cursus: [{ promo: 2025, formation: 'ISMIN' }],
      promo: 2025,
      formation: 'ISMIN',
    };
    const { service, update } = makeService(stored);
    await service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', profile);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses, typed, a row read and gone before its update - and re-creates nothing', async () => {
    const stored = { id: 's1', displayName: 'Old', ...profile, promo: 2025, formation: 'ISMIN' };
    const { service, save } = makeService(stored, 0);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(
      service.findOrCreateFromOidc('s1', 'A B', 'A', 'B', profile)
    ).rejects.toBeInstanceOf(UserRowGoneError);
    expect(save).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

/** The directory's campus and post filters (WP3) must reach the query, and count as a filter. */
describe('UsersService.directory campus and post filters', () => {
  function makeService(hidden: string[] = []) {
    const where: Array<[string, unknown]> = [];
    const orders: string[] = [];
    const qb: Record<string, jest.Mock> = {};
    for (const m of [
      'select',
      'addSelect',
      'orderBy',
      'addOrderBy',
      'skip',
      'take',
      'andWhere',
      'where',
      'leftJoin',
    ]) {
      qb[m] = jest.fn().mockImplementation((sql?: string, params?: unknown) => {
        if (m === 'andWhere') where.push([sql as string, params]);
        if (m === 'orderBy' || m === 'addOrderBy') orders.push(`${m}:${sql}`);
        return qb;
      });
    }
    qb.getCount = jest.fn().mockResolvedValue(0);
    qb.getMany = jest.fn().mockResolvedValue([]);
    const invisibleUserIdsFor = jest.fn().mockResolvedValue(hidden);
    const blocks = { invisibleUserIdsFor } as unknown as UserBlocksService;
    const userRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
    } as unknown as Repository<User>;
    const service = new UsersService(userRepository, {} as DataSource, blocks);
    return { service, where, orders, invisibleUserIdsFor };
  }

  it('accepts a campus alone as a filter and applies it', async () => {
    const { service, where } = makeService();
    await service.directory({ campus: 'gardanne' });
    expect(where).toContainEqual(['user.campus = :campus', { campus: 'gardanne' }]);
  });

  it('accepts a post alone as a filter and matches it against the array', async () => {
    const { service, where } = makeService();
    await service.directory({ post: 'ALUMNI' });
    expect(where).toContainEqual([':post = ANY(user.posts)', { post: 'ALUMNI' }]);
  });

  // D32: the promo and formation filters read every cursus entry OR the legacy pair, the two from the
  // same place. Judged on SQL in `cursus-reads.integration.spec.ts`; here, that the query asks it.
  it('filters promo and formation through one cursus entry or the legacy pair', async () => {
    const { service, where } = makeService();
    await service.directory({ promo: 2024, formation: 'ICM' });
    const filter = where.find(([sql]) => sql.includes('jsonb_array_elements'));
    expect(filter?.[0]).toContain("entry->>'promo' = :cursusPromoText");
    expect(filter?.[0]).toContain(
      'OR (user.promo = :legacyPromo AND unaccent(LOWER(user.formation)) LIKE'
    );
    expect(filter?.[0]).toContain("jsonb_typeof(user.cursus) = 'array'");
    expect(filter?.[1]).toEqual({
      cursusPromoText: '2024',
      legacyPromo: 2024,
      cursusFormation: '%ICM%',
    });
  });

  it('hides accounts blocked in either direction, as the New chat search does', async () => {
    const { service, where, invisibleUserIdsFor } = makeService(['blocked-1', 'blocker-2']);
    await service.directory({ campus: 'gardanne' }, 'me');
    expect(invisibleUserIdsFor).toHaveBeenCalledWith('me');
    expect(where).toContainEqual([
      'user.id NOT IN (:...blockedIds)',
      { blockedIds: ['blocked-1', 'blocker-2'] },
    ]);
  });

  it('adds no block clause when the reader has no block either way', async () => {
    const { service, where, invisibleUserIdsFor } = makeService([]);
    await service.directory({ campus: 'gardanne' }, 'me');
    expect(invisibleUserIdsFor).toHaveBeenCalledWith('me');
    expect(where.some(([sql]) => sql.includes('blockedIds'))).toBe(false);
  });

  // D56: the clause itself is judged against PostgreSQL in picker-merging-duplicate.integration.spec.ts.
  it('leaves out a duplicate whose Alumni merge is open, beside the block clause', async () => {
    const { service, where } = makeService(['blocked-1']);
    await service.directory({ campus: 'gardanne' }, 'me');
    const merging = where.find(([sql]) => sql.includes('alumni_merges'));
    expect(merging?.[0]).toContain('NOT EXISTS');
    expect(merging?.[0]).toContain('merging."duplicateUuid" = user.miconnectUuid');
    expect(merging?.[0]).toContain('merging."completedAt" IS NULL');
    expect(where.some(([sql]) => sql.includes('blockedIds'))).toBe(true);
  });

  it('breaks ties on the id after the name order, so offset paging is stable', async () => {
    const { service, orders } = makeService();
    await service.directory({ campus: 'gardanne' });
    expect(orders).toEqual(['orderBy:user.displayName', 'addOrderBy:user.id']);
  });

  it('sort=name orders by the normalised name, even when the closeness order was asked first', async () => {
    const { service, orders } = makeService();
    await service.directory({ campus: 'gardanne', sort: 'name' });
    expect(orders).toEqual(['orderBy:name_group', 'addOrderBy:name_sort', 'addOrderBy:user.id']);
  });

  it('sorts A-Z on the folded, left-trimmed name in byte order, non-letters last', () => {
    expect(NAME_SORT_KEY).toContain('unaccent(LOWER(user.displayName))');
    expect(NAME_SORT_KEY).toContain("'^\\s+'");
    expect(NAME_SORT_GROUP).toContain("~ '^[a-z]' THEN 0 ELSE 1");
  });

  it('keeps the plain name order when no sort is asked', async () => {
    const { service, orders } = makeService();
    await service.directory({ campus: 'gardanne' });
    expect(orders[0]).toBe('orderBy:user.displayName');
  });
});

/**
 * The review cohort (`review-cohort.ts`) in the directory and the search: a review account finds
 * the cohort only, a member never finds a review account, an admin finds everybody.
 */
describe('UsersService review cohort', () => {
  const COHORT = 'aa01,bb02';
  const saved = process.env.SERVICE_ACCOUNT_USER_ID;
  beforeEach(() => {
    process.env.SERVICE_ACCOUNT_USER_ID = COHORT;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
    else process.env.SERVICE_ACCOUNT_USER_ID = saved;
  });

  function makeService(requesterIsAdmin: boolean) {
    const where: Array<[string, unknown]> = [];
    const qb: Record<string, jest.Mock> = {};
    for (const m of [
      'select',
      'addSelect',
      'orderBy',
      'addOrderBy',
      'skip',
      'take',
      'andWhere',
      'where',
      'setParameters',
      'setParameter',
    ]) {
      qb[m] = jest.fn().mockImplementation((sql?: string, params?: unknown) => {
        if (m === 'andWhere') where.push([sql as string, params]);
        return qb;
      });
    }
    qb.getCount = jest.fn().mockResolvedValue(0);
    qb.getMany = jest.fn().mockResolvedValue([]);
    qb.getRawOne = jest.fn().mockResolvedValue({ admin: requesterIsAdmin });
    const userRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
    } as unknown as Repository<User>;
    const service = new UsersService(userRepository, {} as DataSource, makeBlocksStub());
    return { service, where, qb };
  }

  it('shows a review account the cohort and nobody else, admins included', async () => {
    const { service, where } = makeService(false);
    await service.directory({ campus: 'saint-etienne' }, 'bb02');
    expect(where).toContainEqual([
      'user.id IN (:...reviewCohort)',
      { reviewCohort: ['aa01', 'bb02'] },
    ]);
    expect(where.some(([sql]) => sql.includes('user.admin'))).toBe(false);
  });

  it('never shows a member a review account, in the search either', async () => {
    const { service, where } = makeService(false);
    await service.search('Camille', 'cc03');
    expect(where).toContainEqual([
      'user.id NOT IN (:...reviewCohort)',
      { reviewCohort: ['aa01', 'bb02'] },
    ]);
  });

  it('hides a duplicate waiting for its merge from the search too, and answers the earliest cursus (D56)', async () => {
    const { service, where, qb } = makeService(false);
    qb.getMany.mockResolvedValue([
      {
        id: 'u1',
        displayName: 'Camille Durand',
        cursus: [
          { formation: 'ISMIN', promo: 2022 },
          { formation: 'ICM', promo: 2019 },
        ],
        promo: 2022,
        formation: 'ISMIN',
      },
      { id: 'u2', displayName: 'Camille Durand', cursus: [], promo: 2020, formation: null },
    ]);
    expect(await service.search('Camille', 'cc03')).toEqual([
      { id: 'u1', displayName: 'Camille Durand', promo: 2019, formation: 'ICM' },
      { id: 'u2', displayName: 'Camille Durand', promo: 2020, formation: null },
    ]);
    expect(where.some(([sql]) => sql.includes('NOT EXISTS (SELECT 1 FROM alumni_merges'))).toBe(
      true
    );
  });

  it('shows a global admin everybody, so the team can reach the review accounts', async () => {
    const { service, where } = makeService(true);
    await service.directory({ campus: 'saint-etienne' }, 'dd04');
    expect(where.some(([sql]) => sql.includes('reviewCohort'))).toBe(false);
  });

  it('opens a profile on the same side, and refuses one across, both ways (403, typed)', async () => {
    const member = makeService(false).service;
    await expect(member.assertMayOpenProfile('aa01', 'bb02')).resolves.toBeUndefined();
    await expect(member.assertMayOpenProfile('cc03', 'dd04')).resolves.toBeUndefined();
    for (const [from, to] of [
      ['aa01', 'cc03'],
      ['cc03', 'aa01'],
    ]) {
      const refusal = await member.assertMayOpenProfile(from, to).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ReviewCohortBoundaryException);
      expect((refusal as ReviewCohortBoundaryException).getResponse()).toEqual(
        expect.objectContaining({ code: REVIEW_COHORT_BOUNDARY })
      );
    }
  });

  it('lets a global admin open a review account, and never lets a review account open an admin', async () => {
    const asAdmin = makeService(true).service;
    await expect(asAdmin.assertMayOpenProfile('ad01', 'aa01')).resolves.toBeUndefined();
    await expect(asAdmin.assertMayOpenProfile('aa01', 'ad01')).rejects.toBeInstanceOf(
      ReviewCohortBoundaryException
    );
  });

  it('answers a batch with the ids on the same side only, both ways', async () => {
    const { service } = makeService(false);
    expect(await service.profilesOpenTo('aa01', ['bb02', 'cc03'])).toEqual(['bb02']);
    expect(await service.profilesOpenTo('cc03', ['bb02', 'dd04'])).toEqual(['dd04']);
  });

  it('restricts nothing with no cohort configured', async () => {
    delete process.env.SERVICE_ACCOUNT_USER_ID;
    const { service, where } = makeService(false);
    await service.directory({ campus: 'saint-etienne' }, 'aa01');
    expect(where.some(([sql]) => sql.includes('reviewCohort'))).toBe(false);
  });
});

/**
 * `mailSendersOf` - which school-mail senders are members (docs/wiki/mail-client.md, D13). The
 * repository is played by hand: the caller's row, then the rows holding the asked digests (the query
 * builder; it also answers `isUserAdmin` for the review cohort's batch rule).
 */
describe('UsersService.mailSendersOf', () => {
  const savedKey = process.env.SCHOOL_MAIL_DIGEST_KEY;
  const savedCohort = process.env.SERVICE_ACCOUNT_USER_ID;
  beforeEach(() => {
    process.env.SCHOOL_MAIL_DIGEST_KEY = 'k'.repeat(40);
    delete process.env.SERVICE_ACCOUNT_USER_ID;
  });
  afterEach(() => {
    if (savedKey === undefined) delete process.env.SCHOOL_MAIL_DIGEST_KEY;
    else process.env.SCHOOL_MAIL_DIGEST_KEY = savedKey;
    if (savedCohort === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
    else process.env.SERVICE_ACCOUNT_USER_ID = savedCohort;
  });

  function makeService(
    caller: Partial<User> | null,
    holders: Array<{ id: string; address: string }>,
    invisible: string[] = []
  ) {
    const where: Array<[string, unknown]> = [];
    const qb: Record<string, jest.Mock> = {};
    for (const m of ['select', 'where', 'andWhere']) {
      qb[m] = jest.fn().mockImplementation((sql?: unknown, params?: unknown) => {
        if (m !== 'select') where.push([sql as string, params]);
        return qb;
      });
    }
    qb.getMany = jest
      .fn()
      .mockImplementation(async () =>
        holders.map((h) => ({ id: h.id, schoolMailDigest: schoolMailDigestOf(h.address) }))
      );
    qb.getRawOne = jest.fn().mockResolvedValue({ admin: false });
    const userRepository = {
      findOne: jest.fn().mockResolvedValue(caller),
      createQueryBuilder: jest.fn().mockReturnValue(qb),
    } as unknown as Repository<User>;
    const blocks = {
      invisibleUserIdsFor: jest.fn().mockResolvedValue(invisible),
    } as unknown as UserBlocksService;
    return {
      service: new UsersService(userRepository, {} as DataSource, blocks),
      find: qb.getMany,
      where,
    };
  }

  const student = { id: 'me', mailClass: 'student' as const };

  it('answers the member a school address names, keyed by the normalised address', async () => {
    const { service, where } = makeService(student, [
      { id: 'u1', address: 'jane.doe@etu.emse.fr' },
    ]);
    const senders = await service.mailSendersOf('me', [' Jane.Doe@ETU.emse.fr', 'x@example.org']);
    expect(senders).toEqual({ 'jane.doe@etu.emse.fr': 'u1' });
    // Only digests reach the database - never an address.
    expect(JSON.stringify(where)).not.toContain('jane.doe');
    expect(JSON.stringify(where)).toContain(schoolMailDigestOf('jane.doe@etu.emse.fr'));
  });

  it('builds its answer as own data properties: an address named `__proto__` pollutes nothing', async () => {
    const { service } = makeService(student, [{ id: 'u1', address: '__proto__@etu.emse.fr' }]);
    const senders = (await service.mailSendersOf('me', ['__proto__@etu.emse.fr']))!;
    expect(Object.getPrototypeOf(senders)).toBe(Object.prototype);
    expect(Object.hasOwn(senders, '__proto__@etu.emse.fr')).toBe(true);
  });

  it('refuses a caller with no mail class, asks the database nothing more, and says it ONCE per account', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, find } = makeService({ id: 'me', mailClass: null }, []);
    for (let i = 0; i < 3; i++) {
      await expect(service.mailSendersOf('me', ['jane.doe@etu.emse.fr'])).rejects.toThrow(
        'only a school mailbox user'
      );
    }
    await expect(service.mailSendersOf('other', ['jane.doe@etu.emse.fr'])).rejects.toThrow(
      'only a school mailbox user'
    );
    expect(find).not.toHaveBeenCalled();
    const said = warn.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.includes('no mail class'));
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('[MAIL_SENDER] me ');
    expect(said[1]).toContain('[MAIL_SENDER] other ');
    warn.mockRestore();
  });

  it('refuses a caller whose stored fact is "no school address" (none), like one with no class', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, find } = makeService({ id: 'me', mailClass: 'none' }, []);
    await expect(service.mailSendersOf('me', ['jane.doe@etu.emse.fr'])).rejects.toThrow(
      'only a school mailbox user'
    );
    expect(find).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('never looks up an address outside the school domains', async () => {
    const { service, find } = makeService(student, []);
    expect(await service.mailSendersOf('me', ['a@gmail.com', 'b@sub.emse.fr'])).toEqual({});
    expect(find).not.toHaveBeenCalled();
  });

  it('hides an Alumni duplicate waiting for its merge, as the pickers do (D56)', async () => {
    const { service, where } = makeService(student, [
      { id: 'u1', address: 'jane.doe@etu.emse.fr' },
    ]);
    await service.mailSendersOf('me', ['jane.doe@etu.emse.fr']);
    expect(where.some(([sql]) => sql.includes('NOT EXISTS (SELECT 1 FROM alumni_merges'))).toBe(
      true
    );
  });

  it('matches NOBODY for a digest two accounts hold, and says so ONCE per process', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service } = makeService(student, [
      { id: 'u1', address: 'jane.doe@etu.emse.fr' },
      { id: 'u2', address: 'jane.doe@etu.emse.fr' },
    ]);
    expect(await service.mailSendersOf('me', ['jane.doe@etu.emse.fr'])).toEqual({});
    expect(await service.mailSendersOf('me', ['jane.doe@etu.emse.fr'])).toEqual({});
    const said = warn.mock.calls.filter(([line]) => String(line).includes('held by 2 accounts'));
    expect(said).toHaveLength(1);
    expect(String(said[0][0])).not.toContain('jane.doe');
    // No piece of the digest either: a prefix is a handle on the address for whoever holds the key.
    expect(String(said[0][0])).not.toContain(
      schoolMailDigestOf('jane.doe@etu.emse.fr')!.slice(0, 8)
    );
    warn.mockRestore();
  });

  it('answers a blocked or blocking member as no member at all', async () => {
    const { service } = makeService(
      student,
      [
        { id: 'u1', address: 'jane.doe@etu.emse.fr' },
        { id: 'u2', address: 'john.roe@emse.fr' },
      ],
      ['u2']
    );
    expect(await service.mailSendersOf('me', ['jane.doe@etu.emse.fr', 'john.roe@emse.fr'])).toEqual(
      { 'jane.doe@etu.emse.fr': 'u1' }
    );
  });

  it('answers a member across the review cohort boundary as no member, both ways', async () => {
    process.env.SERVICE_ACCOUNT_USER_ID = 'rev1,rev2';
    const holders = [
      { id: 'u1', address: 'jane.doe@etu.emse.fr' },
      { id: 'rev1', address: 'reviewer@emse.fr' },
    ];
    const asked = ['jane.doe@etu.emse.fr', 'reviewer@emse.fr'];
    const member = makeService(student, holders).service;
    expect(await member.mailSendersOf('me', asked)).toEqual({ 'jane.doe@etu.emse.fr': 'u1' });
    const reviewer = makeService({ id: 'rev2', mailClass: 'staff' }, holders).service;
    expect(await reviewer.mailSendersOf('rev2', asked)).toEqual({ 'reviewer@emse.fr': 'rev1' });
  });

  it('says an account past the daily bound of distinct senders, once, with no address', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service } = makeService(student, []);
    for (let page = 0; page * 50 <= MAIL_SENDER_DAILY_WARN; page++) {
      const addresses = Array.from({ length: 50 }, (_, i) => `p${page * 50 + i}@etu.emse.fr`);
      await service.mailSendersOf('me', addresses);
    }
    await service.mailSendersOf('me', ['late@etu.emse.fr']);
    const said = warn.mock.calls.filter(([line]) =>
      String(line).includes('distinct school senders')
    );
    expect(said).toHaveLength(1);
    expect(String(said[0][0])).not.toContain('@');
    warn.mockRestore();
  });

  it('refuses (429, coded) a request past the daily cap of distinct senders, and still answers those already asked', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service } = makeService(student, [{ id: 'u1', address: 'p0@etu.emse.fr' }]);
    for (let page = 0; page * 50 < MAIL_SENDER_DAILY_CAP; page++) {
      const addresses = Array.from({ length: 50 }, (_, i) => `p${page * 50 + i}@etu.emse.fr`);
      await service.mailSendersOf('me', addresses);
    }
    const refusal = await service
      .mailSendersOf('me', ['p0@etu.emse.fr', 'new@etu.emse.fr'])
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(HttpException);
    expect((refusal as HttpException).getStatus()).toBe(429);
    expect((refusal as HttpException).getResponse()).toEqual(
      expect.objectContaining({ code: 'MAIL_SENDERS_DAILY_CAP', max: MAIL_SENDER_DAILY_CAP })
    );
    expect(await service.mailSendersOf('me', ['p0@etu.emse.fr'])).toEqual({
      'p0@etu.emse.fr': 'u1',
    });
    // Another account has its own day.
    expect(await service.mailSendersOf('you', ['p0@etu.emse.fr'])).toEqual({
      'p0@etu.emse.fr': 'u1',
    });
    warn.mockRestore();
  });

  it('answers "cannot tell" (null), never "no member", on an estate with no digest key', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    delete process.env.SCHOOL_MAIL_DIGEST_KEY;
    const { service, find } = makeService(student, []);
    expect(await service.mailSendersOf('me', ['jane.doe@etu.emse.fr'])).toBeNull();
    expect(find).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('MailSenderVolume', () => {
  const digestOf = (i: number) => i.toString(16).padStart(16, '0').padEnd(64, '0');
  const day1 = new Date('2026-11-30T10:00:00Z');

  it('counts distinct digests per account per UTC day, says each account once, and a new day starts over', () => {
    const volume = new MailSenderVolume();
    const digests = Array.from({ length: MAIL_SENDER_DAILY_WARN }, (_, i) => digestOf(i));
    const quiet = { refused: false, warnAt: null };
    expect(volume.record('a', digests, day1)).toEqual(quiet);
    // The same ones again are not new.
    expect(volume.record('a', digests, day1)).toEqual(quiet);
    // Another account has its own count.
    expect(volume.record('b', ['f'.repeat(64)], day1)).toEqual(quiet);
    expect(volume.record('a', ['e'.repeat(64)], day1)).toEqual({
      refused: false,
      warnAt: MAIL_SENDER_DAILY_WARN + 1,
    });
    expect(volume.record('a', ['d'.repeat(64)], day1)).toEqual(quiet);
    const day2 = new Date('2026-12-01T00:00:01Z');
    expect(volume.record('a', ['e'.repeat(64)], day2)).toEqual(quiet);
  });

  it('refuses, recording nothing, a request that would pass the cap; the senders already seen stay open', () => {
    const volume = new MailSenderVolume();
    const all = Array.from({ length: MAIL_SENDER_DAILY_CAP }, (_, i) => digestOf(i));
    expect(volume.record('a', all, day1).refused).toBe(false);
    expect(volume.record('a', [digestOf(0), digestOf(MAIL_SENDER_DAILY_CAP)], day1)).toEqual({
      refused: true,
      warnAt: null,
    });
    expect(volume.record('a', [digestOf(0)], day1).refused).toBe(false);
    expect(volume.record('a', [digestOf(MAIL_SENDER_DAILY_CAP)], day1).refused).toBe(true);
    expect(
      volume.record('a', [digestOf(MAIL_SENDER_DAILY_CAP)], new Date('2026-12-01T00:00:00Z'))
        .refused
    ).toBe(false);
  });
});
