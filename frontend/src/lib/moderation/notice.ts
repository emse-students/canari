import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';
import type { ReportReason } from './reasons';

/**
 * THE NOTICE OF A MODERATION ACT, as the client draws it (owner, 2026-11-15, decision 14, "Savoir
 * seulement"): the person whose content was hidden or deleted, or who was muted, reads WHICH PLACE
 * acted - the platform administration, a BDE or an institution - and the reason when one was given.
 * Never the person who acted: the server writes the row with no actor and nothing here could name one.
 * Mirrors social-service `moderation/moderation-notice.ts` (`ModerationNoticeMeta`); the row is the
 * bell's `moderation_notice`, in-app only.
 */

type ModerationNoticeAction = 'hidden' | 'deleted' | 'muted' | 'erased';
type ModerationNoticeSubject = 'post' | 'reel' | 'replay' | 'comment' | 'account';
type ModerationNoticePlaceKind = 'platform' | 'bde' | 'institution' | 'moderation';

/** The facts a `moderation_notice` row stores in `meta`. */
export interface ModerationNoticeMeta {
  action: ModerationNoticeAction;
  subject: ModerationNoticeSubject;
  placeKind: ModerationNoticePlaceKind;
  placeName: string | null;
  reason: string | null;
  note: string | null;
  openable: boolean;
}

const ACTIONS: readonly string[] = ['hidden', 'deleted', 'muted', 'erased'];
const SUBJECTS: readonly string[] = ['post', 'reel', 'replay', 'comment', 'account'];
const PLACES: readonly string[] = ['platform', 'bde', 'institution', 'moderation'];

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/**
 * Reads a row's `meta`, or null when it is not a notice this build can word (an absent or foreign
 * shape): the caller then draws a neutral sentence rather than guess one, and the miss is logged.
 */
export function readModerationNoticeMeta(
  meta: Record<string, unknown> | null | undefined
): ModerationNoticeMeta | null {
  if (
    !meta ||
    typeof meta.action !== 'string' ||
    !ACTIONS.includes(meta.action) ||
    typeof meta.subject !== 'string' ||
    !SUBJECTS.includes(meta.subject) ||
    typeof meta.placeKind !== 'string' ||
    !PLACES.includes(meta.placeKind)
  ) {
    Log.w('MODERATION_NOTICE', 'meta unusable: no sentence', { meta });
    return null;
  }
  return {
    action: meta.action as ModerationNoticeAction,
    subject: meta.subject as ModerationNoticeSubject,
    placeKind: meta.placeKind as ModerationNoticePlaceKind,
    placeName: text(meta.placeName),
    reason: text(meta.reason),
    note: text(meta.note),
    openable: meta.openable === true,
  };
}

/** The place that acted, worded: the named BDE or institution, else its kind. */
export function moderationPlaceLabel(n: ModerationNoticeMeta): string {
  if (n.placeKind === 'platform') return m.notif_moderation_place_platform();
  if (n.placeName) return n.placeName;
  if (n.placeKind === 'bde') return m.notif_moderation_place_bde();
  if (n.placeKind === 'institution') return m.notif_moderation_place_institution();
  return m.notif_moderation_place_moderation();
}

const SENTENCES: Readonly<
  Record<string, Readonly<Record<string, (p: { place: string }) => string>>>
> = {
  hidden: {
    post: m.notif_moderation_hidden_post,
    reel: m.notif_moderation_hidden_reel,
    replay: m.notif_moderation_hidden_replay,
  },
  deleted: {
    post: m.notif_moderation_deleted_post,
    reel: m.notif_moderation_deleted_reel,
    replay: m.notif_moderation_deleted_replay,
    comment: m.notif_moderation_deleted_comment,
  },
  muted: { account: m.notif_moderation_muted_account },
  // A moderator erased the person's bio (decision 16): the subject is the account, the text the bio.
  erased: { account: m.notif_moderation_erased_bio },
};

/** The whole sentence of a notice: what was done, and by which place. Null for a pair no act produces. */
export function moderationNoticeSentence(n: ModerationNoticeMeta): string | null {
  const make = SENTENCES[n.action]?.[n.subject];
  if (!make) {
    Log.w('MODERATION_NOTICE', 'no sentence for this action and subject', {
      action: n.action,
      subject: n.subject,
    });
    return null;
  }
  return make({ place: moderationPlaceLabel(n) });
}

const REASON_LABEL: Readonly<Record<ReportReason, () => string>> = {
  spam: m.moderation_reason_spam,
  harassment: m.moderation_reason_harassment,
  inappropriate: m.moderation_reason_inappropriate,
  other: m.moderation_reason_other,
};

/**
 * A reason's words: the code's label and the moderator's note, either or both; null when neither. ONE
 * implementation for the notice and the journal list, so a code is never shown raw.
 */
export function moderationReasonParts(code: string | null, note: string | null): string | null {
  const label =
    code && Object.hasOwn(REASON_LABEL, code) ? REASON_LABEL[code as ReportReason]() : null;
  const parts = [label, note ? m.notif_moderation_note({ note }) : null].filter(
    (p): p is string => p !== null
  );
  return parts.length > 0 ? parts.join(' ') : null;
}

/** The reason line of a notice; null when neither a code nor words were given. */
export function moderationReasonLine(n: ModerationNoticeMeta): string | null {
  const parts = moderationReasonParts(n.reason, n.note);
  return parts ? m.notif_moderation_reason({ reason: parts }) : null;
}
