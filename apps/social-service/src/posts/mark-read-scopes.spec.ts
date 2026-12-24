import { markReadUnderLock } from './post-activity-notice';

/** The statements `markReadUnderLock` sends for a scope, behind the reader's lock. */
async function statementsFor(scope: string | { ids: string[]; upTo?: Date } | null) {
  const sent: { sql: string; params: unknown[] }[] = [];
  const tx = {
    query: (sql: string, params: unknown[] = []) => {
      sent.push({ sql, params });
      return Promise.resolve([]);
    },
  };
  await markReadUnderLock(
    { transaction: (work: (t: typeof tx) => unknown) => work(tx) } as never,
    'reader',
    scope
  );
  return sent;
}

describe('markReadUnderLock scopes', () => {
  it('reads every unread row of the reader for a null scope', async () => {
    const [lock, update] = await statementsFor(null);
    expect(lock.sql).toContain('pg_advisory');
    expect(update.sql).toContain(`"recipientId" = $1 AND NOT read`);
    expect(update.params).toEqual(['reader']);
  });

  it('reads the rows of one post for a string scope', async () => {
    const [, update] = await statementsFor('post-1');
    expect(update.sql).toContain(`"postId" = $2`);
    expect(update.params).toEqual(['reader', 'post-1']);
  });

  it('reads exactly the named rows, and only the reader own, for an ids scope', async () => {
    const ids = ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222'];
    const [, update] = await statementsFor({ ids });
    // The recipient is IN the statement: another account's id matches nothing.
    expect(update.sql).toContain(`"recipientId" = $1 AND id = ANY($2::uuid[]) AND NOT read`);
    expect(update.params).toEqual(['reader', ids]);
  });
});

describe('markReadUnderLock upTo', () => {
  it('also reads the reader own rows at or before the bound, never another account', async () => {
    const upTo = new Date('2026-12-01T10:00:00.123Z');
    const [, byIds, byDate] = await statementsFor({ ids: [], upTo });
    expect(byIds.sql).toContain('id = ANY');
    expect(byDate.sql).toContain(`"recipientId" = $1 AND "createdAt" <`);
    expect(byDate.sql).toContain('NOT read');
    expect(byDate.params).toEqual(['reader', upTo]);
  });

  it('sends no date statement when no bound is named', async () => {
    const sent = await statementsFor({ ids: ['11111111-1111-1111-1111-111111111111'] });
    expect(sent).toHaveLength(2);
  });
});

describe('MarkNotificationsReadDto (POST /api/posts/notifications/read)', () => {
  const check = async (ids: unknown) => {
    const { validate } = await import('class-validator');
    const { plainToInstance } = await import('class-transformer');
    const { MarkNotificationsReadDto } = await import('./dto/post.dto');
    return validate(plainToInstance(MarkNotificationsReadDto, { ids }));
  };
  const uuid = '11111111-1111-4111-8111-111111111111';

  it('accepts a list of row ids up to the bell page', async () => {
    expect(await check([uuid])).toEqual([]);
    expect(await check(Array.from({ length: 50 }, () => uuid))).toEqual([]);
  });

  it('accepts an optional upTo date and refuses text', async () => {
    const { validate } = await import('class-validator');
    const { plainToInstance } = await import('class-transformer');
    const { MarkNotificationsReadDto } = await import('./dto/post.dto');
    const v = (upTo: unknown) =>
      validate(plainToInstance(MarkNotificationsReadDto, { ids: [], upTo }));
    expect(await v('2026-12-01T10:00:00.123Z')).toEqual([]);
    expect((await v('yesterday')).length).toBeGreaterThan(0);
    // An impossible calendar date is a 400, never an Invalid Date reaching the query.
    expect((await v('2026-02-30T10:00:00.000Z')).length).toBeGreaterThan(0);
  });

  it('refuses a missing list, a non-uuid, and more rows than the bell shows', async () => {
    expect((await check(undefined)).length).toBeGreaterThan(0);
    expect((await check(['not-a-uuid'])).length).toBeGreaterThan(0);
    expect((await check(Array.from({ length: 51 }, () => uuid))).length).toBeGreaterThan(0);
  });
});
