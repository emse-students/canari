import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { VssError } from './engine';
import type { SchemeDocument } from './document';

/** Why something did not work, in words somebody can act on. */
export function failureMessage(e: unknown): string {
  if (isTransportFailure(e)) return m.vss_error_offline();
  if (e instanceof VssError) {
    if (e.code === 'update-required') return m.vss_error_update();
    if (e.code === 'bad-code') return m.vss_error_bad_code();
    // Every other refusal of the core says that what was served is not what the referents signed.
    return m.vss_error_untrusted();
  }
  if (e instanceof ApiRefusalError) {
    if (e.code === 'full') return m.vss_error_full();
    if (e.code === 'taken') return m.vss_error_taken();
    if (e.status === 429 || e.status >= 500) return m.vss_error_busy();
  }
  return m.vss_error_generic();
}

/** A referent's signed name: the document published now first, then the one a report was filed under. */
export function referentName(
  account: string,
  ...documents: (SchemeDocument | null | undefined)[]
): string {
  for (const document of documents) {
    if (document && Object.hasOwn(document.names, account)) return document.names[account];
  }
  return m.vss_referent_unnamed();
}
