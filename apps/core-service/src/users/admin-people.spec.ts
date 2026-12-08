import { Logger, ValidationPipe, BadRequestException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { AdminPeopleNamesDto, AdminPeopleQueryDto } from './dto/user.dto';
import {
  PEOPLE_MAX_TERMS,
  decodePeopleCursor,
  encodePeopleCursor,
  escapeLike,
  isPeopleSource,
} from './admin-people';
import { changedProfileFields } from './profile-change-history';
import type { ProfileSnapshot } from './miconnect-profile';
import type { User } from './entities/user.entity';
import type { UserBlocksService } from './user-blocks.service';
import { UsersService } from './users.service';

const POSITION = { source: 'members' as const, id: 'u-ana' };

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('the people cursor', () => {
  it('reads back exactly what it wrote', () => {
    expect(decodePeopleCursor(encodePeopleCursor(POSITION), 'members')).toEqual(POSITION);
  });

  it.each([
    ['not base64 json', 'zzz'],
    ['another shape', Buffer.from('{"a":1}').toString('base64url')],
    [
      'an unknown source',
      Buffer.from(JSON.stringify({ ...POSITION, source: 'never-signed-in' })).toString('base64url'),
    ],
    ['an empty id', Buffer.from(JSON.stringify({ ...POSITION, id: '' })).toString('base64url')],
  ])('refuses %s with a 400', (_name, cursor) => {
    expect(() => decodePeopleCursor(cursor, 'members')).toThrow(BadRequestException);
  });

  it('refuses an array (a repeated ?cursor=)', () => {
    expect(() => decodePeopleCursor(['a', 'b'], 'members')).toThrow(BadRequestException);
  });

  it('knows its sources, and nothing inherited', () => {
    expect(isPeopleSource('members')).toBe(true);
    expect(isPeopleSource('toString')).toBe(false);
    expect(isPeopleSource(undefined)).toBe(false);
  });
});

describe('LIKE escaping', () => {
  it('escapes %, _ and the backslash so a term is always literal', () => {
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
  });
});

describe('the people query is typed (CodeQL js/type-confusion-through-parameter-tampering)', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const read = (query: unknown) =>
    pipe.transform(query, { type: 'query', metatype: AdminPeopleQueryDto });

  it('refuses a repeated q, a repeated cursor, an unknown source and an oversized limit', async () => {
    await expect(read({ q: ['a', 'b'] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(read({ cursor: ['a', 'b'] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(read({ source: 'everyone' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(read({ limit: '5000' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reads admins=true as a boolean and a limit as a number', async () => {
    await expect(read({ admins: 'true', limit: '25', q: 'ana' })).resolves.toMatchObject({
      admins: true,
      limit: 25,
      q: 'ana',
    });
    await expect(read({ admins: 'false' })).resolves.toMatchObject({ admins: false });
  });

  it('bounds the names body to 100 string ids', async () => {
    const names = (body: unknown) =>
      pipe.transform(body, { type: 'body', metatype: AdminPeopleNamesDto });
    await expect(
      names({ ids: Array.from({ length: 101 }, (_, i) => `u${i}`) })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(names({ ids: [1] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(names({ ids: ['u1'] })).resolves.toMatchObject({ ids: ['u1'] });
  });
});

/** A query builder that records what the service asks of it and answers the rows it was given. */
function recordingBuilder(rows: unknown[], anchor: unknown = { name: 'Name 2' }) {
  const calls = {
    where: [] as [string, Record<string, unknown> | undefined][],
    order: [] as string[],
    limit: 0,
  };
  const qb: Record<string, unknown> = {};
  const chain = () => qb;
  Object.assign(qb, {
    select: chain,
    addSelect: chain,
    where: (sql: string, params?: Record<string, unknown>) => {
      calls.where.push([sql, params]);
      return qb;
    },
    andWhere: (sql: string, params?: Record<string, unknown>) => {
      calls.where.push([sql, params]);
      return qb;
    },
    orderBy: (sql: string) => {
      calls.order.push(sql);
      return qb;
    },
    addOrderBy: (sql: string) => {
      calls.order.push(sql);
      return qb;
    },
    limit: (n: number) => {
      calls.limit = n;
      return qb;
    },
    getRawMany: async () => rows,
    getRawOne: async () => anchor,
  });
  return { qb, calls };
}

function makeService(rows: unknown[], anchor?: unknown) {
  const { qb, calls } = recordingBuilder(rows, anchor);
  const repo = { createQueryBuilder: jest.fn(() => qb) } as unknown as Repository<User>;
  const query = jest.fn();
  const service = new UsersService(
    repo,
    { query } as unknown as DataSource,
    {
      invisibleUserIdsFor: jest.fn(),
    } as unknown as UserBlocksService
  );
  return { service, calls, query };
}

const person = (n: number) => ({ id: `u${n}`, displayName: `Name ${n}`, admin: false });

describe('UsersService.listPeople', () => {
  it('asks for one row more than the page, and answers a cursor only when there is one', async () => {
    const { service, calls } = makeService([person(1), person(2), person(3)]);
    const page = await service.listPeople({ limit: 2 });
    expect(calls.limit).toBe(3);
    expect(page.rows.map((r) => r.id)).toEqual(['u1', 'u2']);
    expect(decodePeopleCursor(page.next, 'members')).toEqual({ source: 'members', id: 'u2' });
    const last = await makeService([person(1)]).service.listPeople({ limit: 2 });
    expect(last.next).toBeNull();
  });

  it('keys the page on (name, id) with the same expression the index holds', async () => {
    const { service, calls } = makeService([]);
    const cursor = encodePeopleCursor({ source: 'members', id: 'u2' });
    await service.listPeople({ cursor });
    expect(calls.order[0]).toBe(`COALESCE(user.displayName, '')`);
    const keyset = calls.where.find(([sql]) => sql.includes('>'));
    expect(keyset?.[0]).toContain(
      `(COALESCE(user.displayName, ''), user.id) > (:afterName, :afterId)`
    );
    expect(keyset?.[1]).toEqual({ afterName: 'Name 2', afterId: 'u2' });
  });

  it('pages across a 1000-char name: the cursor stays small and the key is re-read from the row', async () => {
    const long = 'Zoeé '.repeat(200);
    const { service, calls } = makeService(
      [{ id: 'u1', displayName: long, admin: false }, person(2)],
      {
        name: long,
      }
    );
    const first = await service.listPeople({ limit: 1 });
    expect(first.next).not.toBeNull();
    expect((first.next as string).length).toBeLessThan(300);
    const second = makeService([], { name: long });
    await second.service.listPeople({ cursor: first.next as string });
    const keyset = second.calls.where.find(([sql]) => sql.includes('>'));
    expect(keyset?.[1]).toEqual({ afterName: long, afterId: 'u1' });
    expect(calls.limit).toBe(2);
  });

  it('refuses, and logs, a cursor whose row is gone', async () => {
    const { service } = makeService([], null);
    const cursor = encodePeopleCursor({ source: 'members', id: 'u9' });
    await expect(service.listPeople({ cursor })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('applies every search term (name substring or id prefix) as bound, escaped parameters', async () => {
    const { service, calls } = makeService([]);
    await service.listPeople({ q: 'ana 50%' });
    const terms = calls.where.filter(([sql]) => sql.includes('LIKE'));
    expect(terms).toHaveLength(2);
    expect(terms[1][1]).toEqual({ nameLike1: '%50\\%%', idLike1: '50\\%%' });
    expect(terms[0][0]).toContain('user.id LIKE :idLike0');
  });

  it('uses at most PEOPLE_MAX_TERMS terms', async () => {
    const { service, calls } = makeService([]);
    await service.listPeople({
      q: Array.from({ length: PEOPLE_MAX_TERMS + 4 }, (_, i) => `t${i}`).join(' '),
    });
    expect(calls.where.filter(([sql]) => sql.includes('LIKE'))).toHaveLength(PEOPLE_MAX_TERMS);
  });

  it('filters the administrators only when asked', async () => {
    const off = makeService([]);
    await off.service.listPeople({});
    expect(off.calls.where.some(([sql]) => sql.includes('user.admin = true'))).toBe(false);
    const on = makeService([]);
    await on.service.listPeople({ adminsOnly: true });
    expect(on.calls.where.some(([sql]) => sql.includes('user.admin = true'))).toBe(true);
  });

  it('refuses a cursor written for another source', async () => {
    const { service } = makeService([]);
    const foreign = Buffer.from(JSON.stringify({ ...POSITION, source: 'toString' })).toString(
      'base64url'
    );
    await expect(service.listPeople({ cursor: foreign })).rejects.toBeInstanceOf(
      BadRequestException
    );
  });
});

describe('UsersService.personNames', () => {
  it('asks at most 100 distinct ids, and nothing for none', async () => {
    const { service } = makeService([]);
    await expect(service.personNames([])).resolves.toEqual([]);
    const { service: s2, calls } = makeService([{ id: 'a', displayName: 'A' }]);
    const ids = [...Array.from({ length: 150 }, (_, i) => `u${i}`), 'u0'];
    await s2.personNames(ids);
    const asked = calls.where[0][1]?.unique as string[];
    expect(asked).toHaveLength(100);
    expect(new Set(asked).size).toBe(100);
    expect(asked.slice(0, 3)).toEqual(['u0', 'u1', 'u2']);
  });
});

describe('UsersService.listProfileChanges', () => {
  const snap = (over: Partial<ProfileSnapshot> = {}): ProfileSnapshot => ({
    version: 1,
    campus: 'gardanne',
    cursus: [{ formation: 'ISMIN', promo: 2024 }],
    posts: ['ME'],
    firstName: 'Ana',
    lastName: 'Dupont',
    ...over,
  });

  it('names the fields that moved, never the values, and pages on (at, id)', async () => {
    const { service, query } = makeService([]);
    query.mockResolvedValue([
      {
        id: 'c2',
        actorId: 'admin',
        requestId: null,
        at: '2026-12-02T10:00:00.000002Z',
        before: snap(),
        after: snap({ lastName: 'Martin', campus: 'saint-etienne' }),
      },
      {
        id: 'c1',
        actorId: 'admin',
        requestId: 'r1',
        at: '2026-12-01T10:00:00.000001Z',
        before: null,
        after: snap(),
      },
    ]);
    const page = await service.listProfileChanges('u-ana', { limit: 1 });
    expect(page.rows).toEqual([
      {
        id: 'c2',
        actorId: 'admin',
        requestId: null,
        at: '2026-12-02T10:00:00.000002Z',
        fields: ['lastName', 'campus'],
      },
    ]);
    expect(JSON.stringify(page)).not.toContain('Martin');
    expect(page.next).not.toBeNull();
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('WHERE "userId" = $1');
    expect(params).toEqual(['u-ana', 2]);
  });

  it('counts every field as changed when the edit created the profile', () => {
    expect(changedProfileFields(null, snap())).toEqual([
      'firstName',
      'lastName',
      'campus',
      'cursus',
      'posts',
    ]);
    expect(changedProfileFields(snap(), snap())).toEqual([]);
  });
});
