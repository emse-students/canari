import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  MODERATION_ACTS,
  HANDLED_MODERATION_RECORD_DAYS,
  journalModerationAct,
  journalVisibleSql,
  readCommunityJournal,
  readJournal,
  staffCapacity,
  type ModerationAct,
} from './moderation-journal';

/**
 * EVERY MODERATION ACT IS JOURNALED, AND A NEW ONE CANNOT FORGET IT (owner, 2026-11-15, decision 13;
 * docs/wiki/moderation-and-blocking.md#the-moderation-journal-decision-13).
 *
 * Read from the SOURCE, as the account erasure's coverage is read from the schema: every controller
 * route whose handler asks a moderation predicate (or sits behind the platform admin's guard) must be
 * listed in {@link ROUTES} - with the acts it journals, or as exempt with the reason. A route listed and
 * gone fails too, so the list cannot rot. Routes whose predicate is asked in the SERVICE (a post's
 * delete, a comment's delete or hide, a viewer's removal, a replay's moderation read) cannot be found
 * by the controller's text, so they are listed by hand - and every act of {@link MODERATION_ACTS} must
 * be written by some `act: '...'` in the source, so an act nobody journals any more is found as well.
 *
 * The table is APPEND-ONLY: one INSERT (the helper), the erasure's anonymisations, the retention's
 * DELETE - and no other statement touches it.
 */

const SRC = join(__dirname, '..');

function files(dir: string, keep: (name: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path, keep));
    else if (keep(name)) out.push(path);
  }
  return out;
}

/** Source without its comments: a predicate named in a docblock is not a predicate asked. */
const withoutComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const ROUTE = /@(Get|Post|HttpPost|Patch|Put|Delete)\(/g;
const MODERATION_PREDICATE =
  /\b(mayModerate\w*|isContentModerator|assertModerator|assertModeratesUser|assertModeratesPost|assertModeratesBroadcaster|assertStaff|assertContentModerator|mayReadToModeratePost)\b|GlobalAdminGuard/;

/** `file#handler` -> the body of each route handler (its decorators included), comments removed. */
function routeHandlers(): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of files(SRC, (n) => n.endsWith('.controller.ts'))) {
    const src = withoutComments(readFileSync(file, 'utf8'));
    for (const m of src.matchAll(ROUTE)) {
      // The handler's whole decorator block (a guard may sit above the route's decorator or below
      // it), through the method's closing brace at the class's indentation.
      let start = m.index ?? 0;
      for (;;) {
        const lineStart = src.lastIndexOf('\n', start - 2) + 1;
        if (!/^\s*@/.test(src.slice(lineStart, start - 1))) break;
        start = lineStart;
      }
      const end = src.indexOf('\n  }\n', m.index ?? 0);
      const chunk = src.slice(start, end < 0 ? src.length : end);
      const name = /\n\s*(?:async\s+)?([a-zA-Z_]\w*)\s*\(/.exec(src.slice(m.index ?? 0, end))?.[1];
      if (name) out.set(`${relative(SRC, file).replace(/\\/g, '/')}#${name}`, chunk);
    }
  }
  return out;
}

type Disposition = { journals: ModerationAct[] } | { exempt: string };

/**
 * THE ROUTE LIST. A route that takes a moderation act names the acts it journals; a route that only
 * reads names why reading it is not an act its peers must read.
 */
const ROUTES: Record<string, Disposition> = {
  'moderation/moderation.controller.ts#listReports': {
    // The queue is the work itself; only an UNPUBLISHED text it serves is a moderation read (#3561).
    journals: ['moderation_read'],
  },
  'moderation/moderation.controller.ts#reviewReport': {
    journals: ['report_reviewed', 'report_dismissed'],
  },
  'moderation/moderation.controller.ts#muteUser': { journals: ['user_muted'] },
  'moderation/moderation.controller.ts#unmuteUser': { journals: ['user_unmuted'] },
  'moderation/moderation.controller.ts#listMutedUsers': {
    exempt: 'the list of the mutes in scope: each mute is journaled when it is taken',
  },
  'moderation/moderation.controller.ts#deleteReportedComment': { journals: ['comment_removed'] },
  'posts/posts.controller.ts#getHiddenPosts': {
    exempt:
      'the hidden-posts queue: each row is there by a hide that was journaled, and reading the queue is the work itself',
  },
  'posts/posts.controller.ts#unmaskPost': { journals: ['post_unmasked'] },
  'posts/posts.controller.ts#hidePost': { journals: ['post_hidden'] },
  'posts/posts.controller.ts#unhidePost': { journals: ['post_unhidden'] },
  // Predicates asked in the service: listed by hand.
  'posts/posts.controller.ts#getPost': { journals: ['moderation_read'] },
  'posts/posts.controller.ts#listComments': { journals: ['moderation_read'] },
  'posts/posts.controller.ts#deletePost': { journals: ['post_deleted'] },
  'posts/posts.controller.ts#deleteComment': { journals: ['comment_removed'] },
  'posts/posts.controller.ts#hideComment': { journals: ['comment_hidden'] },
  'posts/posts.controller.ts#restoreComment': { journals: ['comment_restored'] },
  'lives/lives.controller.ts#withdraw': { journals: ['broadcaster_withdrawn'] },
  'lives/lives.controller.ts#withdrawn': {
    exempt:
      'the list of withdrawn broadcasters in scope: each withdrawal is journaled when it is taken',
  },
  'lives/lives.controller.ts#broadcasterStanding': {
    exempt:
      "a person's standing (cuts, suspension, withdrawal): records of acts already journaled, no content",
  },
  'lives/lives.controller.ts#liftWithdrawal': { journals: ['broadcaster_reinstated'] },
  'lives/lives.controller.ts#cut': { journals: ['live_cut'] },
  'lives/lives.controller.ts#replay': { journals: ['moderation_read'] },
  'lives/lives.controller.ts#removeViewer': { journals: ['live_viewer_removed'] },
  'lives/live-chat.controller.ts#hide': { journals: ['live_chat_line_hidden'] },
  'minesweeper/minesweeper.controller.ts#removeScore': { journals: ['game_score_removed'] },
  'minesweeper/minesweeper.controller.ts#listBans': {
    exempt: 'the list of the bans: each ban is journaled when it is taken',
  },
  'minesweeper/minesweeper.controller.ts#profile': {
    exempt:
      'a read of the rhythm of a game for a global admin; the replay read it sits beside is logged at warn, and no one is acted on',
  },
  'minesweeper/minesweeper.controller.ts#ban': { journals: ['game_banned'] },
  'minesweeper/minesweeper.controller.ts#unban': { journals: ['game_unbanned'] },
  'channels/community-nicknames.controller.ts#clearReported': { journals: ['nickname_cleared'] },
  'internal/internal-moderation.controller.ts#mayModerateUser': {
    exempt:
      "core-service asks the scope of a bio erasure; the act is core's, recorded in bio_erasures, which the journal ADOPTS",
  },
};

describe('the moderation journal: every moderation route is listed (decision 13)', () => {
  const handlers = routeHandlers();

  it('every route that asks a moderation predicate is in the route list', () => {
    const unlisted = [...handlers]
      .filter(([, body]) => MODERATION_PREDICATE.test(body))
      .map(([key]) => key)
      .filter((key) => !(key in ROUTES));
    const platformOnly = unlisted.filter((key) => /GlobalAdminGuard/.test(handlers.get(key) ?? ''));
    // The platform admin's console routes that are not moderation (an association's settings, a
    // space's, usage, the legacy dues, read grants, the creation of a reporting scheme): guarded by the claim, they moderate no one.
    const notModeration = platformOnly.filter((key) =>
      /^(associations\/admin-associations|spaces\/spaces|usage\/usage|users\/legacy-cotisations-admin|read-grants\/read-grants|vss\/vss)\.controller\.ts#/.test(
        key
      )
    );
    expect(unlisted.filter((k) => !notModeration.includes(k))).toEqual([]);
  });

  it('every listed route exists', () => {
    expect(Object.keys(ROUTES).filter((key) => !handlers.has(key))).toEqual([]);
  });

  it('every act is written by the source, and every listed act is one', () => {
    // Every act is named by the code that takes it - outside the journal's own module, which lists
    // them all (an act named nowhere else is one nobody journals any more).
    const source = files(
      SRC,
      (n) => n.endsWith('.ts') && !n.endsWith('.spec.ts') && n !== 'moderation-journal.ts'
    )
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    expect(MODERATION_ACTS.filter((act) => !source.includes(`'${act}'`))).toEqual([]);
    const listed = Object.values(ROUTES).flatMap((d) => ('journals' in d ? d.journals : []));
    expect(listed.filter((act) => !(MODERATION_ACTS as readonly string[]).includes(act))).toEqual(
      []
    );
  });
});

describe('the moderation journal is append-only', () => {
  const statements = files(
    SRC,
    (n) => n.endsWith('.ts') && !n.endsWith('.spec.ts') && !n.includes('.it-fixture')
  )
    .flatMap((f) => {
      const src = readFileSync(f, 'utf8');
      return [...src.matchAll(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+moderation_journal\b/g)].map(
        (m) => `${relative(SRC, f).replace(/\\/g, '/')}: ${m[1]}`
      );
    })
    .sort();

  it('one INSERT (the helper), the erasure UPDATEs, one retention DELETE - nothing else', () => {
    expect(statements).toEqual([
      'forms/forms-reminder.scheduler.ts: DELETE FROM',
      'internal/account-erasure.ts: UPDATE',
      'internal/account-erasure.ts: UPDATE',
      'internal/account-erasure.ts: UPDATE',
      'moderation/moderation-journal.ts: INSERT INTO',
    ]);
  });
});

describe('the journal capacity and scope fragments', () => {
  it("a staff act is the platform admin's or a scoped moderator's", () => {
    expect(staffCapacity(true)).toBe('platform');
    expect(staffCapacity(false)).toBe('moderator');
  });

  it("the scope never reads a platform or author row as a peer's: only moderator and bureau rows have peers", () => {
    const sql = journalVisibleSql('j', '$1');
    expect(sql).toContain(`j."actedAs" = 'moderator'`);
    expect(sql).toContain(`j."actedAs" = 'bureau'`);
    expect(sql).not.toContain(`'platform'`);
    expect(sql).not.toContain(`'author'`);
  });
});

describe('the community journal (owner, 2026-12-26): scoped by the community, read by its current moderators', () => {
  /** A fake database recording every statement and answering with `answer`. */
  function fakeDb(answer: unknown[] = []) {
    const calls: { sql: string; params: unknown[] }[] = [];
    return {
      calls,
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return answer;
      }),
    };
  }

  it('a community act is ONE insert carrying the community id, with no notice query, association or author place', async () => {
    const db = fakeDb();
    await journalModerationAct(db as never, {
      act: 'community_message_removed',
      capacity: 'community',
      communityId: 'ws-1',
      actorId: 'mod-1',
      target: { kind: 'community_msg', id: 'msg-1', channelId: 'salon-1' },
    });
    // The insert alone: no place lookup before it, no bell notice after it.
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0].sql).toContain('INSERT INTO moderation_journal');
    expect(db.calls[0].params).toEqual([
      'community_message_removed',
      'community',
      'community_msg',
      'msg-1',
      'salon-1',
      null,
      null,
      null,
      'mod-1',
      null,
      'ws-1',
    ]);
  });

  it('refuses an entry whose capacity and community id disagree', async () => {
    const db = fakeDb();
    await expect(
      journalModerationAct(db as never, {
        act: 'nickname_cleared',
        capacity: 'community',
        actorId: 'mod-1',
        target: { kind: 'user', id: 'u1' },
      })
    ).rejects.toThrow('go together');
    await expect(
      journalModerationAct(db as never, {
        act: 'nickname_cleared',
        capacity: 'moderator',
        communityId: 'ws-1',
        actorId: 'mod-1',
        target: { kind: 'user', id: 'u1' },
      })
    ).rejects.toThrow('go together');
    expect(db.calls).toEqual([]);
  });

  it("the community's read keys on the community and the window alone: no actor clause, no name join", async () => {
    const db = fakeDb();
    await readCommunityJournal(db as never, 'ws-1', { limit: 10, offset: 0 });
    const { sql, params } = db.calls[0];
    expect(sql).toContain(`j."actedAs" = 'community' AND j."placeCommunityId" = $1::uuid`);
    expect(sql).toContain('make_interval(days => $2)');
    // A former moderator reads nothing of his own lines: no `actorId = viewer` shortcut exists.
    expect(sql).not.toMatch(/actorId" = \$/);
    expect(sql).not.toMatch(/JOIN|displayName|associations/);
    expect(params).toEqual(['ws-1', HANDLED_MODERATION_RECORD_DAYS, 10, 0]);
  });

  it('the global read never serves a community row, to a peer, an actor or the platform admin', async () => {
    for (const isGlobalAdmin of [true, false]) {
      const db = fakeDb();
      await readJournal(db as never, { userId: 'u1', isGlobalAdmin }, { limit: 10, offset: 0 });
      expect(db.calls[0].sql).toContain(`j."actedAs" <> 'community' AND`);
    }
  });
});

describe('the journal CHECK lists fit their columns (a value longer than its varchar fails only on PostgreSQL)', () => {
  const migrations = join(__dirname, '..', 'migrations');
  const sql = ['195_moderation_journal.sql', '257_community_moderation_journal.sql']
    .map((f) => readFileSync(join(migrations, f), 'utf8'))
    .join('\n');
  /** The quoted literals of the CHECK on `column`, as the migrations list them. */
  const literals = (constraint: string): string[] =>
    [...sql.matchAll(new RegExp(`"${constraint}"[\\s\\S]*?\\)\\);?\\n`, 'g'))]
      .flatMap((m) => [...m[0].matchAll(/'([a-z_]+)'/g)].map((l) => l[1]))
      .filter((v) => v.length > 0);

  it('every targetKind fits varchar(16), every actedAs varchar(16), every act varchar(40)', () => {
    expect(literals('CHK_moderation_journal_target_kind').filter((v) => v.length > 16)).toEqual([]);
    expect(literals('CHK_moderation_journal_acted_as').filter((v) => v.length > 16)).toEqual([]);
    expect(MODERATION_ACTS.filter((a) => a.length > 40)).toEqual([]);
    expect(literals('CHK_moderation_journal_target_kind')).toContain('community_msg');
  });
});
