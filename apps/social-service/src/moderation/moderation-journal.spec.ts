import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  MODERATION_ACTS,
  journalVisibleSql,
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
