/**
 * THE LIMITS OF A COMMUNITY NICKNAME, the server's half of `libs/contracts/conversation-nickname.json`
 * (the frontend's `nicknameRules.ts` is the other; each side's spec walks the contract's cases).
 *
 * Mirrors the profile's name fields (owner, 2026-10-14): NFKC, control and format characters dropped,
 * trimmed, at most {@link NICKNAME_MAX_LENGTH} code points - the unit `varchar(100)` counts. A value
 * empty once normalized is a RESET, never an empty nickname.
 *
 * The rule itself is `visible-text.ts`, kept byte-identical on both sides (a declared duplicate).
 */

import { memberCanModerateSql } from './moderation-grant';

export {
  NICKNAME_MAX_LENGTH,
  NICKNAME_TOO_LONG,
  normalizeNickname,
  type NicknameNormalization,
} from './visible-text';

/** 403 `code`: only a moderator names somebody in a community; a member may only clear their own. */
export const NICKNAME_REQUIRES_MODERATION = 'NICKNAME_REQUIRES_MODERATION';

/**
 * 403 `code`: the actor is MUTED (owner, 2026-11-15, decision 6 and 9): a muted person names nobody
 * in a community - the one thing left to them is clearing their own nickname.
 */
export const NICKNAME_ACTOR_MUTED = 'NICKNAME_ACTOR_MUTED';

/** 404 `code`: the person named is not a member of this community. */
export const NICKNAME_TARGET_NOT_MEMBER = 'NICKNAME_TARGET_NOT_MEMBER';

/**
 * Who may write `target`'s nickname in a community - THE ONLY definition (owner, 2026-10-14 and
 * 2026-10-18): a moderator (`roleGrantsModeration`, the grant the client is handed as
 * `viewerCanModerate`) names anybody; the person named may always CLEAR their own, moderator or not.
 */
export function mayWriteCommunityNickname(input: {
  actorIsTarget: boolean;
  isReset: boolean;
  actorCanModerate: boolean;
}): boolean {
  if (input.actorCanModerate) return true;
  return input.actorIsTarget && input.isReset;
}

/**
 * Whether a MUTED actor's write is refused: any write but clearing their own nickname. The mute is
 * the platform's sanction ([moderation-authority](docs/wiki/moderation-authority.md#sanctions)); a
 * community moderator who is muted keeps no power to rename a member, and can still take back the
 * name they carry themselves.
 */
export function mutedActorRefused(input: {
  actorMuted: boolean;
  actorIsTarget: boolean;
  isReset: boolean;
}): boolean {
  return input.actorMuted && !(input.actorIsTarget && input.isReset);
}

/**
 * A REPORT NAMES ONE VERSION OF A NICKNAME: `<member row id>@<set-at ms>`. A report is filed once per
 * reporter per subject (`content_reports_reporter_content_uniq`), so naming the member row alone would
 * let one report of a first insult forbid reporting the next one set on the same person; and the
 * moderator reading it must see whether what was reported is still what is shown.
 */
export function nicknameReportSubject(memberRowId: string, setAtMs: number): string {
  return `${memberRowId}@${setAtMs}`;
}

/** The two halves of {@link nicknameReportSubject}, or null for a value that is not one. */
export function parseNicknameReportSubject(
  subject: string
): { memberRowId: string; setAtMs: number } | null {
  const match = /^([0-9a-f-]{36})@(\d{1,16})$/i.exec(subject);
  if (!match) return null;
  return { memberRowId: match[1].toLowerCase(), setAtMs: Number(match[2]) };
}

/**
 * The join condition of a nickname report `r` (a `content_reports` row) to the member row `m` it
 * names. The uuid is cast inside a CASE, so only a nickname report's subject is ever cast (another
 * type's `contentId` is no uuid), and the comparison is on the primary key's own type, so the member
 * lookup uses its index rather than a text cast of every row.
 */
export function nicknameReportMemberSql(r: string, m: string): string {
  return `${m}.id = (CASE WHEN ${r}."contentType" = 'nickname' THEN split_part(${r}."contentId", '@', 1)::uuid END)`;
}

/**
 * THE COMMUNITY MODERATOR NEVER JUDGES THEIR OWN CASE (lead, 2026-11-30, reversible): SQL, the member
 * row `m` a nickname report names is not `reader`'s (an expression) own, and its nickname was not set
 * by `reader`. ONE definition: the moderators' list, their dismissal (`CommunityNicknamesService`),
 * who is told of a report and the bell gate that keeps the notice
 * ({@link communityModeratesNicknameReportSql}) all read it, so a case kept from a moderator's list is
 * never on their bell either.
 */
export function notOwnNicknameCaseSql(m: string, reader: string): string {
  return `(${m}."userId" <> ${reader} AND ${m}."nicknameSetBy" IS DISTINCT FROM ${reader})`;
}

/**
 * SQL: user `reader` (an expression) MODERATES nickname report row `r` in its community: they hold the
 * moderation grant there (`memberCanModerateSql`, the twin of `memberCanModerate`, the community's own
 * door) and it is not their own case ({@link notOwnNicknameCaseSql}). A report of another type answers
 * false. One definition for who is TOLD of a reported nickname (`REPORT_REGULATORS_SQL`) and for the
 * bell gate that keeps the notice (`BELL_ROW_GATE.community_nickname_report`), owner, 2026-12-01.
 */
export function communityModeratesNicknameReportSql(r: string, reader: string): string {
  return `EXISTS (SELECT 1 FROM channel_members cn_named
      JOIN channel_members cn_mod ON cn_mod."workspaceId" = cn_named."workspaceId" AND cn_mod."userId" = ${reader}
      WHERE ${nicknameReportMemberSql(r, 'cn_named')}
        AND ${notOwnNicknameCaseSql('cn_named', reader)}
        AND ${memberCanModerateSql('cn_mod')})`;
}

/**
 * SQL: member row `m` HAS a nickname, as opposed to a CLEARED one - in the plaintext, or, once the
 * server holds none, in a current sealed record that states no reset and mirrors exactly the row's
 * revision. A clear stamps the instant and moves the revision, so a record it passed is behind, and a
 * sealed clear says `isReset`: neither stands. EQUALITY, never "or later": a record ahead of the row
 * would come to stand once a clear moved the revision up to it (the writer refuses one too). Presence
 * only: the server never reads the text.
 *
 * Where the server must know that a version stands without holding it: accepting a report of it, and
 * journaling its clear.
 */
export function nicknameStandsSql(m: string): string {
  return `(${m}.nickname IS NOT NULL OR EXISTS (SELECT 1 FROM sealed_nickname_records snr
      WHERE snr."memberId" = ${m}.id AND snr."status" = 'current' AND snr."isReset" = false
        AND snr."basedOnPlainRev" = ${m}."nicknameRev"))`;
}

/**
 * SQL: `r`'s subject is the version `m` shows NOW (member row id and set-at instant, both). One
 * definition, for the moderators' list, the clear and its re-check under the lock.
 *
 * KEYED ON THE VERSION, NEVER ON THE PRESENCE OF THE PLAINTEXT: a report names a version that had a
 * text when it was filed, and a clear or a replacement moves the instant, so "the version is the one
 * shown" already says "it is not a reset". Once the server holds no plaintext (the nicknames' last
 * step) a test on `nickname IS NOT NULL` would be false for every version: a moderator's rename would
 * leave the old version's reports pending for ever and the admin's conditional clear would always
 * answer "version gone".
 */
export function nicknameReportIsCurrentSql(r: string, m: string): string {
  return nicknameReportVersionShownSql(r, m);
}

/**
 * SQL: `r`'s subject names the VERSION of the member's nickname `m` carries now - the member row and the
 * instant it was set, and nothing about the text. A clear or a replacement moves the instant, so a
 * subject whose version was changed or cleared no longer matches. It does not look at the plaintext
 * column, so it still answers once the server holds no plaintext ({@link nicknameReportIsCurrentSql}
 * is this same predicate): what lets a report's CARRIED text (migration 259) be served exactly while
 * its version is the one shown.
 */
export function nicknameReportVersionShownSql(r: string, m: string): string {
  return `(${r}."contentId" = ${m}.id::text || '@'
      || floor(extract(epoch FROM ${m}."nicknameSetAt") * 1000)::bigint::text)`;
}

/**
 * The reviewer a report is closed under when no person closed it: its subject left with the member row
 * (a departure, an erasure, a deleted community). Not an account id, so it names nobody.
 */
export const NICKNAME_REPORT_CLOSED_BY_DEPARTURE = 'system:member-left';

/**
 * Closes (reviewed) the pending nickname reports of the member rows that are about to go - one
 * member (`userId`) or the whole community - IN THE TRANSACTION THAT DELETES THEM, so no pending report
 * ever names a member row that no longer exists (lead, 2026-11-30, reversible: a report on a departed
 * member's nickname has nothing left to moderate; it is closed, not left for a queue nobody can act
 * on). `manager` is the deleting transaction's own.
 */
export async function closeNicknameReportsOfLeaving(
  manager: { query(sql: string, params?: unknown[]): Promise<unknown> },
  workspaceId: string,
  userId?: string
): Promise<void> {
  await manager.query(
    `UPDATE content_reports r
        SET status = 'reviewed', "reviewedBy" = $3, "reviewedAt" = now(), "carriedText" = NULL
       FROM channel_members m
      WHERE r."contentType" = 'nickname' AND r.status = 'pending'
        AND ${nicknameReportMemberSql('r', 'm')}
        AND m."workspaceId" = $1 AND ($2::text IS NULL OR m."userId" = $2)`,
    [workspaceId, userId ?? null, NICKNAME_REPORT_CLOSED_BY_DEPARTURE]
  );
}
