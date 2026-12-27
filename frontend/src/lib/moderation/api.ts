import { apiFetch } from '$lib/utils/apiFetch';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { refusalOrigin, type ResponseOrigin } from '$lib/utils/apiJson';
import { coreUrl, socialUrl } from '$lib/utils/apiUrl';
import { loadAdminQueueCounts } from '$lib/admin/adminQueueCounts.svelte';
import type { LiveStanding } from '$lib/live/types';
import { actReasonBody, type ModerationActReason, type ReportReason } from './reasons';

/**
 * A refusal from the moderation API, carrying the machine-readable discriminator the server sent.
 *
 * IT EXISTS SO NOBODY READS THE MESSAGE AGAIN. Telling "you already reported this" from a real
 * failure was done with `message.includes('already')` until 2026-08-27 - a distinction carried in
 * prose, which the server was free to reword at any time. The server now answers 409 with
 * `code: 'ALREADY_REPORTED'`, and that is what call sites branch on.
 *
 * AN `ApiRefusalError`, so the ONE reader of a refusal's code (`refusalCode`, and through it
 * `describeModerationRefusal`) reads it too: the reports queue's acts (delete a reported comment,
 * review, mute) are refused with the same typed codes as the post card's, and were worded as a bare
 * failure while this class stood apart (lead's review of #2999, 2026-11-04).
 */
export class ModerationApiError extends ApiRefusalError {
  constructor(
    status: number,
    /** The server's `code` field when it sent one, e.g. `ALREADY_REPORTED`. Null otherwise. */
    code: string | null,
    message: string,
    origin?: ResponseOrigin
  ) {
    super(status, code, message, { origin });
    this.name = 'ModerationApiError';
  }

  /** True when this refusal is the server saying the caller has already reported this content. */
  get isAlreadyReported(): boolean {
    return this.code === 'ALREADY_REPORTED';
  }

  /** `400 LIVE_CHAT_REPORT_MISMATCH`: the handed-over text is not the line the server holds. */
  get isLiveChatReportMismatch(): boolean {
    return this.code === 'LIVE_CHAT_REPORT_MISMATCH';
  }

  /** `400 LIVE_CHAT_REPORT_MESSAGE_INVALID`: the handed-over text is over the server's 900 bytes. */
  get isLiveChatReportInvalid(): boolean {
    return this.code === 'LIVE_CHAT_REPORT_MESSAGE_INVALID';
  }

  /** `503 LIVE_REPORT_SIGNING_UNAVAILABLE`: the server cannot sign the evidence right now. */
  get isLiveReportSigningUnavailable(): boolean {
    return this.code === 'LIVE_REPORT_SIGNING_UNAVAILABLE';
  }

  /** True when the reported live is gone or was never visible to the reporter (`404 LIVE_NOT_FOUND`). */
  get isLiveNotFound(): boolean {
    return this.code === 'LIVE_NOT_FOUND';
  }

  /**
   * `404 CONTENT_NOT_FOUND`: the reported post or comment is one the reporter may no longer open
   * (deleted, hidden by moderation, a block, out of their audience) - the server says which to
   * nobody, so neither does the client: the content is gone, nothing was filed.
   */
  get isContentNotFound(): boolean {
    return this.code === 'CONTENT_NOT_FOUND';
  }
}

/** Throws the typed {@link ModerationApiError} of a refused response; returns on an ok one. */
async function throwIfRefused(res: Response): Promise<void> {
  if (res.ok) return;
  // Read BEFORE the body is consumed below (it works from a clone).
  const origin = await refusalOrigin(res);
  const details = await res.text().catch(() => '');
  let code: string | null = null;
  try {
    code = (JSON.parse(details) as { code?: string }).code ?? null;
  } catch {
    // Not a JSON body - nginx and the framework both answer in plain text on some paths. The
    // status still classifies, so this is a missing discriminator, not a failure to report.
    code = null;
  }
  // WHO refused is read from the body too (`refusalOrigin`): the page takes a 404 on a comment delete
  // as "already gone", which a proxy's or a firewall's page (even served as JSON) must never be.
  throw new ModerationApiError(
    res.status,
    code,
    `moderation ${res.status}: ${details || res.statusText}`,
    origin
  );
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${socialUrl()}${path}`, init as any);
  await throwIfRefused(res);
  return (await res.json()) as T;
}

/** Where a reported live stands, as `GET /api/moderation/reports` states it. */
export type ReportedLiveState = 'open' | 'ended' | 'cut' | 'gone';

/**
 * The live a `contentType: 'live'` report is about (read live from the lives tables, never stored
 * on the report). `gone`: ended and purged, nothing left to watch or cut. `broadcasterCuts` is how
 * many times the broadcaster was cut before - the repeat-offender count a moderator weighs.
 */
export interface ReportedLive {
  state: ReportedLiveState;
  broadcasterId: string | null;
  broadcasterName: string | null;
  associationId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  endReason: string | null;
  cutReason: string | null;
  broadcasterCuts: number;
  /** The broadcaster's place on the strike ladder; null when the live has no known broadcaster. */
  broadcasterStanding: LiveStanding | null;
}

/**
 * The server's verdict on a kept chat line's text (social-service `live-report-signature.ts`).
 * `key-rotated` and `unverifiable` mean the PROOF is absent, and are weighed as `altered` is: the
 * queue's preview carries the text only when it is `verified`.
 */
export type ReportedLineVerdict = 'verified' | 'altered' | 'key-rotated' | 'unverifiable';

/**
 * The reported live chat LINE a `contentType: 'live_chat'` report is about, while the server still
 * keeps it (until the report is handled, 90 days at most). Null once erased.
 */
export interface ReportedLiveChatLine {
  liveId: string;
  messageId: string;
  seq: number;
  authorId: string;
  authorName: string | null;
  /** The plaintext as the reporter handed it over. */
  text: string;
  messageCreatedAt: string;
  keptAt: string;
  keptUntil: string;
  integrity: { content: ReportedLineVerdict; author: string; reporter: string };
}

/** A content report filed by a user. */
export interface ContentReport {
  id: string;
  reporterId: string;
  /**
   * `user` reports a person; `contentId` is then the reported account's id. `live_chat` reports one
   * line of a live's chat; `contentId` is the message's id and {@link ContentReport.liveChat} the line.
   * `nickname` reports one VERSION of a community nickname: `contentId` is `<member row>@<set-at ms>`,
   * the setter is `reportedUserId`, and the preview is null once that version was changed or cleared.
   */
  contentType: 'post' | 'comment' | 'user' | 'live' | 'live_chat' | 'nickname';
  contentId: string;
  reason: string;
  details: string | null;
  status: 'pending' | 'reviewed' | 'dismissed';
  reviewedBy: string | null;
  /** Who the report is about, read from the content by the server. Null for association posts. */
  reportedUserId: string | null;
  createdAt: string;
  /** Short excerpt of the reported content (first ~250 chars), or the display name when a person is reported. Null for deleted content. */
  contentPreview: string | null;
  /** For comment reports: ID of the parent post, used for navigation. Null otherwise. */
  postId: string | null;
  /** For live reports: the live's state. Absent on every other type. */
  live?: ReportedLive | null;
  /**
   * Whether the caller may mute the reporter / the reported person: a BDE moderator mutes the people
   * of its own spaces only (2026-11-02). The server serves both on every report; only `true`
   * draws the control.
   */
  canMuteReporter: boolean;
  canMuteReportedUser: boolean;
  /** For live chat line reports: the kept line, null once erased. Absent on every other type. */
  liveChat?: ReportedLiveChatLine | null;
}

/** A muted user record. */
export interface MutedUser {
  id: string;
  userId: string;
  isMuted: boolean;
  mutedBy: string | null;
  mutedAt: string | null;
  mutedReason: string | null;
}

/**
 * One reported live chat line as the bureau of the live's association sees it: no reporter, no
 * details, no review state, no report time; one row per reported line still visible (the server leaves them out, `GET /api/moderation/reports/bureau-live-chat`).
 */
export interface BureauLiveChatReport {
  id: string;
  reason: string;
  associationId: string;
  /** Times are cut to their day by the server. */
  liveChat: ReportedLiveChatLine | null;
}

/**
 * The reported chat lines, still visible, of the lives of every association the reader may speak for
 * (`POST_AS_ASSO`). The server is the gate: a reader who speaks for none, a content moderator
 * included, is answered an empty list, so the screen and the dashboard entry follow it.
 */
export async function fetchBureauLiveChatReports(): Promise<BureauLiveChatReport[]> {
  return request<BureauLiveChatReport[]>('/api/moderation/reports/bureau-live-chat');
}

/** What the reporter is answered: that the report exists, and nothing about who it names. */
export type ReportReceipt = Pick<
  ContentReport,
  'id' | 'contentType' | 'contentId' | 'status' | 'createdAt'
>;

/**
 * Submits a content report for a post, a comment, a person, a live or a community nickname. WHO
 * the report is about is not sent: the server reads it from the content, for every type.
 *
 * `carriedText` is for a nickname report only: the nickname text THIS device shows, so a moderator
 * still reads what was reported once the server holds no plaintext to look it up in (sealed-names,
 * the nicknames' step). It is the reporter's word and nothing else: the server never takes it for
 * its own fact. An undefined value is left out of the body.
 *
 * Throws {@link ModerationApiError}; `isAlreadyReported` tells a duplicate from a real failure.
 */
export async function createReport(
  contentType: 'post' | 'comment' | 'user' | 'live' | 'nickname',
  contentId: string,
  reason: 'spam' | 'harassment' | 'inappropriate' | 'other',
  details?: string,
  carriedText?: string
): Promise<ReportReceipt> {
  return request<ReportReceipt>('/api/moderation/reports', {
    method: 'POST',
    body: JSON.stringify({ contentType, contentId, reason, details, carriedText }),
  });
}

/**
 * Reports ONE line of a live chat (`contentType: 'live_chat'`, WP-L8b). `contentId` is the
 * message's server id, `liveId` names its live, and `message` is the plaintext the reporter's
 * client opened. The server DOES open the sealed line with the live key it still holds and
 * refuses a text that does not match it (400 `LIVE_CHAT_REPORT_MISMATCH`), then signs what it
 * receives for staff ([lives](docs/wiki/services/lives-moderation.md), "A reported chat line"). The reported account is read by the server from its own row, never sent. Throws
 * {@link ModerationApiError}.
 */
export async function createLiveChatReport(report: {
  liveId: string;
  messageId: string;
  reason: 'spam' | 'harassment' | 'inappropriate' | 'other';
  message: string;
}): Promise<ContentReport> {
  return request<ContentReport>('/api/moderation/reports', {
    method: 'POST',
    body: JSON.stringify({
      contentType: 'live_chat',
      contentId: report.messageId,
      liveId: report.liveId,
      reason: report.reason,
      message: report.message,
    }),
  });
}

/** Returns all content reports. Requires MODERATE flag or global admin. */
export async function listReports(): Promise<ContentReport[]> {
  return request<ContentReport[]>('/api/moderation/reports');
}

/**
 * Marks a content report as reviewed or dismissed.
 * Requires MODERATE flag or global admin.
 */
export async function reviewReport(
  reportId: string,
  action: 'reviewed' | 'dismissed'
): Promise<ContentReport> {
  const report = await request<ContentReport>(`/api/moderation/reports/${reportId}`, {
    method: 'PATCH',
    body: JSON.stringify({ action }),
  });
  // An item left its queue: this reader's badges are asked now, before the server's frame lands.
  void loadAdminQueueCounts();
  return report;
}

/** Mutes a user. Requires MODERATE flag or global admin. */
export async function muteUser(
  userId: string,
  reason?: string,
  reasonCode?: ReportReason
): Promise<MutedUser> {
  return request<MutedUser>(`/api/moderation/${userId}/mute`, {
    method: 'POST',
    body: JSON.stringify({ reason, reasonCode }),
  });
}

/**
 * Erases a person's bio (owner, 2026-11-15, decision 16): emptied, never rewritten - the request
 * carries a REQUIRED reason (recorded with the erased text) and no text. The platform admin, or a
 * BDE moderator of one of the person's spaces (the same reach as the mute). The route is
 * core-service's, which asks social-service for the scope. Throws {@link ModerationApiError}; `describeModerationRefusal` words its code.
 */
export async function eraseUserBio(userId: string, reason: string): Promise<void> {
  const res = await apiFetch(`${coreUrl()}/api/users/${encodeURIComponent(userId)}/bio/erase`, {
    method: 'POST',
    // `reasonShown`: this build's dialog says the person reads the reason (decision 14), so the notice may carry it.
    body: JSON.stringify({ reason, reasonShown: true }),
  } as any);
  await throwIfRefused(res);
}

/** Unmutes a user. Requires MODERATE flag or global admin. */
export async function unmuteUser(userId: string): Promise<MutedUser> {
  return request<MutedUser>(`/api/moderation/${userId}/unmute`, { method: 'POST' });
}

/** Returns all currently muted users. Requires MODERATE flag or global admin. */
export async function listMutedUsers(): Promise<MutedUser[]> {
  return request<MutedUser[]>('/api/moderation/muted');
}

/** Every act the moderation journal records (`moderation/moderation-journal.ts`, migration 195). */
export type ModerationJournalAct =
  | 'report_reviewed'
  | 'report_dismissed'
  | 'user_muted'
  | 'user_unmuted'
  | 'post_hidden'
  | 'post_unhidden'
  | 'post_unmasked'
  | 'post_deleted'
  | 'comment_removed'
  | 'comment_hidden'
  | 'comment_restored'
  | 'live_cut'
  | 'live_ended'
  | 'live_viewer_removed'
  | 'live_chat_line_hidden'
  | 'broadcaster_withdrawn'
  | 'broadcaster_reinstated'
  | 'game_score_removed'
  | 'game_banned'
  | 'game_unbanned'
  | 'nickname_cleared'
  | 'moderation_read'
  | 'bio_erased';

/** The authority an act was taken with: a platform admin, a `MODERATE` member, a bureau, an author. */
export type ModerationJournalActedAs = 'platform' | 'moderator' | 'bureau' | 'author';

/**
 * One row of the moderation journal, as the server scoped it to the caller's peers (decision 13).
 * The person behind a post or a comment is never named: only a person who was the act's TARGET.
 */
export interface ModerationJournalRow {
  id: string;
  act: ModerationJournalAct;
  actedAs: ModerationJournalActedAs;
  targetKind: 'post' | 'comment' | 'live' | 'live_chat' | 'user' | 'report' | 'game_score';
  targetId: string;
  parentId: string | null;
  placeAssociationId: string | null;
  placeName: string | null;
  actorId: string;
  actorName: string | null;
  targetUserId: string | null;
  targetUserName: string | null;
  /** The stored reason string - LEGACY: builds before 1.9.0 draw it as text ([legacy-compatibility](docs/wiki/legacy-compatibility.md)). */
  reason: string | null;
  /** The reason as the server split it: a reason-list code and the moderator's words. */
  reasonParts: { code: string | null; note: string | null } | null;
  createdAt: string;
}

/** How many journal rows one read asks for; a full page means there may be more. */
export const MODERATION_JOURNAL_PAGE = 50;

/**
 * One page of the moderation journal, newest first. No moderation flag is required: the server
 * returns only the rows the caller may read - their own acts and their peers'.
 */
export async function listModerationJournal(offset = 0): Promise<ModerationJournalRow[]> {
  return request<ModerationJournalRow[]>(
    `/api/moderation/journal?limit=${MODERATION_JOURNAL_PAGE}&offset=${offset}`
  );
}

/** Mute status returned to the restricted user (banner in the app). */
export interface UserMuteStatus {
  isMuted: boolean;
  mutedReason: string | null;
  mutedAt: string | null;
}

/** Returns whether the authenticated user is currently muted and the visible reason. */
export async function getMyMuteStatus(): Promise<UserMuteStatus> {
  return request<UserMuteStatus>('/api/moderation/me/mute-status');
}

/**
 * The platform admin clears a reported community nickname from the global queue (recourse, owner
 * 2026-11-15, decision 6): the version the report names is emptied if it is still shown, and the
 * report is reviewed. `cleared: false` when that version had already changed.
 */
export async function clearReportedNickname(reportId: string): Promise<{ cleared: boolean }> {
  const answer = await request<{ cleared: boolean }>(
    `/api/channels/nickname-reports/${encodeURIComponent(reportId)}/clear`,
    { method: 'POST' }
  );
  void loadAdminQueueCounts();
  return answer;
}

/** Deletes a reported comment by id (moderator), with the optional reason the comment's writers read. */
export async function deleteReportedComment(
  commentId: string,
  why?: ModerationActReason
): Promise<{ postId: string; removedIds: string[]; tombstoneIds: string[] }> {
  const removed = await request<{ postId: string; removedIds: string[]; tombstoneIds: string[] }>(
    `/api/moderation/comments/${commentId}/delete`,
    { method: 'POST', body: actReasonBody(why) }
  );
  // Its reports are closed with it: the admin badges are asked again now.
  void loadAdminQueueCounts();
  return removed;
}
