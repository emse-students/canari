import { markReadUnderLock } from './post-activity-notice';

/** The statements `markReadUnderLock` sends for a scope, behind the reader's lock. */
async function statementsFor(scope: string | { ids: string[] } | null) {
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

  it('refuses a missing list, a non-uuid, and more rows than the bell shows', async () => {
    expect((await check(undefined)).length).toBeGreaterThan(0);
    expect((await check(['not-a-uuid'])).length).toBeGreaterThan(0);
    expect((await check(Array.from({ length: 51 }, () => uuid))).length).toBeGreaterThan(0);
  });
});
