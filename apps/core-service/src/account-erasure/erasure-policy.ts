import { createHash } from 'node:crypto';
import { chatDeliveryUrl, mediaUrl, socialUrl } from '../internal/service-urls';

/**
 * WHAT AN ACCOUNT ERASURE OWES, AND WHEN EACH PART OF IT IS DONE - the pure half of
 * `AccountErasureService`, so every decision is testable without a database or a clock.
 *
 * The decision of 2026-10-16: deleting an account is COMPLETE and GUARANTEED, not best effort.
 * Before it, core called the three services once each with `.catch(warn)` and deleted the user row
 * regardless, so a service that happened to be down orphaned that account's data for ever. Now each
 * service is a durable job, retried with backoff until it answers 2xx. The mechanism and every
 * disposition are on docs/wiki/account-erasure.md.
 */

/**
 * Every part of an account erasure, each a durable job of its own.
 *
 * `core` is core-service's OWN data, run in-process ({@link CORE_ERASURE_STATEMENTS}): it is erased
 * once inside the request's transaction, and that is not enough - for up to an hour a token issued
 * before the deletion can still write a block, a correction request or an announcement receipt, and
 * nothing would erase them afterwards. As a job it gets the same final pass as the others. The three
 * others are each one idempotent internal DELETE.
 */
export const ERASURE_TARGETS = [
  { service: 'core', kind: 'local' },
  {
    service: 'chat-delivery',
    kind: 'http',
    // Social's part removes the person from every community, and each removal evicts their seats
    // here, which records the eviction under their id (`dm_seat_evictions`). Run after social's part
    // has completed, this part - its final pass included - erases those records, whatever order the
    // two services happened to answer in. The cost: an account's MLS data waits for social's final
    // pass, while the account itself is already deactivated.
    after: 'social',
    url: (subjectId: string) => chatDeliveryUrl(`internal/users/${encodeURIComponent(subjectId)}`),
  },
  {
    service: 'social',
    kind: 'http',
    url: (subjectId: string) => socialUrl(`internal/users/${encodeURIComponent(subjectId)}`),
  },
  {
    service: 'media',
    kind: 'http',
    // Social re-classes the media of the posts that STAY (published as an association) before media
    // deletes what the account uploaded; run first, media would delete them under a live post.
    after: 'social',
    url: (subjectId: string) => mediaUrl(`media/internal/users/${encodeURIComponent(subjectId)}`),
  },
] as const;

/** `[service, after]` for every target that must wait for another part of the SAME subject. */
export const ERASURE_ORDER: ReadonlyArray<readonly [string, string]> = ERASURE_TARGETS.flatMap(
  (t) => ('after' in t ? [[t.service, t.after] as const] : [])
);

export type ErasureService = (typeof ERASURE_TARGETS)[number]['service'];

/**
 * The query parameter the social erasure call carries a successor in (`?successor=<id>`): the account
 * the erased subject's owed Le Cercle top-ups are re-pointed to (D52). Read by social-service's
 * `DELETE /internal/users/:userId`.
 */
export const ERASURE_SUCCESSOR_PARAM = 'successor';

/**
 * The query parameter carrying the fact core read at the moment of the call: the successor's
 * account is ALREADY ERASED. Social then closes the rows it moves, as for an erased account.
 */
export const ERASURE_SUCCESSOR_ERASED_PARAM = 'successorErased';

/** The account id written in place of an erased one, as the other services spell it. */
export const DELETED_ACCOUNT = '[deleted]';

/** `platform_announcements.created_by` is a UUID column, so the erased author is the nil UUID. */
export const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * What core-service itself holds about an account, erased in the SAME transaction that records the
 * jobs and deletes the user row - so the request either deactivates the account completely or
 * changes nothing. `$1` is the account id; a statement naming `$2` gets the replacement value.
 *
 * Erasure wins over the audit trail (decision 2026-10-16): `profile_changes` and
 * `profile_correction_requests` hold whole before/after profiles and the person's own words, and go
 * with the account; where the erased account was the ADMIN who acted on somebody else, the row is
 * that other person's history and keeps it, without the admin's id.
 */
export const CORE_ERASURE_STATEMENTS: readonly {
  label: string;
  sql: string;
  replacement?: string;
}[] = [
  {
    label: 'user_blocks',
    sql: `DELETE FROM user_blocks WHERE "blockerId" = $1 OR "blockedId" = $1`,
  },
  // The member's "no photo" (migration 044): a row means the member chose to show none.
  { label: 'avatar_choices', sql: `DELETE FROM avatar_choices WHERE "userId" = $1` },
  // The member's CanaQuiz character (migration 048): a cosmetic choice bound to the account.
  { label: 'canaquiz_characters', sql: `DELETE FROM canaquiz_characters WHERE "userId" = $1` },
  { label: 'profile_changes', sql: `DELETE FROM profile_changes WHERE "userId" = $1` },
  {
    label: 'profile_changes_actor',
    sql: `UPDATE profile_changes SET "actorId" = $2 WHERE "actorId" = $1`,
    replacement: DELETED_ACCOUNT,
  },
  // The platform-admin journal (migration 043): the rows ABOUT the erased person go with the account;
  // where the erased account was the admin who granted or removed, the row keeps the other person's
  // history without the admin's id - the same rule as `profile_changes`.
  { label: 'admin_flag_changes', sql: `DELETE FROM admin_flag_changes WHERE "targetId" = $1` },
  {
    label: 'admin_flag_changes_actor',
    sql: `UPDATE admin_flag_changes SET "actorId" = $2 WHERE "actorId" = $1`,
    replacement: DELETED_ACCOUNT,
  },
  // The suspension journal (migration 051): same rule as `admin_flag_changes` - the rows ABOUT the erased
  // person go with the account, and where the erased account was the admin who acted, the row keeps the
  // other person's history without the admin's id.
  { label: 'account_suspensions', sql: `DELETE FROM account_suspensions WHERE "targetId" = $1` },
  {
    label: 'account_suspensions_actor',
    sql: `UPDATE account_suspensions SET "actorId" = $2 WHERE "actorId" = $1`,
    replacement: DELETED_ACCOUNT,
  },
  // The platform-setting journal (migration 045): no row is about a person, only the ADMIN who moved
  // a setting is one - so the row stays as the platform's history without the admin's id, the same
  // rule as `admin_flag_changes`.
  {
    label: 'platform_config_changes_actor',
    sql: `UPDATE platform_config_changes SET "actorId" = $2 WHERE "actorId" = $1`,
    replacement: DELETED_ACCOUNT,
  },
  // The Alumni merges made INTO this account (D48, migrations 028-029): its history, gone with it -
  // found by its Canari id, or by its MiConnect uuid when it had no Canari account at the merge (read
  // from the `users` row, which this transaction deletes LAST). A CLOSED merge is deleted. An OPEN one
  // keeps its row with the target's identifiers blanked: the mark at MiConnect stands, and the row is
  // what erases the DUPLICATE's Canari account once MiConnect merged (`AlumniMergeService.complete`) -
  // deleting it would leave that account behind. Where the erased account was the admin who merged,
  // the row keeps the merge without the admin's id. The table has an entity (`AlumniMerge`), so a
  // stack built by `synchronize` has it too.
  //
  // ITS SIBLING-SITE JOBS FIRST (D54, migration 030), and nothing cascades to them: the jobs a site
  // already settled go with the merge's history; a job still OWED becomes an `erase` of the
  // duplicate's account on that site, the target's subject blanked - a transfer onto an erased person
  // is no longer owed, and the duplicate's account there must not outlive the merge. The merge row's
  // deletion below then only nulls the job's `mergeId` (ON DELETE SET NULL).
  //
  // THE TARGET'S MERGE ROWS ARE LOCKED FIRST. `AlumniMergeService.complete` closes a merge and writes
  // its jobs in one transaction; without this lock a close committing between two statements below
  // would leave transfer jobs naming an erased person. With it, a close in flight commits before the
  // statements below run (each reads its own snapshot, so they see its jobs), and a close that comes
  // after waits for this transaction and reads the blanked target from its own UPDATE.
  {
    label: 'alumni_merges_lock',
    sql: `SELECT id FROM alumni_merges
           WHERE "targetUserId" = $1 OR "targetUuid" = (SELECT "miconnectUuid" FROM users WHERE id = $1)
           FOR UPDATE`,
  },
  // A successor naming THIS account on another subject's pending erasure (D52: the owed Le Cercle
  // top-ups of a duplicate merged into it) is cleared, under the merge-row lock above: a duplicate's
  // erasure reads its successor under a share lock on that row, so either it saw the target live and
  // this clears it, or it ran after and wrote none. A move that already RAN left rows under this id,
  // which the social part of this erasure anonymises. A duplicate's social call already IN FLIGHT
  // is covered on the worker's side (`runWithSuccessor`): it reads this erasure's job before and after
  // the call, and calls again, closing, when the job appeared meanwhile.
  // Matched on the Canari id AND on the subject the merge rows captured: the two are one value
  // (profiles-and-access, D54), but a target whose id is not its subject (the invariant
  // `AlumniMergeService.successorOf` accuses) still has its successor cleared.
  {
    label: 'account_erasure_successor',
    sql: `UPDATE account_erasure_jobs SET "successorId" = NULL
           WHERE "completedAt" IS NULL
             AND ("successorId" = $1 OR "successorId" IN (SELECT "targetSubject" FROM alumni_merges
               WHERE "targetUserId" = $1 OR "targetUuid" = (SELECT "miconnectUuid" FROM users WHERE id = $1)))`,
  },
  {
    label: 'alumni_merge_site_jobs_done',
    sql: `DELETE FROM alumni_merge_site_jobs WHERE "completedAt" IS NOT NULL
            AND "mergeId" IN (SELECT id FROM alumni_merges
              WHERE "targetUserId" = $1 OR "targetUuid" = (SELECT "miconnectUuid" FROM users WHERE id = $1))`,
  },
  {
    label: 'alumni_merge_site_jobs_owed',
    sql: `UPDATE alumni_merge_site_jobs
            SET kind = 'erase', "targetSubject" = NULL, "blockedAt" = NULL, "unreadySince" = NULL,
                attempts = 0, "lastError" = NULL,
                "nextAttemptAt" = GREATEST("nextAttemptAt", now())
          WHERE "completedAt" IS NULL AND "mergeId" IN (SELECT id FROM alumni_merges
              WHERE "targetUserId" = $1 OR "targetUuid" = (SELECT "miconnectUuid" FROM users WHERE id = $1))`,
  },
  // The Alumni duplicates' queue flags (migration 031), BEFORE the merge rows below are deleted or
  // blanked: the flag of the erased account as a DUPLICATE (found by its MiConnect uuid, read from the
  // `users` row), and the flag of any duplicate that a LIVE merge names this account the TARGET of (a
  // cancelled merge ties nothing: that duplicate waits again, and is not this account's). A flag
  // holds only a MiConnect uuid, and goes with either account (register M1) - EXCEPT a DISMISSED one
  // ("Pas un doublon"): it holds the uuid and the dismissal time and nothing else, and deleting it
  // would put the account back in the admins' queue and push it again (the lead's reading, 2026-11-27).
  {
    label: 'alumni_duplicate_flags',
    sql: `DELETE FROM alumni_duplicate_flags
            WHERE "dismissedAt" IS NULL
              AND ("duplicateUuid"::text = (SELECT "miconnectUuid" FROM users WHERE id = $1)
                OR "duplicateUuid"::text IN (SELECT "duplicateUuid" FROM alumni_merges
                    WHERE ("targetUserId" = $1
                       OR "targetUuid" = (SELECT "miconnectUuid" FROM users WHERE id = $1))
                      AND "cancelledAt" IS NULL))`,
  },
  {
    label: 'alumni_merges',
    sql: `DELETE FROM alumni_merges WHERE "completedAt" IS NOT NULL
            AND ("targetUserId" = $1 OR "targetUuid" = (SELECT "miconnectUuid" FROM users WHERE id = $1))`,
  },
  {
    label: 'alumni_merges_open',
    // The admin's reason may name the target (a married name, an e-mail exchange): blanked with it.
    sql: `UPDATE alumni_merges SET "targetUserId" = NULL, "targetUuid" = $2, "targetSubject" = NULL, reason = NULL WHERE "completedAt" IS NULL
            AND ("targetUserId" = $1 OR "targetUuid" = (SELECT "miconnectUuid" FROM users WHERE id = $1))`,
    replacement: DELETED_ACCOUNT,
  },
  {
    label: 'alumni_merges_actor',
    sql: `UPDATE alumni_merges SET "actorId" = $2 WHERE "actorId" = $1`,
    replacement: DELETED_ACCOUNT,
  },
  {
    label: 'profile_corrections',
    sql: `DELETE FROM profile_correction_requests WHERE "userId" = $1`,
  },
  {
    label: 'profile_corrections_resolver',
    sql: `UPDATE profile_correction_requests SET "resolvedBy" = $2 WHERE "resolvedBy" = $1`,
    replacement: DELETED_ACCOUNT,
  },
  // A moderator's erasure of a bio (migration 035): the row holds the ERASED TEXT, personal data the
  // person wrote, so it goes with THEIR account; where the erased account was the moderator, the row is
  // the target's history and keeps it, without the actor's id.
  { label: 'bio_erasures_target', sql: `DELETE FROM bio_erasures WHERE "targetUserId" = $1` },
  {
    label: 'bio_erasures_actor',
    sql: `UPDATE bio_erasures SET "actorUserId" = $2 WHERE "actorUserId" = $1`,
    replacement: DELETED_ACCOUNT,
  },
  // `user_id` is a UUID column; compared as text so an id that is not a UUID matches nothing
  // instead of failing the whole transaction.
  {
    label: 'announcement_seen',
    sql: `DELETE FROM platform_announcement_seen WHERE user_id::text = $1`,
  },
  // The first-time helps the account has seen (migration 019): `user_id` is a varchar there.
  { label: 'help_seen', sql: `DELETE FROM help_seen WHERE user_id = $1` },
  // The logs the account sent to the team (migration 047): the member's own, erased with them.
  { label: 'app_log_submissions', sql: `DELETE FROM app_log_submissions WHERE user_id = $1` },
  {
    label: 'announcement_author',
    sql: `UPDATE platform_announcements SET created_by = $2::uuid WHERE created_by::text = $1`,
    replacement: NIL_UUID,
  },
  // The restore keys (WP-RESTORE-1), by their own account column rather than by the cascade from
  // `auth_sessions` below, so this list names every table holding the id (docs/wiki/account-restore.md).
  { label: 'restore_credentials', sql: `DELETE FROM restore_credentials WHERE "userId" = $1` },
  // The refresh tokens die here, so no session can be renewed from this moment.
  { label: 'auth_sessions', sql: `DELETE FROM auth_sessions WHERE "userId" = $1` },
  // The record of which ended sessions an owner's device revocation ended (migration 017) names the
  // account; with the sessions gone and the account erased, no refresh can ever read it.
  {
    label: 'device_revoked_sessions',
    sql: `DELETE FROM device_revoked_sessions WHERE "userId" = $1`,
  },
  // A push ending still owed names the account; chat-delivery's own part of the erasure deletes
  // every push registration the account holds, so nothing is left for it to end. AFTER the
  // sessions: a logout racing this transaction waits on the session row, then finds it gone and
  // records nothing, so no ending can be written behind this delete.
  {
    label: 'session_push_endings',
    sql: `DELETE FROM session_push_endings WHERE "userId" = $1`,
  },
  // Last, and in the job as well as in the request: nothing nominative is left in `users`.
  { label: 'users', sql: `DELETE FROM users WHERE id = $1` },
];

/**
 * Whether a failure is one a retry can be expected to fix. `permanent` is not "give up" - every job
 * keeps being retried - it is what the report ACCUSES at once and what the sign-in refusal tells the
 * person honestly ("contact us"), instead of waiting a day to find out:
 *
 * - an HTTP 4xx other than 408 and 429: the route refused the request itself - a missing prefix
 *   (404), a secret that does not match (401/403), or a refusal the service classifies as needing a
 *   human (social's 409 `ERASURE_WORKSPACE_REPAIR_FAILED`);
 * - a job naming a service this build does not know (`UNKNOWN_SERVICE`).
 *
 * Everything else - a 5xx, a timeout, a refused connection, a database error in core's own pass - is
 * `transient`: the service was down or busy, and the backoff is the answer.
 */
export type FailureKind = 'transient' | 'permanent';

/** A job naming a service this build has no target for: no retry can complete it. */
export const UNKNOWN_SERVICE = 'UNKNOWN_SERVICE';

/**
 * Social answered a call that carried a successor WITHOUT echoing it back as applied: the two
 * services disagree on the parameter (or social predates it), so it erased the duplicate and
 * anonymised its owed Le Cercle top-ups instead of moving them (D52). Permanent - no retry changes
 * a contract - and accused at once, so the money it names is found the same day.
 */
export const SUCCESSOR_NOT_APPLIED = 'SUCCESSOR_NOT_APPLIED';

export function classifyFailure(err: unknown): FailureKind {
  const e = err as { response?: { status?: number }; code?: string };
  if (e?.code === UNKNOWN_SERVICE || e?.code === SUCCESSOR_NOT_APPLIED) return 'permanent';
  // A newer core against a social that predates a parameter (a deploy in progress) is told so by a
  // CODE, and the next deploy step fixes it: not a defect a human must look at.
  const refusal = (e as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
  if (refusal === 'ERASURE_PARAM_UNKNOWN') return 'transient';
  const status = e?.response?.status;
  if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return 'permanent';
  }
  return 'transient';
}

/**
 * How long after a failed attempt the next one is due: 30 s, doubling, capped at 6 h.
 *
 * The cap keeps a service that was down for a day from being retried only once a week, and the
 * floor keeps a blip from costing a person more than a minute.
 */
export function retryDelayMs(failedAttempts: number): number {
  const base = 30_000;
  const cap = 6 * 60 * 60 * 1000;
  return Math.min(cap, base * 2 ** Math.max(0, failedAttempts - 1));
}

/**
 * What a SUCCESSFUL call settles. The job is complete only when the call STARTED after every token
 * the account held had expired - from then on no request can act as that account, so nothing can
 * be written after the call that it did not see. A success before that moment is real, and is
 * followed by exactly one more call at `credentialsExpireAt`: a termination proved by the token's
 * own expiry, not guessed by a timer.
 */
export function afterSuccess(
  startedAt: Date,
  credentialsExpireAt: Date
): { kind: 'complete' } | { kind: 'final-pass'; at: Date } {
  return startedAt.getTime() >= credentialsExpireAt.getTime()
    ? { kind: 'complete' }
    : { kind: 'final-pass', at: credentialsExpireAt };
}

/**
 * The journal's form of a completed subject: a SHA-256 digest, so a finished job keeps when it ran
 * and which service it reached, and stops carrying the id itself. A pending job needs the real id -
 * it is what the call is made with, and what the sign-in refusal looks up.
 */
export function subjectDigest(subjectId: string): string {
  return `sha256:${createHash('sha256').update(subjectId).digest('hex')}`;
}

/**
 * What a backup restore must carry across, read from the journal BEFORE the database is replaced:
 * the restored journal predates every erasure made after the archive, so without this export a
 * restore silently brings those accounts back (docs/wiki/account-erasure.md#a-restore-replays-the-erasures).
 *
 * Every entry carries the LATEST time an erasure of its subject was requested. That time is what
 * tells the erased account from a NEW one the same person opened afterwards (allowed once every job
 * completed, and under the same id - `users.id` is the OIDC subject).
 */
export interface ErasureJournalExport {
  /** One entry per completed subject, known only by its digest. */
  completed: Array<{ digest: string; requestedAt: string }>;
  /** One entry per subject with an erasure still owed - a pending row carries the id itself. */
  pending: Array<{ subjectId: string; requestedAt: string }>;
  /**
   * The Alumni duplicates' successors (D52): the digest of a duplicate ({@link subjectDigest}) and
   * the account its owed Le Cercle top-ups followed. A replay re-erases the duplicate WITH it, or the
   * rows the backup brought back would be anonymised instead of moved. Absent in an older export.
   */
  successors?: Array<{ digest: string; successorId: string }>;
}

/** A restored account the export names, and the request its row must predate to be erased. */
export interface ReplayCandidate {
  subjectId: string;
  /** The account its owed top-ups follow, when the journal recorded one for this subject. */
  successorId?: string;
  /**
   * The account is erased again ONLY if its restored row was created before this time. A row
   * created after it is the person's new account, which nobody asked to erase - and that holds for a
   * pending erasure too, because the replay may be re-run long after the restore, once a replayed
   * erasure completed and the person came back.
   */
  requestedBefore: string;
}

/**
 * Which of the restored database's accounts the export names. A completed subject is known only by
 * its digest, so every restored id is hashed ({@link subjectDigest}, the one implementation) and
 * matched; a pending one is named outright. A subject named both ways takes the later request.
 * An exported subject with no restored row is not a candidate: it held no account at the archive's
 * instant, so the restore brought nothing of it back.
 */
export function replayCandidates(
  journal: ErasureJournalExport,
  restoredUserIds: readonly string[]
): ReplayCandidate[] {
  const pending = new Map(journal.pending.map((p) => [p.subjectId, p.requestedAt]));
  const completed = new Map(journal.completed.map((c) => [c.digest, c.requestedAt]));
  const successors = new Map((journal.successors ?? []).map((s) => [s.digest, s.successorId]));
  const candidates: ReplayCandidate[] = [];
  for (const subjectId of restoredUserIds) {
    const times = [pending.get(subjectId), completed.get(subjectDigest(subjectId))].filter(
      (t): t is string => t !== undefined
    );
    if (times.length === 0) continue;
    const latest = times.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b));
    const successorId = successors.get(subjectDigest(subjectId));
    candidates.push({
      subjectId,
      requestedBefore: latest,
      ...(successorId ? { successorId } : {}),
    });
  }
  return candidates;
}

/** A replay body that is not an {@link ErasureJournalExport}; the reason names the first fault. */
export class MalformedErasureJournalError extends Error {
  readonly code = 'MALFORMED_ERASURE_JOURNAL';
}

const isTime = (t: unknown): t is string => typeof t === 'string' && !Number.isNaN(Date.parse(t));

/**
 * Checks a replay body is an {@link ErasureJournalExport} and returns it typed. A malformed body is
 * REFUSED rather than replayed in part: a restore that replays half its erasures and says nothing is
 * the defect this whole mechanism exists to prevent.
 */
export function parseErasureJournal(body: unknown): ErasureJournalExport {
  const b = body as { completed?: unknown; pending?: unknown; successors?: unknown } | null;
  if (!b || !Array.isArray(b.completed) || !Array.isArray(b.pending)) {
    throw new MalformedErasureJournalError('expected { completed: [], pending: [] }');
  }
  for (const c of b.completed as Array<{ digest?: unknown; requestedAt?: unknown }>) {
    if (typeof c?.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(c.digest)) {
      throw new MalformedErasureJournalError('a completed entry has no sha256 digest');
    }
    if (!isTime(c.requestedAt)) {
      throw new MalformedErasureJournalError('a completed entry has no requestedAt time');
    }
  }
  for (const p of b.pending as Array<{ subjectId?: unknown; requestedAt?: unknown }>) {
    const id = p?.subjectId;
    if (typeof id !== 'string' || id.length === 0 || id.startsWith('sha256:')) {
      throw new MalformedErasureJournalError('a pending entry is not a subject id');
    }
    if (!isTime(p.requestedAt)) {
      throw new MalformedErasureJournalError('a pending entry has no requestedAt time');
    }
  }
  if (b.successors !== undefined) {
    if (!Array.isArray(b.successors)) {
      throw new MalformedErasureJournalError('successors is not a list');
    }
    for (const s of b.successors as Array<{ digest?: unknown; successorId?: unknown }>) {
      if (typeof s?.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(s.digest)) {
        throw new MalformedErasureJournalError('a successor entry has no sha256 digest');
      }
      if (typeof s.successorId !== 'string' || s.successorId.length === 0) {
        throw new MalformedErasureJournalError('a successor entry has no successorId');
      }
    }
  }
  return b as ErasureJournalExport;
}

/**
 * A failure as the journal records it: the status, plus the error CODE a service put in its body
 * (`HTTP 409 ERASURE_WORKSPACE_REPAIR_FAILED`), or the transport's error code - never a URL, which
 * would carry the id. A bare driver error carries its normalised message (see below).
 */
export function describeFailure(err: unknown): string {
  const e = err as {
    response?: { status?: number; data?: { code?: unknown } };
    code?: string;
    name?: string;
  };
  if (e?.response?.status) {
    const code = e.response.data?.code;
    const safe = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? ` ${code}` : '';
    return `HTTP ${e.response.status}${safe}`;
  }
  if (e?.code) return e.code;
  // No status and no code (a driver error such as `Connection terminated`): the name alone would
  // make every such cause compare identical, so the message joins the fingerprint - with anything
  // that could carry an id (digits, long hex, quoted or parenthesised values) normalised away.
  const name = (e?.name ?? typeof err).slice(0, 40);
  const message = (err as { message?: unknown })?.message;
  if (typeof message !== 'string') return name;
  const normalised = message
    .replace(/\([^)]*\)|"[^"]*"|'[^']*'/g, '?')
    .replace(/[0-9a-f]{8,}/gi, '#')
    .replace(/\d+/g, 'N')
    .slice(0, 80);
  return `${name}: ${normalised}`;
}
