import { m } from '$lib/paraglide/messages';

/** The four reasons a report can carry, as the server's `reason` field accepts them. */
export type ReportReason = 'spam' | 'harassment' | 'inappropriate' | 'other';

/** One reason, with the label shown to the reporter. */
export interface ReportReasonOption {
  label: string;
  value: ReportReason;
}

/**
 * The reason list every report surface offers - a post, a comment, a person.
 *
 * ONE LIST, because they had drifted into three different questions: a post asked for a reason, a
 * comment sent `inappropriate` with no question asked, and a person could not be reported at all.
 * A moderator reading the queue has to compare rows, and rows are only comparable when the same
 * question produced them.
 *
 * Called rather than exported as a constant: the labels come from Paraglide, so they must be read
 * inside the caller's reactive scope to follow a locale change.
 */
export function reportReasons(): ReportReasonOption[] {
  return [
    { label: m.post_spam(), value: 'spam' },
    { label: m.post_harassment(), value: 'harassment' },
    { label: m.post_inappropriate(), value: 'inappropriate' },
    { label: m.post_autre(), value: 'other' },
  ];
}

/**
 * The optional reason a moderator gives for a hide, a delete or a comment delete (decision 14): a
 * code of {@link reportReasons} and the moderator's own words. Both are optional, so a removal is
 * never blocked on the form; the person acted on reads them on their notice, never who acted.
 */
export interface ModerationActReason {
  reason?: ReportReason;
  note?: string;
}

/**
 * The request body of a moderation act carrying a reason: only the fields that were given, `undefined`
 * (no body at all) when none was - the server reads an absent body as no reason.
 */
export function actReasonBody(why?: ModerationActReason): string | undefined {
  const note = why?.note?.trim();
  if (!why?.reason && !note) return undefined;
  return JSON.stringify({
    ...(why?.reason ? { reason: why.reason } : {}),
    ...(note ? { note } : {}),
  });
}

/**
 * The words a MUTE carries for the same choice: a mute's reason is free text its target reads in the
 * app, so the code is written as its label (never the raw code). `undefined` when none was given.
 */
export function muteReasonText(why?: ModerationActReason): string | undefined {
  const label = why?.reason
    ? reportReasons().find((r) => r.value === why.reason)?.label
    : undefined;
  const text = [label, why?.note?.trim()].filter(Boolean).join(' : ');
  return text || undefined;
}
