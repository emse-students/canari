import { readFileSync } from 'node:fs';
import { EVENT_SLICES_LOCK_KEY, EVENT_SLICES_LOCK_SQL } from '../spaces/event-slices-lock';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import {
  ACCOUNT_ERASED_SQL,
  ACCOUNT_SUCCESSOR_SQL,
  ErasureLockSetChangedError,
  withLockSetRestart,
  DIGEST_SQL,
  ERASURE_ACCOUNT_LOCK_SQL,
  erasureParams,
  jsonStringLikePattern,
  mentionLikePattern,
  scrubComments,
  scrubCarteDocument,
  scrubbedCarteParams,
  scrubPolls,
  settleCarteDirectory,
  eraseSocialRows,
  OWED_DELIVERIES_KEPT_SQL,
  CANDIDATE_CARTES_SQL,
  ERASURE_CARTE_SPACES_LOCK_SQL,
  ERASURE_CARTES_LOCK_SQL,
  MOVE_OWED_CERCLE_DELIVERIES_SQL,
  ERASED_DELIVERY_FINAL,
  CLOSE_ALL_ERASED_DELIVERIES_SQL,
  CLOSE_ERASED_DELIVERY_SQL,
  WRITE_SCRUBBED_CARTE_SQL,
} from './account-erasure';
import { InternalController } from './internal.controller';
import {
  ERASURE_TIER_ORDER,
  ERASED_PINS_SQL,
  ERASURE_ASSOCIATION_LOCK_SQL,
  ERASURE_PROPOSAL_STATEMENTS,
  ERASURE_POST_LOCK_SQL,
  ERASURE_ROW_STATEMENTS,
  ERASURE_STATEMENTS,
  WRITE_SCRUBBED_POST_SQL,
} from './account-erasure';
import { PROPOSAL_VOIDED_BY } from '../proposals/proposal.entity';

/**
 * WHAT AN ERASED ACCOUNT LEFT ON OTHER PEOPLE'S POSTS: its comments, its likes, its poll votes.
 *
 * These live inside `posts.comments` and `posts.polls` (JSONB), which no column-level statement can
 * reach - so they were simply never touched, and a deleted member's comments stayed on every post
 * they had commented, with their name copied into each one.
 */
describe('scrubComments', () => {
  const ME = 'erased';
  const comment = (
    id: string,
    userId: string,
    parentId: string | null = null,
    likes: string[] = []
  ) => ({
    id,
    userId,
    parentId,
    likes,
    displayName: `name-of-${userId}`,
    text: `text-${id}`,
  });

  it('keeps a comment written as an association and lets go of the account only', () => {
    const asAsso = { ...comment('c1', ME), associationId: 'asso-1' };
    const { comments, changed } = scrubComments([asAsso, comment('c2', ME)], ME);
    expect(changed).toBe(true);
    expect(comments).toEqual([
      expect.objectContaining({ id: 'c1', userId: '', associationId: 'asso-1' }),
    ]);
  });

  it('removes the account comments, with the name each one carried', () => {
    const { comments, changed } = scrubComments([comment('c1', ME), comment('c2', 'other')], ME);
    expect(changed).toBe(true);
    expect(comments).toEqual([comment('c2', 'other')]);
    expect(JSON.stringify(comments)).not.toContain(`name-of-${ME}`);
  });

  it('keeps somebody else reply to a removed comment, re-parented to the nearest survivor', () => {
    const { comments } = scrubComments(
      [
        comment('top', 'other'),
        comment('mine', ME, 'top'),
        comment('mine-too', ME, 'mine'),
        comment('reply', 'third', 'mine-too'),
        comment('orphan', 'third', 'mine'),
      ],
      ME
    ) as { comments: Array<{ id: string; parentId: string | null }> };
    expect(comments.map((c) => [c.id, c.parentId])).toEqual([
      ['top', null],
      ['reply', 'top'],
      ['orphan', 'top'],
    ]);
  });

  it('moves a reply to the top level when every ancestor was the account', () => {
    const { comments } = scrubComments(
      [comment('mine', ME), comment('reply', 'x', 'mine')],
      ME
    ) as {
      comments: Array<{ parentId: string | null }>;
    };
    expect(comments[0].parentId).toBeNull();
  });

  it('removes the account like from somebody else comment', () => {
    const { comments } = scrubComments([comment('c', 'other', null, [ME, 'friend'])], ME) as {
      comments: Array<{ likes: string[] }>;
    };
    expect(comments[0].likes).toEqual(['friend']);
  });

  it('reports no change on a post the account never touched, so it is not rewritten', () => {
    expect(scrubComments([comment('c', 'other', null, ['friend'])], ME).changed).toBe(false);
    expect(scrubComments(null, ME).changed).toBe(false);
  });

  it("prunes a moderation tombstone whose last reply was the account's, and keeps one still answered", () => {
    const tomb = (id: string) => ({
      id,
      parentId: null,
      text: '',
      likes: [],
      removedByModeration: true,
    });
    const { comments, changed } = scrubComments(
      [
        tomb('t-empty'),
        comment('mine', ME, 't-empty'),
        tomb('t-kept'),
        comment('r', 'x', 't-kept'),
      ],
      ME
    ) as { comments: Array<{ id: string }>; changed: boolean };
    expect(changed).toBe(true);
    expect(comments.map((c) => c.id)).toEqual(['t-kept', 'r']);
  });

  it('cannot loop on a cycle in stored data', () => {
    const { comments } = scrubComments(
      [comment('a', ME, 'b'), comment('b', ME, 'a'), comment('r', 'x', 'a')],
      ME
    ) as { comments: Array<{ parentId: string | null }> };
    expect(comments).toHaveLength(1);
    expect(comments[0].parentId).toBeNull();
  });
});

describe('scrubCarteDocument', () => {
  const ME = 'erased';

  it("removes the account's member card from every unit and its id from a selection, nothing else", () => {
    const published = {
      version: 3,
      units: [
        {
          assoId: 'a1',
          cards: [
            { userId: ME, name: 'Erased Person', role: 'President' },
            { userId: 'other', name: 'Other', role: null },
          ],
        },
        { assoId: 'a2', cards: [{ userId: ME, name: 'Erased Person' }] },
      ],
    };
    const out = scrubCarteDocument(published, ME);
    expect(out.changed).toBe(true);
    expect(out.doc).toEqual({
      version: 3,
      units: [
        { assoId: 'a1', cards: [{ userId: 'other', name: 'Other', role: null }] },
        { assoId: 'a2', cards: [] },
      ],
    });
    expect(JSON.stringify(out.doc)).not.toContain('Erased Person');

    const layout = { bubbles: [{ assoId: 'a1', selectedBureau: [ME, 'other'] }] };
    expect(scrubCarteDocument(layout, ME).doc).toEqual({
      bubbles: [{ assoId: 'a1', selectedBureau: ['other'] }],
    });
  });

  it('leaves a document that does not name the account untouched, and a map that is not live null', () => {
    const doc = { units: [{ cards: [{ userId: 'other', name: 'Other' }] }] };
    const out = scrubCarteDocument(doc, ME);
    expect(out).toEqual({ doc, changed: false });
    expect(out.doc).toBe(doc);
    expect(scrubCarteDocument(null, ME)).toEqual({ doc: null, changed: false });
  });

  it('writes back only the document that changed', () => {
    const layout = { bubbles: [{ selectedBureau: [ME] }] };
    expect(scrubbedCarteParams({ id: 'p1', layout, publication: null }, ME)).toEqual({
      params: ['p1', JSON.stringify({ bubbles: [{ selectedBureau: [] }] }), null],
      withheld: 0,
    });
    expect(scrubbedCarteParams({ id: 'p1', layout: {}, publication: null }, ME)).toBeNull();
  });
});

describe('the directory of a published carte after an erasure', () => {
  const ME = 'erased';
  /**
   * A directory: `a1` with a stored roster; `a2` (of the account) and `a3` (whose line names someone
   * the erasure cannot know - a member who left, a raw id) with a legacy line only (names).
   */
  const publication = () => ({
    units: [{ assoId: 'a1', cards: [{ userId: ME, name: 'Erased Person' }] }],
    directory: {
      heading: 'Annuaire',
      zones: [
        {
          label: 'Z',
          assos: [
            {
              assoId: 'a1',
              line: 'Erased Person (Tresoriere) - Other Person',
              members: [
                { userId: ME, name: 'Erased Person', role: 'Tresoriere' },
                { userId: 'other', name: 'Other Person', role: 'Membre' },
              ],
            },
            { assoId: 'a2', line: 'Erased Person - Other Person' },
            { assoId: 'a3', line: 'Third Person' },
          ],
        },
      ],
    },
  });

  it('re-derives a roster line from who is left and blanks EVERY legacy line, whoever it names', () => {
    const out = scrubbedCarteParams({ id: 'p1', layout: {}, publication: publication() }, ME);
    expect(out?.withheld).toBe(2);
    const written = JSON.parse(out!.params[2] as string);
    expect(written.directory.zones[0].assos).toEqual([
      {
        assoId: 'a1',
        line: 'Other Person',
        members: [{ userId: 'other', name: 'Other Person', role: 'Membre' }],
      },
      // Names and no id: no line can be searched, so every one is withheld at the first erasure.
      { assoId: 'a2', line: '' },
      { assoId: 'a3', line: '' },
    ]);
    expect(written.directory.heading).toBe('Annuaire');
    expect(JSON.stringify(written)).not.toContain('Erased Person');
  });

  it('is idempotent: a second pass over its own result changes nothing', () => {
    const first = scrubbedCarteParams({ id: 'p1', layout: {}, publication: publication() }, ME);
    const again = scrubbedCarteParams(
      { id: 'p1', layout: {}, publication: JSON.parse(first!.params[2] as string) },
      ME
    );
    expect(again).toBeNull();
  });

  it('leaves a directory with rosters and no legacy line, and a document with no directory, untouched', () => {
    const doc = {
      directory: {
        zones: [
          {
            assos: [
              {
                assoId: 'a1',
                line: 'Other Person',
                members: [{ userId: 'o', name: 'Other Person', role: '' }],
              },
              { assoId: 'a2', line: '' },
            ],
          },
        ],
      },
    };
    expect(settleCarteDirectory(doc)).toEqual({ doc, changed: false, withheld: 0 });
    const v1 = { bubbles: [{ assoId: 'a2' }] };
    expect(settleCarteDirectory(v1)).toEqual({
      doc: v1,
      changed: false,
      withheld: 0,
    });
  });
});

describe('eraseSocialRows - the order of the map locks', () => {
  it('locks the spaces, then the maps, before any row statement, then scrubs and reports what it withheld', async () => {
    const sqls: string[] = [];
    const db = {
      write: async (sql: string) => {
        sqls.push(sql);
        return 0;
      },
      read: async <T>(sql: string): Promise<T[]> => {
        sqls.push(sql);
        if (sql === CANDIDATE_CARTES_SQL) {
          return [
            {
              id: 'p1',
              layout: {},
              publication: { directory: { zones: [{ assos: [{ assoId: 'a2', line: 'X' }] }] } },
            },
          ] as T[];
        }
        return [];
      },
    };
    const result = await eraseSocialRows(db, 'erased');
    const at = (sql: string) => sqls.indexOf(sql);
    const firstRowStatement = sqls.findIndex((sql) =>
      ERASURE_ROW_STATEMENTS.some((s) => s.sql === sql)
    );
    expect(at(ERASURE_CARTE_SPACES_LOCK_SQL)).toBeGreaterThanOrEqual(0);
    expect(at(ERASURE_CARTE_SPACES_LOCK_SQL)).toBeLessThan(at(ERASURE_CARTES_LOCK_SQL));
    expect(at(ERASURE_CARTES_LOCK_SQL)).toBeLessThan(firstRowStatement);
    // Every post it writes is locked, in id order, before the first row statement writes one.
    expect(at(ERASURE_POST_LOCK_SQL)).toBeGreaterThanOrEqual(0);
    expect(at(ERASURE_POST_LOCK_SQL)).toBeLessThan(firstRowStatement);
    expect(at(WRITE_SCRUBBED_CARTE_SQL)).toBeGreaterThan(at(CANDIDATE_CARTES_SQL));
    expect(result.cartesWithheld).toEqual([{ id: 'p1', lines: 1 }]);
  });
});

describe('eraseSocialRows - the owed Le Cercle top-ups of a merged duplicate (D52)', () => {
  /** A fake port recording every statement, in order, with its parameters. */
  const recorder = () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      write: async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        return sql === MOVE_OWED_CERCLE_DELIVERIES_SQL ? 2 : 0;
      },
      read: async <T>(sql: string, params: unknown[]): Promise<T[]> => {
        calls.push({ sql, params });
        return [];
      },
    };
    return { db, calls };
  };
  const anonymise = ERASURE_ROW_STATEMENTS.find((s) => s.label === 'webhook_deliveries')!;

  it('moves them to the successor BEFORE the statement that anonymises the deliveries', async () => {
    const { db, calls } = recorder();
    const result = await eraseSocialRows(db, 'dup', 'target');
    const move = calls.findIndex((c) => c.sql === MOVE_OWED_CERCLE_DELIVERIES_SQL);
    expect(move).toBeGreaterThanOrEqual(0);
    expect(calls[move].params).toEqual(['dup', 'target']);
    expect(move).toBeLessThan(calls.findIndex((c) => c.sql === anonymise.sql));
    expect(result.counts.webhook_deliveries_moved).toBe(2);
  });

  /** A port whose `ACCOUNT_ERASED_SQL` read answers `erased`. */
  const withFact = (erased: boolean) => {
    const { db, calls } = recorder();
    const read = db.read;
    db.read = (async (sql: string, params: unknown[]) =>
      sql === ACCOUNT_ERASED_SQL
        ? (calls.push({ sql, params }), [{ erased }])
        : read(sql, params)) as typeof db.read;
    return { db, calls };
  };

  it('takes the account locks FIRST, sorted, for the erased account and its successor', async () => {
    const { db, calls } = withFact(false);
    await eraseSocialRows(db, 'zeta', 'alpha');
    // The event-slices advisory lock is the very first statement (before any row lock, WP-E); the only
    // read after it and before the account locks is the committed one that chose the lock set.
    expect(calls[0]).toEqual({ sql: EVENT_SLICES_LOCK_SQL, params: [EVENT_SLICES_LOCK_KEY] });
    expect(calls[1].sql).toBe(ACCOUNT_SUCCESSOR_SQL);
    expect(calls.slice(2, 4)).toEqual([
      { sql: ERASURE_ACCOUNT_LOCK_SQL, params: ['alpha'] },
      { sql: ERASURE_ACCOUNT_LOCK_SQL, params: ['zeta'] },
    ]);
    const plain = recorder();
    await eraseSocialRows(plain.db, 'solo');
    expect(plain.calls[0].sql).toBe(EVENT_SLICES_LOCK_SQL);
    expect(plain.calls[1]).toEqual({ sql: ERASURE_ACCOUNT_LOCK_SQL, params: ['solo'] });
  });

  it('an ERASED successor (read from the database under the lock): the full webhook_deliveries erasure runs on it AFTER the move, in the same transaction', async () => {
    const { db, calls } = withFact(true);
    const result = await eraseSocialRows(db, 'dup', 'target');
    const sqls = calls.map((c) => c.sql);
    const move = sqls.indexOf(MOVE_OWED_CERCLE_DELIVERIES_SQL);
    const fact = sqls.indexOf(ACCOUNT_ERASED_SQL);
    const closes = calls
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c.sql === anonymise.sql && c.params[0] === 'target');
    expect(sqls.indexOf(ERASURE_ACCOUNT_LOCK_SQL)).toBeLessThan(fact);
    expect(fact).toBeGreaterThan(move);
    expect(closes).toHaveLength(1);
    expect(closes[0].i).toBeGreaterThan(fact);
    expect(closes[0].c.params).toEqual(erasureParams(anonymise, 'target'));
    // The statement stamps `erasedAt` on every row it matches (it does not filter on a stamp).
    expect(anonymise.sql).toContain('"erasedAt" = COALESCE("erasedAt", now())');
    expect(calls[fact].params).toEqual(['target']);
    expect(result.counts.webhook_deliveries_moved).toBe(2);
  });

  it('a LIVE successor: the plain move and nothing closed under it', async () => {
    const { db, calls } = withFact(false);
    await eraseSocialRows(db, 'dup', 'target');
    expect(calls.some((c) => c.sql === anonymise.sql && c.params[0] === 'target')).toBe(false);
  });

  /** A port scripting the two reads: whether the target is erased, and who the target's erasure moves to. */
  const withTargetChain = (erasedAccounts: string[], successorReads: Array<string | null>) => {
    const { db, calls } = recorder();
    const read = db.read;
    let n = 0;
    db.read = (async (sql: string, params: unknown[]) => {
      if (sql === ACCOUNT_ERASED_SQL) {
        calls.push({ sql, params });
        return [{ erased: erasedAccounts.includes(params[0] as string) }];
      }
      if (sql === ACCOUNT_SUCCESSOR_SQL) {
        calls.push({ sql, params });
        const v = successorReads[Math.min(n++, successorReads.length - 1)];
        return v ? [{ successorId: v }] : [];
      }
      return read(sql, params);
    }) as typeof db.read;
    return { db, calls };
  };

  it('an erased target that was itself merged into S: ITS rows follow S (move T->S, then anonymise T), never anonymised first', async () => {
    const { db, calls } = withTargetChain(['target'], ['succ', 'succ']);
    const result = await eraseSocialRows(db, 'dup', 'target');
    const seq = calls
      .filter(
        (c) =>
          c.sql === MOVE_OWED_CERCLE_DELIVERIES_SQL ||
          (c.sql === anonymise.sql && ['dup', 'target'].includes(c.params[0] as string))
      )
      .map(
        (c) => `${c.sql === anonymise.sql ? 'anonymise' : 'move'}:${c.params.slice(0, 2).join('>')}`
      );
    // The dup's own move and anonymise, then the target's: the move to S comes BEFORE the target's anonymise.
    expect(seq.slice(0, 4)).toEqual([
      'move:dup>target',
      'anonymise:dup>[deleted]',
      'move:target>succ',
      'anonymise:target>[deleted]',
    ]);
    expect(calls.filter((c) => c.sql === ERASURE_ACCOUNT_LOCK_SQL).map((c) => c.params[0])).toEqual(
      ['dup', 'succ', 'target']
    );
    expect(result.counts.webhook_deliveries_erased_successor_moved).toBe(2);
  });

  it("both callers use the ONE function: the account's own pass and the close of an erased target run the same statements", async () => {
    const own = recorder();
    await eraseSocialRows(own.db, 'target', 'succ');
    const close = withTargetChain(['target'], ['succ']);
    await eraseSocialRows(close.db, 'dup', 'target');
    const pick = (calls: Array<{ sql: string; params: unknown[] }>) =>
      calls
        .filter((c) => c.sql === MOVE_OWED_CERCLE_DELIVERIES_SQL || c.sql === anonymise.sql)
        .map((c) =>
          [c.sql === anonymise.sql ? 'anonymise' : 'move', ...c.params.slice(0, 2)].join(':')
        )
        .filter((x) => x.startsWith('move:target') || x.startsWith('anonymise:target'));
    expect(pick(own.calls).slice(0, 2)).toEqual(['move:target:succ', 'anonymise:target:[deleted]']);
    expect(pick(close.calls).slice(0, 2)).toEqual(pick(own.calls).slice(0, 2));
  });

  it("a target's successor S that is ITSELF erased counts as none: the rows close under the target, never move onto a dead S", async () => {
    const { db, calls } = withTargetChain(['target', 'succ'], ['succ', 'succ']);
    await eraseSocialRows(db, 'dup', 'target');
    expect(
      calls.some((c) => c.sql === MOVE_OWED_CERCLE_DELIVERIES_SQL && c.params[1] === 'succ')
    ).toBe(false);
    expect(calls.some((c) => c.sql === anonymise.sql && c.params[0] === 'target')).toBe(true);
  });

  it('counts BOTH the move and the close for an erased target, and the webhook statement runs once per account', async () => {
    const { db, calls } = withTargetChain(['target'], [null]);
    const result = await eraseSocialRows(db, 'dup', 'target');
    expect(result.counts).toHaveProperty('webhook_deliveries_erased_successor_moved', 0);
    expect(calls.filter((c) => c.sql === anonymise.sql && c.params[0] === 'dup')).toHaveLength(1);
    expect(calls.filter((c) => c.sql === anonymise.sql && c.params[0] === 'target')).toHaveLength(
      1
    );
  });

  it('a target whose erasure was requested BETWEEN the successor read and the locks restarts the transaction', async () => {
    const { db } = withTargetChain(['target'], [null, 'succ']);
    await expect(eraseSocialRows(db, 'dup', 'target')).rejects.toBeInstanceOf(
      ErasureLockSetChangedError
    );
  });

  it('a successor BLANKED meanwhile needs no restart (its rows are simply anonymised)', async () => {
    const { db } = withTargetChain(['target'], ['succ', null]);
    await expect(eraseSocialRows(db, 'dup', 'target')).resolves.toBeDefined();
  });

  it('restarts ONCE, and a second change is an error, never a loop', async () => {
    let runs = 0;
    await expect(
      withLockSetRestart(async () => {
        runs++;
        if (runs === 1) throw new ErasureLockSetChangedError();
        return 'ok';
      })
    ).resolves.toBe('ok');
    runs = 0;
    await expect(
      withLockSetRestart(async () => {
        runs++;
        throw new ErasureLockSetChangedError();
      })
    ).rejects.toThrow('changed twice');
    expect(runs).toBe(2);
    await expect(withLockSetRestart(async () => Promise.reject(new Error('x')))).rejects.toThrow(
      'x'
    );
  });

  it("reads the erasure the way the contract says: the digest is the contract's, and an erasure is pending-or-completed-and-no-newer-account", () => {
    const contract = JSON.parse(
      readFileSync(join(__dirname, '../../../../libs/contracts/account-erasure-fact.json'), 'utf8')
    ) as { digestSql: string };
    expect(DIGEST_SQL).toBe(contract.digestSql.replace('{subject}', '$1'));
    expect(ACCOUNT_ERASED_SQL).toContain('"completedAt" IS NULL');
    expect(ACCOUNT_ERASED_SQL).toContain('u."createdAt" >= last_request.at');
  });

  it('moves nothing for an erasure that names no successor', async () => {
    const { db, calls } = recorder();
    const result = await eraseSocialRows(db, 'erased');
    expect(calls.some((c) => c.sql === MOVE_OWED_CERCLE_DELIVERIES_SQL)).toBe(false);
    expect(result.counts.webhook_deliveries_moved).toBeUndefined();
  });
});

describe('eraseSocialRows - the owed Le Cercle top-ups of an erased account', () => {
  it('marks every row erased, anonymises only the FINAL ones, and closes a park as a failure', () => {
    const anonymise = ERASURE_ROW_STATEMENTS.find((s) => s.label === 'webhook_deliveries')!;
    expect(anonymise.sql).toContain('"erasedAt" = COALESCE("erasedAt", now())');
    expect(anonymise.sql).toContain(`"userId" = CASE WHEN ${ERASED_DELIVERY_FINAL} THEN $2`);
    expect(anonymise.sql).toContain(`status = CASE WHEN status = 'parked' THEN 'failed'`);
    // A failed row with no next attempt awaits a human and is never re-sent: final, anonymised now.
    expect(ERASED_DELIVERY_FINAL).toContain(`status = 'failed' AND "nextAttemptAt" IS NULL`);
  });

  it('the settlement close needs the erasure mark, anonymises once, and takes the row by id', () => {
    expect(CLOSE_ERASED_DELIVERY_SQL).toContain('"erasedAt" IS NOT NULL');
    expect(CLOSE_ERASED_DELIVERY_SQL).toContain('"userId" <> $2');
    expect(CLOSE_ERASED_DELIVERY_SQL).toContain('WHERE id = $1');
    expect(CLOSE_ERASED_DELIVERY_SQL).toContain(ERASED_DELIVERY_FINAL);
    // The per-tick catch-up: the same predicate over every row, no id.
    expect(CLOSE_ALL_ERASED_DELIVERIES_SQL).not.toContain('id = $1');
    expect(CLOSE_ALL_ERASED_DELIVERIES_SQL).toContain('"userId" <> $1');
    expect(CLOSE_ALL_ERASED_DELIVERIES_SQL).toContain(ERASED_DELIVERY_FINAL);
  });

  it('records what it kept in the counts, and nothing when none is owed', async () => {
    const run = async (owed: Array<{ id: string }>) =>
      eraseSocialRows(
        {
          write: async () => 0,
          read: async <T>(sql: string): Promise<T[]> =>
            (sql === OWED_DELIVERIES_KEPT_SQL ? owed : []) as T[],
        },
        'erased'
      );
    expect((await run([{ id: 'a' }, { id: 'b' }])).counts.webhook_deliveries_owed_kept).toBe(2);
    expect((await run([])).counts.webhook_deliveries_owed_kept).toBeUndefined();
  });
});

describe('scrubPolls', () => {
  const ME = 'erased';

  it('takes the account vote out of a NAMED poll: the tally drops by one', () => {
    const { polls, changed } = scrubPolls(
      [
        {
          id: 'p',
          options: [
            { id: 'a', votes: [ME, 'x'] },
            { id: 'b', votes: ['y'] },
          ],
          votesByUser: { [ME]: ['a'], x: ['a'], y: ['b'] },
        },
      ],
      ME
    ) as { polls: Array<Record<string, any>>; changed: boolean };
    expect(changed).toBe(true);
    expect(polls[0].options[0].votes).toEqual(['x']);
    expect(polls[0].options[1].votes).toEqual(['y']);
    expect(polls[0].votesByUser).toEqual({ x: ['a'], y: ['b'] });
  });

  it('keeps an ANONYMOUS tally - nothing says which option was theirs - and drops them from voters', () => {
    const { polls } = scrubPolls(
      [{ id: 'p', anonymous: true, options: [{ id: 'a', votes: 3 }], voters: ['x', ME, 'z'] }],
      ME
    ) as { polls: Array<Record<string, any>> };
    expect(polls[0].options[0].votes).toBe(3);
    expect(polls[0].voters).toEqual(['x', 'z']);
  });

  it('reports no change on a poll the account never voted on', () => {
    expect(
      scrubPolls([{ id: 'p', options: [{ id: 'a', votes: ['x'] }], votesByUser: { x: ['a'] } }], ME)
        .changed
    ).toBe(false);
  });
});

describe('mentions of the erased account', () => {
  it('rewrites the token in somebody else comment text, any case, and leaves other mentions', () => {
    const { comments, changed } = scrubComments(
      [{ id: 'c', userId: 'x', text: 'hi @[ERASED] and @[other]', likes: [] }],
      'erased'
    ) as { comments: Array<{ text: string }>; changed: boolean };
    expect(changed).toBe(true);
    expect(comments[0].text).toBe('hi @[deleted] and @[other]');
  });

  it('escapes the id in the candidate pattern', () => {
    expect(mentionLikePattern('a_b')).toBe(String.raw`%@[a\_b]%`);
  });
});

describe('jsonStringLikePattern', () => {
  it('matches the id as a whole JSON string and escapes LIKE metacharacters', () => {
    expect(jsonStringLikePattern('abc')).toBe('%"abc"%');
    expect(jsonStringLikePattern('a_b%c')).toBe('%"a\\_b\\%c"%');
  });
});

/**
 * The route as the erasure queue calls it: workspaces first (which may throw), then ONE transaction,
 * then the feed cache - and a failure before the transaction leaves the transaction unrun, so the
 * retry starts from a consistent state.
 */
describe('InternalController.deleteUserData', () => {
  const SECRET = 'erasure-secret';

  function make(
    opts: {
      workspacesFail?: boolean;
      candidates?: unknown[];
      revoke?: () => Promise<Set<string>>;
      /** The live cashier rows `LIVE_CASHIERS_SQL` reads, after the removal attempt. */
      cashiers?: Array<{ associationId: string; vendorToken: string; detached: boolean }>;
    } = {}
  ) {
    process.env.INTERNAL_SECRET = SECRET;
    const queries: string[] = [];
    const manager = {
      query: jest.fn(async (sql: string, _params?: unknown[]) => {
        queries.push(sql);
        if (sql.includes('FROM lydia_cashiers WHERE')) return opts.cashiers ?? [];
        if (sql.trim().startsWith('SELECT')) return opts.candidates ?? [];
        return [[], 1];
      }),
    };
    const postRepo = {
      manager: {
        query: manager.query,
        transaction: jest.fn(async (cb: (m: typeof manager) => unknown) => cb(manager)),
      },
    };
    const postMediaRetention = { keepForAssociation: jest.fn(async () => undefined) };
    const channelService = {
      removeAccountFromWorkspaces: jest.fn(async () => {
        if (opts.workspacesFail) throw new Error('account removal incomplete: 1/1');
        return 2;
      }),
      announceErasedPins: jest.fn(async () => 0),
    };
    const redis = { incr: jest.fn(async () => 1), deleteByPattern: jest.fn(async () => 0) };
    const lydiaCashiers = {
      revokeBeforeErasure: jest.fn(opts.revoke ?? (async () => new Set<string>())),
    };
    const products = {
      deliverOwedTopUpsBeforeErasure: jest.fn(async () => ({ delivered: 0, stillOwed: 0 })),
    };
    const controller = new InternalController(
      postRepo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      channelService as never,
      redis as never,
      postMediaRetention as never,
      lydiaCashiers as never,
      products as never
    );
    return { controller, queries, postRepo, channelService, manager, lydiaCashiers, products };
  }

  it('asks Lydia to remove the numbers of the account cashier rows BEFORE the rows go', async () => {
    const { controller, postRepo, lydiaCashiers } = make();
    await controller.deleteUserData('erased', SECRET);
    expect(lydiaCashiers.revokeBeforeErasure).toHaveBeenCalledWith('erased');
    expect(lydiaCashiers.revokeBeforeErasure.mock.invocationCallOrder[0]).toBeLessThan(
      postRepo.manager.transaction.mock.invocationCallOrder[0]
    );
  });

  it('DETACHES an unconfirmed Tresorier or Vendeur row before the delete, and the delete never runs first', () => {
    const labels = ERASURE_ROW_STATEMENTS.map((s) => s.label);
    const detach = ERASURE_ROW_STATEMENTS.find((s) => s.label === 'lydia_cashiers_detached')!;
    expect(labels.indexOf('lydia_cashiers_detached')).toBeLessThan(
      labels.indexOf('lydia_cashiers')
    );
    // Only a LIVE, non-Responsable row, and the person, their phone digits and nothing else go.
    expect(detach.sql).toMatch(/SET "userId" = NULL, "detachedAt" = now\(\)/);
    expect(detach.sql).toContain(`"removedAt" IS NULL AND role <> 'responsable'`);
    expect(detach.sql).not.toMatch(/"phoneSealed"/);
  });

  it('says a detached cashier row at LOG (it ends by itself) and a deleted LIVE one at ERROR', async () => {
    const { controller } = make({
      cashiers: [
        { associationId: 'asso-detached', vendorToken: 'v-1', detached: true },
        { associationId: 'asso-deleted', vendorToken: 'v-2', detached: false },
      ],
    });
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    await controller.deleteUserData('erased', SECRET);
    expect(String(log.mock.calls)).toContain('detached a cashier row of association asso-detached');
    expect(
      String(log.mock.calls.filter((c) => String(c[0]).includes('detached a cashier row')))
    ).not.toContain('user=');
    expect(String(error.mock.calls)).not.toContain('asso-detached');
    expect(String(error.mock.calls)).toContain(
      'deleted a LIVE cashier row: association asso-deleted'
    );
    log.mockRestore();
    error.mockRestore();
  });

  it('DELIVERS THE OWED CERCLE TOP-UPS FIRST, then erases, and says so when some stay owed', async () => {
    const { controller, postRepo, products } = make();
    products.deliverOwedTopUpsBeforeErasure.mockResolvedValue({ delivered: 1, stillOwed: 1 });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    postRepo.manager.query.mockImplementation(async (sql: string) =>
      sql === OWED_DELIVERIES_KEPT_SQL
        ? [{ id: 'd1' }]
        : sql.trim().startsWith('SELECT')
          ? []
          : [[], 1]
    );
    await controller.deleteUserData('erased', SECRET);
    expect(products.deliverOwedTopUpsBeforeErasure).toHaveBeenCalledWith('erased');
    expect(products.deliverOwedTopUpsBeforeErasure.mock.invocationCallOrder[0]).toBeLessThan(
      postRepo.manager.transaction.mock.invocationCallOrder[0]
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Cercle top-up(s) still owed'));
  });

  it('NEVER delivers the owed top-ups first when a merge names a successor (they follow the successor)', async () => {
    const { controller, products } = make();
    await controller.deleteUserData('dup', SECRET, 'target');
    expect(products.deliverOwedTopUpsBeforeErasure).not.toHaveBeenCalled();
  });

  it('says the owed count is unknown, never 0, when it could not be read', async () => {
    const { controller, products } = make();
    products.deliverOwedTopUpsBeforeErasure.mockResolvedValue({ delivered: 0, stillOwed: null });
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    await controller.deleteUserData('erased', SECRET);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('stillOwed=unknown'));
    log.mockRestore();
  });

  it('runs every statement and the reaction removal inside one transaction', async () => {
    const { controller, queries, postRepo } = make();
    await expect(controller.deleteUserData('erased', SECRET)).resolves.toEqual({
      ok: true,
      successor: null,
      webhookDeliveriesMoved: 0,
    });

    expect(postRepo.manager.transaction).toHaveBeenCalledTimes(1);
    for (const s of ERASURE_STATEMENTS) expect(queries).toContain(s.sql);
  });

  it('writes no proposal before the last post lock: the scrub comes first (lockPostRow order)', async () => {
    const { controller, queries } = make({
      candidates: [{ id: 'touched', comments: [{ id: 'c', userId: 'erased' }], polls: [] }],
    });
    await controller.deleteUserData('erased', SECRET);
    const lastPostLock = queries.lastIndexOf(WRITE_SCRUBBED_POST_SQL);
    const firstProposalWrite = queries.findIndex((q) =>
      ERASURE_PROPOSAL_STATEMENTS.some((s) => s.sql === q)
    );
    expect(lastPostLock).toBeGreaterThan(-1);
    expect(firstProposalWrite).toBeGreaterThan(lastPostLock);
    // No statement of the head names the proposals table.
    expect(ERASURE_ROW_STATEMENTS.filter((s) => /\bproposals\b/.test(s.sql))).toEqual([]);
  });

  it('raises the access revision of every salon whose allowlist it drops the name from', () => {
    // An access write like any other: a settings panel still showing the name must be refused.
    const drop = ERASURE_ROW_STATEMENTS.find((s) => s.label === 'channel_allowed_users');
    expect(drop?.sql).toMatch(/"accessRevision"\s*=\s*"accessRevision"\s*\+\s*1/);
  });

  it('locks its associations before any other statement of the transaction (the remove order)', async () => {
    const { controller, queries } = make();
    await controller.deleteUserData('erased', SECRET);
    const lock = queries.indexOf(ERASURE_ASSOCIATION_LOCK_SQL);
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(queries.indexOf(ERASED_PINS_SQL));
    expect(lock).toBeLessThan(
      queries.findIndex((q) => ERASURE_STATEMENTS.some((s) => s.sql === q))
    );
    expect(ERASURE_ASSOCIATION_LOCK_SQL).toMatch(/ORDER BY a\.id\s+FOR NO KEY UPDATE OF a$/);
    // What hangs off a post or a form row the erasure deletes is a source too.
    expect(ERASURE_ASSOCIATION_LOCK_SQL).toMatch(/JOIN posts p ON p\.id = pr\."postId"/);
    expect(ERASURE_ASSOCIATION_LOCK_SQL).toMatch(/FROM form_respondents fr/);
  });

  it('voids with the decidedBy the proposals service writes', () => {
    const voided = ERASURE_PROPOSAL_STATEMENTS.find((s) => s.label === 'proposals_voided');
    expect(voided?.sql).toContain(`'${PROPOSAL_VOIDED_BY}'`);
  });

  it('rewrites only the posts the account actually touched', async () => {
    const { controller, manager } = make({
      candidates: [
        { id: 'touched', comments: [{ id: 'c', userId: 'erased' }], polls: [] },
        // The LIKE filter is a candidate filter: a mention in text is not a comment of theirs.
        { id: 'untouched', comments: [{ id: 'c', userId: 'x', text: '"erased"' }], polls: [] },
      ],
    });
    await controller.deleteUserData('erased', SECRET);

    const writes = manager.query.mock.calls.filter(
      ([sql]) => String(sql) === WRITE_SCRUBBED_POST_SQL
    );
    expect(writes).toHaveLength(1);
    expect(writes[0][1]?.[0]).toBe('touched');
  });

  it('throws before the transaction when a community could not be processed, so the queue retries', async () => {
    const { controller, postRepo } = make({ workspacesFail: true });
    await expect(controller.deleteUserData('erased', SECRET)).rejects.toThrow(/incomplete/);
    expect(postRepo.manager.transaction).not.toHaveBeenCalled();
  });
});

describe('the erasure order against the tier paths', () => {
  const at = (label: string) => ERASURE_ROW_STATEMENTS.findIndex((st) => st.label === label);

  // A settlement locks its checkout row, inserts its purchase record, writes a tag; a closing locks
  // its record, writes a tag. The erasure must take them in THAT order: records before checkouts
  // would miss a record still uncommitted and leave it the real id; tags first would deadlock.
  it('rewrites product_checkouts, then purchase_records, then deletes user_tags - in that order', () => {
    const positions = ERASURE_TIER_ORDER.map(at);
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((x, y) => x - y)).toEqual(positions);
    expect(ERASURE_TIER_ORDER).toEqual(['product_checkouts', 'purchase_records', 'user_tags']);
  });

  it('names every table it orders exactly once', () => {
    for (const label of ERASURE_TIER_ORDER) {
      expect(ERASURE_ROW_STATEMENTS.filter((st) => st.label === label)).toHaveLength(1);
    }
  });
});
