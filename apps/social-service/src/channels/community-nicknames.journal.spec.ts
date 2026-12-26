import { CommunityNicknamesService } from './community-nicknames.service';

/**
 * WHEN A MODERATOR'S CLEAR IS JOURNALED, over a fake transaction: only when the write updated a row AND
 * a nickname was there to clear (the real PostgreSQL run is `community-journal.integration.spec.ts`).
 */
function build(prior: { nickname: string | null }[], updated: unknown[]) {
  const statements: string[] = [];
  const tx = {
    query: jest.fn(async (sql: string) => {
      statements.push(sql);
      if (sql.includes('FOR UPDATE')) return prior;
      if (sql.includes('INSERT INTO moderation_journal')) return [];
      if (sql.startsWith('\n') || sql.includes('UPDATE channel_members')) return updated;
      return [];
    }),
  };
  const members = {
    manager: { transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) },
  };
  const service = new CommunityNicknamesService(members as never, {} as never, {} as never);
  const clear = () =>
    (
      service as unknown as {
        writeNickname: (...a: unknown[]) => Promise<unknown>;
      }
    ).writeNickname('ws', 'mod', 'target', null, {
      reviewReportsOnReplaced: false,
      journal: {
        act: 'nickname_cleared',
        capacity: 'community',
        communityId: 'ws',
        actorId: 'mod',
        target: { kind: 'user', id: 'target' },
      },
    });
  const journaled = () => statements.some((s) => s.includes('INSERT INTO moderation_journal'));
  return { clear, journaled };
}

const ROW = {
  id: 'r',
  userId: 'target',
  nickname: null,
  nicknameSetBy: 'mod',
  nicknameSetAt: new Date(),
};

describe('a community nickname clear is journaled only when it cleared something', () => {
  it('journals a clear that updated a row holding a nickname', async () => {
    const t = build([{ nickname: 'Capitaine' }], [ROW]);
    await t.clear();
    expect(t.journaled()).toBe(true);
  });

  it('writes no row when the target left before the lock (no row updated)', async () => {
    const t = build([], []);
    await t.clear();
    expect(t.journaled()).toBe(false);
  });

  it('writes no row when the nickname was already null', async () => {
    const t = build([{ nickname: null }], [ROW]);
    await t.clear();
    expect(t.journaled()).toBe(false);
  });
});
