/** What a refusal of the server is told in, on the depositor's side and the referent's. */
import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { failureMessage } from './wording';

describe('a refusal of the server, in words', () => {
  it('tells a deposit under a form the scheme no longer holds to reload, not "something went wrong"', () => {
    const told = failureMessage(new ApiRefusalError(400, 'form', 'refused'));
    expect(told).toBe(m.vss_error_form());
    expect(told).not.toBe(m.vss_error_generic());
  });
});
