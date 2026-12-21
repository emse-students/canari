import { BadRequestException, Logger } from '@nestjs/common';
import {
  FORM_GUEST_IDENTITY_MISSING,
  FORM_GUEST_IDENTITY_NOT_ASKED,
  formRefusal,
} from './answer-bounds';
import { guestReference } from './guest-receipt';
import { DECLARED_FIELDS, type DeclaredField } from './respondent-identity';

/**
 * A GUEST'S NAME AND E-MAIL, ONLY WHEN THE FORM ASKS (owner, 2026-11-06).
 *
 * A guest answering a PUBLIC form at `/f/:id` has no account, and by default is asked NOTHING about
 * who they are. The form's creator may ask for a last name, a first name and an e-mail - three
 * independent choices (`forms.guestFields`, migration 138), each REQUIRED once asked - so an
 * organiser can find who ordered. A member is never asked: Canari knows who they are, and an answer
 * that carries these fields from a member is refused, never silently dropped.
 *
 * THE E-MAIL IS NEVER ASKED TWICE. A guest who pays online already types an address for Lydia. When
 * the form asks for the e-mail, that one address is both: stored with the answer and sent to Lydia
 * (`guestPayerEmail`). When it does not, the address is asked only at the payment step and never
 * stored, as before (decision PP2).
 *
 * Nothing here is stored that the form did not ask for: a field the form does not ask is refused,
 * so the columns hold exactly what the creator chose to collect. Register row C8 and the privacy
 * policy say so.
 */

const logger = new Logger('GuestIdentity');

/** The fields a form may ask of a guest, in the order the page and the export show them. */
export const GUEST_IDENTITY_FIELDS = ['lastName', 'firstName', 'email'] as const;
export type GuestIdentityField = (typeof GUEST_IDENTITY_FIELDS)[number];

/**
 * Everything `forms.guestFields` may hold since 2026-11-16: the guest's name and e-mail above, and
 * the DECLARED fields (`respondent-identity.ts`) asked of whoever the form cannot read from an
 * account - a guest, or any respondent of an anonymous form.
 */
export const ASKED_FIELDS = [...GUEST_IDENTITY_FIELDS, ...DECLARED_FIELDS] as const;
export type AskedField = GuestIdentityField | DeclaredField;

/** What a guest's answer may carry, as the DTO receives it. */
export interface GuestIdentityInput {
  guestLastName?: string;
  guestFirstName?: string;
  guestEmail?: string;
  /** The payment-step address: read only to refuse a SECOND address when the e-mail is asked. */
  payerEmail?: string;
}

/** What is stored on the answer: the value typed, trimmed, for an asked field; null otherwise. */
export interface GuestIdentity {
  guestLastName: string | null;
  guestFirstName: string | null;
  guestEmail: string | null;
}

/** The input property and the stored column of each field: one name, both sides. */
const PROPERTY: Record<GuestIdentityField, keyof GuestIdentityInput & keyof GuestIdentity> = {
  lastName: 'guestLastName',
  firstName: 'guestFirstName',
  email: 'guestEmail',
};

/** The identity of every answer that carries none: a member's, and a guest's on a form that asks nothing. */
export const NO_GUEST_IDENTITY: GuestIdentity = {
  guestLastName: null,
  guestFirstName: null,
  guestEmail: null,
};

/**
 * The fields a form asks, canonical: known names only, each once, in {@link GUEST_IDENTITY_FIELDS}
 * order. A stored value this code does not know is dropped and accused: a field it cannot name is a
 * field it cannot ask.
 */
export function askedGuestFields(stored: unknown): GuestIdentityField[] {
  if (stored == null) return [];
  if (!Array.isArray(stored)) {
    logger.warn(`[FORMS] guestFields is not a list (${typeof stored}): read as asking nothing`);
    return [];
  }
  // The declared fields are this column's too, read by `askedDeclaredFields`: not unknown here.
  const unknown = stored.filter((f) => !(ASKED_FIELDS as readonly unknown[]).includes(f));
  if (unknown.length > 0) {
    logger.warn(`[FORMS] guestFields holds unknown names ${JSON.stringify(unknown)}: dropped`);
  }
  return GUEST_IDENTITY_FIELDS.filter((f) => stored.includes(f));
}

/**
 * Everything the form asks, canonical ({@link ASKED_FIELDS} order): what a fill page reads to draw
 * the questions about who answers. Unknown names are dropped (and accused by `askedGuestFields`).
 */
export function askedFields(stored: unknown): AskedField[] {
  if (!Array.isArray(stored)) return [];
  return ASKED_FIELDS.filter((f) => (stored as unknown[]).includes(f));
}

/**
 * What a save stores in `forms.guestFields`: the canonical list of {@link ASKED_FIELDS}, or null when
 * it asks nothing - so "asks nothing" has ONE stored shape, the one every form before migration 138
 * already has.
 */
export function storedGuestFields(input: unknown): AskedField[] | null {
  const asked = askedFields(input);
  return asked.length > 0 ? asked : null;
}

/**
 * A save from a client OLDER than the account fields (2026-11-16): it sends `guestFields` and no
 * `respondentFields`, and its editor knows only the name and e-mail, so its list would erase the
 * declared asks it never showed. Its names and e-mail are taken, the stored declared asks kept
 * (`docs/wiki/legacy-compatibility.md`).
 */
export function legacyGuestFieldsMerge(sent: unknown, stored: unknown): AskedField[] | null {
  const kept = Array.isArray(stored)
    ? DECLARED_FIELDS.filter((f) => (stored as unknown[]).includes(f))
    : [];
  return storedGuestFields([...askedGuestFields(sent), ...kept]);
}

/** Whether an answer carries any of the three fields, empty strings included. */
export function carriesGuestIdentity(input: GuestIdentityInput): boolean {
  return Object.values(PROPERTY).some((p) => input[p] !== undefined && input[p] !== null);
}

/**
 * What one answer stores, judged against what the form asks. A member's answer that carries any of
 * the fields is a 400 (the member page never sends them); a guest's must carry every asked field,
 * non-blank, and none that is not asked. The DTO bounds the lengths and the e-mail's shape.
 */
export function guestIdentityFor(
  asked: readonly GuestIdentityField[],
  input: GuestIdentityInput,
  origin: 'member' | 'guest',
  formId: string
): GuestIdentity {
  if (origin === 'member') {
    if (carriesGuestIdentity(input)) {
      logger.warn(
        `[FORMS] member answer refused: it carries guest identity form=${formId.slice(0, 8)}`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: FORM_GUEST_IDENTITY_NOT_ASKED,
        message: 'A member is never asked for a guest name or e-mail.',
      });
    }
    return NO_GUEST_IDENTITY;
  }
  // ONE ADDRESS, TYPED ONCE: when the form asks the e-mail, it IS the payer address, so a second
  // one beside it is refused rather than silently dropped (the page never sends both).
  if (asked.includes('email') && typeof input.payerEmail === 'string' && input.payerEmail !== '') {
    logger.warn(
      `[FORMS] guest answer refused: a payer address beside the asked e-mail form=${formId.slice(0, 8)}`
    );
    throw formRefusal(
      FORM_GUEST_IDENTITY_NOT_ASKED,
      'This form takes the payer address from the guest e-mail it asks: send no second one.'
    );
  }
  const identity: GuestIdentity = { ...NO_GUEST_IDENTITY };
  for (const field of GUEST_IDENTITY_FIELDS) {
    const property = PROPERTY[field];
    const raw = input[property];
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!asked.includes(field)) {
      if (value !== '') {
        logger.warn(
          `[FORMS] guest answer refused: ${field} sent but not asked form=${formId.slice(0, 8)}`
        );
        throw formRefusal(
          FORM_GUEST_IDENTITY_NOT_ASKED,
          `This form does not ask a guest for ${field}.`
        );
      }
      continue;
    }
    if (value === '') {
      logger.log(`[FORMS] guest answer refused: ${field} missing form=${formId.slice(0, 8)}`);
      throw formRefusal(FORM_GUEST_IDENTITY_MISSING, `This form asks a guest for ${field}.`);
    }
    identity[property] = value;
  }
  return identity;
}

/**
 * The address Lydia's request goes to for a guest: the e-mail the form asked, when it asked one (one
 * address, typed once - `guestIdentityFor` has refused a second one beside it), else the one typed
 * at the payment step, never stored.
 */
export function guestPayerEmail(
  identity: GuestIdentity,
  payerEmail: string | undefined
): string | undefined {
  return identity.guestEmail ?? payerEmail;
}

/**
 * How a guest's answer is labelled wherever it sits beside members' (an export cell, a buyer): the
 * guest word and the reference ALWAYS, so a typed name can never pass for an account's name, and
 * the name the guest gave in front of them when the form asked - "Marie Curie (Invité 1A2B-3C4D)".
 * `guestWord` is the client's ("Invité"): this service owns no word.
 */
export function guestLabel(
  row: { id: string; guestFirstName?: string | null; guestLastName?: string | null },
  guestWord: string
): string {
  const tag = `${guestWord} ${guestReference(row.id)}`;
  const name = guestDisplayName(row);
  return name ? `${name} (${tag})` : tag;
}

/**
 * The name a guest's answer is shown and exported under, when the guest gave one: "First Last",
 * or the one of the two that was asked. Null when no name was given (the reference, or "Guest",
 * then stands for it).
 */
export function guestDisplayName(row: {
  guestFirstName?: string | null;
  guestLastName?: string | null;
}): string | null {
  const name = [row.guestFirstName, row.guestLastName].filter(Boolean).join(' ');
  return name === '' ? null : name;
}
