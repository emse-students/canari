import { isDraftRecord } from '$lib/utils/localDraft';

/**
 * THE FIELDS OF THE ASSOCIATION FORMS A MEMBER TYPED AND NO SERVER HOLDS (owner, 2026-11-30, offline
 * rule - `docs/wiki/offline.md`): the create page and the profile tab of an association's settings.
 * Kept per account by `$lib/utils/localDraft`; one shape for both, every field a string (the year of a
 * list is its digits, `''` for none).
 */

/** The create page's draft kind; its scope is the kind of entity (`association`, `list`, `institution`). */
export const ASSOCIATION_CREATE_DRAFT_KIND = 'association-create';
/** The settings tab's draft kind; its scope is the association's id. */
export const ASSOCIATION_EDIT_DRAFT_KIND = 'association-edit';

/** The text fields both forms keep. */
export interface AssociationFormDraft {
  name: string;
  description: string;
  bio: string;
  contactEmail: string;
  promo: string;
  name2: string;
}

/** The draft of fields as the forms hold them (a number of the year or `''`). */
export function associationEditDraftOf(fields: {
  name: string;
  description: string;
  bio?: string;
  contactEmail: string;
  promo: number | string;
  name2?: string;
}): AssociationFormDraft {
  return {
    name: fields.name,
    description: fields.description,
    bio: fields.bio ?? '',
    contactEmail: fields.contactEmail,
    promo: fields.promo === '' ? '' : String(fields.promo),
    name2: fields.name2 ?? '',
  };
}

/** Whether `typed` holds anything the server (`saved`) does not. */
export function differsFromSaved(
  typed: AssociationFormDraft,
  saved: AssociationFormDraft
): boolean {
  return JSON.stringify(typed) !== JSON.stringify(saved);
}

/** Reads a stored draft: every field a string, anything else is not this draft. */
export function readAssociationEditDraft(raw: unknown): AssociationFormDraft | null {
  if (!isDraftRecord(raw)) return null;
  const keys = ['name', 'description', 'bio', 'contactEmail', 'promo', 'name2'] as const;
  if (!keys.every((k) => typeof raw[k] === 'string')) return null;
  return {
    name: raw.name as string,
    description: raw.description as string,
    bio: raw.bio as string,
    contactEmail: raw.contactEmail as string,
    promo: raw.promo as string,
    name2: raw.name2 as string,
  };
}
