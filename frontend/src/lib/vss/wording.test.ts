/** What a refusal of the server is told in, on the depositor's side and the referent's. */
import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { VssError, type VssRefusalCode } from './engine';
import { failureMessage } from './wording';
import { spaceFailure } from './referent/wording';

describe('a refusal of the server, in words', () => {
  it('tells a deposit under a form the scheme no longer holds to reload, not "something went wrong"', () => {
    const told = failureMessage(new ApiRefusalError(400, 'form', 'refused'));
    expect(told).toBe(m.vss_error_form());
    expect(told).not.toBe(m.vss_error_generic());
  });

  it('gives each refusal of a life cycle write its own words, never the generic retry', () => {
    const generic = m.vss_error_generic();
    const told = [
      failureMessage(new VssError('would-be-void')),
      failureMessage(new ApiRefusalError(400, 'retention', 'refused')),
      failureMessage(new ApiRefusalError(400, 'not-your-device', 'refused')),
      failureMessage(new ApiRefusalError(400, 'idle', 'refused')),
    ];
    expect(told).toEqual([
      m.vss_error_would_be_void(),
      m.vss_error_retention(),
      m.vss_error_not_your_device(),
      m.vss_error_idle(),
    ]);
    for (const text of told) expect(text).not.toBe(generic);
  });

  it('tells the referent side its own refusals, classified by the code and never by the text', () => {
    const cases: [VssRefusalCode, string][] = [
      ['would-be-void', m.vss_error_would_be_void()],
      ['rekey-first', m.vss_ref_rekey_first()],
      ['key-absent', m.vss_ref_key_lost()],
      ['device-mismatch', m.vss_ref_key_lost()],
      ['locked', m.vss_ref_locked()],
    ];
    for (const [code, text] of cases) expect(spaceFailure(new VssError(code))).toBe(text);
    // A failure with no code stays the generic retry: only a transport failure is worth one.
    expect(spaceFailure(new Error('boom'))).toBe(m.vss_error_generic());
  });
});
