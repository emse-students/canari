import { SocialApiError } from '$lib/associations/api';
import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';

/**
 * The refusals of the association creation requests, by the `code` the server throws (never by its
 * prose): each becomes one sentence in the reader's language, and any other error is the generic
 * line. A code the build does not know falls to the generic line too, and is logged.
 */
export function requestRefusalText(err: unknown): string {
  const code = err instanceof SocialApiError ? err.code : null;
  switch (code) {
    case 'ASSOCIATION_REQUEST_KIND_INVALID':
      return m.assoc_request_err_kind();
    case 'ASSOCIATION_REQUEST_NAME_REQUIRED':
      return m.assoc_request_err_name_required();
    case 'ASSOCIATION_REQUEST_NO_BDE':
      return m.assoc_request_err_no_bde();
    case 'ASSOCIATION_REQUEST_BDE_CHOICE_REQUIRED':
      return m.assoc_request_err_bde_choice();
    case 'ASSOCIATION_REQUEST_BDE_NOT_YOURS':
      return m.assoc_request_err_bde_not_yours();
    case 'ASSOCIATION_REQUEST_DUPLICATE_PENDING':
      return m.assoc_request_err_duplicate();
    case 'ASSOCIATION_REQUEST_TOO_MANY_PENDING':
      return m.assoc_request_err_too_many();
    case 'ASSOCIATION_REQUEST_DECIDE_FORBIDDEN':
      return m.assoc_request_err_forbidden();
    case 'ASSOCIATION_REQUEST_ALREADY_DECIDED':
      return m.assoc_request_err_decided();
    case 'ASSOCIATION_REQUEST_BDE_GONE':
      return m.assoc_request_err_bde_gone();
    case 'ASSOCIATION_IMAGE_URL_INVALID':
    case 'IMAGE_NOT_YOURS':
      return m.assoc_request_err_logo();
    case 'ASSOCIATION_REQUEST_NOT_FOUND':
      return m.assoc_request_err_not_found();
    default:
      Log.d('association request: refusal with no sentence of its own', { code });
      return m.common_generic_error_label();
  }
}
