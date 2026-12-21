import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { VssError, type VssRefusalCode } from './engine';
import type { SchemeDocument } from './document';

/** What says that the server did not serve what the referents signed. */
const UNTRUSTED: ReadonlySet<VssRefusalCode> = new Set([
  'malformed',
  'broken-chain',
  'pin-mismatch',
  'chain-behind',
  'refused',
  'untrusted',
  'document',
]);

/**
 * What a voided act is told in: who may act, a proposal already settled, or (the rest, `subject`
 * included) a dossier that moved on. Classified by the rule the core named, never by a text.
 */
function voidMessage(e: VssError): string {
  Log.d('VSS', `an act would be void: ${e.reason ?? 'no rule named'}`);
  if (e.reason === 'author') return m.vss_error_void_author();
  if (e.reason === 'authority') return m.vss_error_void_authority();
  if (e.reason === 'proposal') return m.vss_error_void_proposal();
  return m.vss_error_would_be_void();
}

/** Why something did not work, in words somebody can act on. */
export function failureMessage(e: unknown): string {
  if (isTransportFailure(e)) return m.vss_error_offline();
  if (e instanceof VssError) {
    if (e.code === 'would-be-void') return voidMessage(e);
    if (e.code === 'update-required') return m.vss_error_update();
    if (e.code === 'bad-code') return m.vss_error_bad_code();
    if (e.code === 'dropped') return m.vss_error_dropped();
    if (e.code === 'readers-changed') return m.vss_error_readers_changed();
    if (e.code === 'attachment-too-large') return m.vss_error_attachment_too_large();
    if (e.code === 'too-many-files') return m.vss_error_too_many_files();
    if (e.code === 'attachment-lost') return m.vss_error_attachment_lost();
    if (e.code === 'attachment-broken') return m.vss_attachment_broken();
    if (e.code === 'attachment-not-cleanable') return m.vss_error_attachment_not_cleanable();
    if (e.code === 'attachment-not-same') return m.vss_error_attachment_not_same();
    return UNTRUSTED.has(e.code) ? m.vss_error_untrusted() : m.vss_error_generic();
  }
  if (e instanceof ApiRefusalError) {
    if (e.code === 'full') return m.vss_error_full();
    if (e.code === 'taken') return m.vss_error_taken();
    if (e.code === 'retention') return m.vss_error_retention();
    if (e.code === 'not-your-device') return m.vss_error_not_your_device();
    if (e.code === 'idle') return m.vss_error_idle();
    if (e.code === 'form') return m.vss_error_form();
    if (e.code === 'storage-full') return m.vss_error_storage_full();
    if (e.code === 'too-many-files') return m.vss_error_too_many_files();
    if (e.status === 429 || e.status >= 500) return m.vss_error_busy();
  }
  return m.vss_error_generic();
}

type Documents = (SchemeDocument | null | undefined)[];

/** The name their colleagues signed for a referent, or null: one who just joined has none yet. */
export function signedName(account: string, ...documents: Documents): string | null {
  for (const document of documents) {
    if (document && Object.hasOwn(document.names, account)) {
      const name = document.names[account].trim();
      if (name) return name;
    }
  }
  return null;
}

/**
 * How a referent is called: their signed name in the document published now, then in the one a report was
 * filed under. Without any, the start of their account tells two of them apart.
 */
export function referentName(account: string, ...documents: Documents): string {
  return signedName(account, ...documents) ?? m.vss_referent_unnamed({ ref: account.slice(0, 6) });
}
