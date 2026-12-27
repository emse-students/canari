import { ForbiddenException } from '@nestjs/common';

/**
 * WHICH SIDE OF AN EVENT A WRITE COMES FROM (owner decision E2, 2026-11-02; WP-Q1 of
 * `docs/wiki/spaces-and-audiences-reform.md`).
 *
 * An event has ONE organiser and up to three ACCEPTED partners (co-organisers, D39). A partner edits
 * the text and the poster and may withdraw; only the organiser changes the date, the audience or the
 * partner list, and only the organiser deletes. So every write on an existing event is made from one
 * of two sides, and the rule that tells them apart is written once, here.
 */
export type EventWriteSide = 'organiser' | 'partner';

/** The stable code the client maps to its own sentence (`calendarErrors.ts`). */
export const CALENDAR_PARTNER_ORGANISER_ONLY = 'CALENDAR_PARTNER_ORGANISER_ONLY';

/** What a partner asked for that only the organiser may do - named in the log, never in the reply. */
export type PartnerRefusedAction =
  | 'date'
  | 'coOwnerIds'
  | 'delete'
  | 'linkedForm'
  | 'presentation'
  | 'reach'
  | 'participation';

/**
 * The side a caller writes from. A platform admin and a governing validator (`crossTier`) keep the
 * organiser's rights over every event they reach - E2 narrows the PARTNER, nobody above. Otherwise
 * the route decides: writing through the organiser association is the organiser side, writing
 * through any other (necessarily an accepted co-organiser, `findCalendarEventForAssociation`) is the
 * partner side.
 */
export function eventWriteSide(
  organiserId: string,
  viaAssociationId: string,
  crossTier: boolean
): EventWriteSide {
  if (crossTier) return 'organiser';
  return organiserId === viaAssociationId ? 'organiser' : 'partner';
}

const PARTNER_REFUSED_WHAT: Record<PartnerRefusedAction, string> = {
  date: 'its date',
  coOwnerIds: 'its partners',
  delete: 'it by deleting it',
  linkedForm: 'its linked form',
  presentation: 'how it is presented',
  reach: 'its reach',
  participation: 'its registration',
};

/** The ONE refusal of a partner doing what only the organiser may (403, typed at the throw). */
export function partnerOrganiserOnlyRefusal(action: PartnerRefusedAction): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: CALENDAR_PARTNER_ORGANISER_ONLY,
    message: `Only the organiser of an event may change ${PARTNER_REFUSED_WHAT[action]}.`,
  });
}

/**
 * The stable code of a REWRITE refused to whoever is not the organiser's own member (owner,
 * 2026-11-15, decision 8 of `docs/wiki/moderation-authority.md`): the BDE validating an event, a
 * parent super-admin and the platform admin regulate another body's event (validate, reject,
 * delete) but never rewrite its text, date, place, poster or form link. The client maps it to its
 * own sentence (`calendarErrors.ts`).
 */
export const CALENDAR_EVENT_REWRITE_ORGANISER_ONLY = 'CALENDAR_EVENT_REWRITE_ORGANISER_ONLY';

/** The ONE refusal of a rewrite by someone who is not the organiser's own `PROPOSE_EVENT` holder. */
export function eventRewriteRefusal(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: CALENDAR_EVENT_REWRITE_ORGANISER_ONLY,
    message:
      'Only a member of the organising association holding PROPOSE_EVENT may rewrite an event; a validator regulates it (validate, reject, delete) but never rewrites it.',
  });
}

/**
 * Whether an update carries NOTHING but the entry's `kind`: the one field a validator decides
 * (`assertMayDecideKind`, a school-wide break is a statement the BDE makes), so it stays reachable
 * to the validating tier while every other field is the organiser's to rewrite. An empty update is
 * not a kind decision.
 */
export function isKindDecisionOnly(dto: object): boolean {
  const sent = Object.entries(dto).filter(([, v]) => v !== undefined);
  return sent.length === 1 && sent[0][0] === 'kind';
}
