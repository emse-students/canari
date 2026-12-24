import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { SocialApiError } from '$lib/associations/api';
import { requestRefusalText } from './requestRefusal';

const CODES = {
  ASSOCIATION_REQUEST_KIND_INVALID: () => m.assoc_request_err_kind(),
  ASSOCIATION_REQUEST_NAME_REQUIRED: () => m.assoc_request_err_name_required(),
  ASSOCIATION_REQUEST_NO_BDE: () => m.assoc_request_err_no_bde(),
  ASSOCIATION_REQUEST_BDE_CHOICE_REQUIRED: () => m.assoc_request_err_bde_choice(),
  ASSOCIATION_REQUEST_BDE_NOT_YOURS: () => m.assoc_request_err_bde_not_yours(),
  ASSOCIATION_REQUEST_DUPLICATE_PENDING: () => m.assoc_request_err_duplicate(),
  ASSOCIATION_REQUEST_TOO_MANY_PENDING: () => m.assoc_request_err_too_many(),
  ASSOCIATION_REQUEST_DECIDE_FORBIDDEN: () => m.assoc_request_err_forbidden(),
  ASSOCIATION_REQUEST_ALREADY_DECIDED: () => m.assoc_request_err_decided(),
  ASSOCIATION_REQUEST_BDE_GONE: () => m.assoc_request_err_bde_gone(),
  ASSOCIATION_REQUEST_NOT_FOUND: () => m.assoc_request_err_not_found(),
} as const;

describe('requestRefusalText', () => {
  it.each(Object.entries(CODES))('%s has its own sentence', (code, text) => {
    expect(requestRefusalText(new SocialApiError('english prose', code, 400))).toBe(text());
  });

  it('never prints the server prose: an unknown code or a plain error is the generic line', () => {
    expect(requestRefusalText(new SocialApiError('english prose', 'SOMETHING_NEW', 400))).toBe(
      m.common_generic_error_label()
    );
    expect(requestRefusalText(new Error('boom'))).toBe(m.common_generic_error_label());
  });
});
