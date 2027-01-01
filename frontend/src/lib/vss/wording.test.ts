/** What a refusal of the server is told in, on the depositor's side and the referent's. */
import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { VssError, judged, parseRefusal, type VssRefusalCode } from './engine';
import { failureMessage } from './wording';
import { spaceFailure } from './referent/wording';

describe('a refusal of the server, in words', () => {
  it('tells a deposit under a form the scheme no longer holds to reload, not "something went wrong"', () => {
    const told = failureMessage(new ApiRefusalError(400, 'form', 'refused'));
    expect(told).toBe(m.vss_error_form());
    expect(told).not.toBe(m.vss_error_generic());
  });

  it('tells a scheme this release does not pin as "not open yet", never as an unverifiable list', () => {
    const told = failureMessage(new VssError('not-pinned'));
    expect(told).toBe(m.vss_error_not_pinned());
    expect(told).not.toBe(m.vss_error_untrusted());
  });

  it('tells a scheme of the old encryption as one to create again, from the core or the server', () => {
    expect(failureMessage(new VssError('retired-format'))).toBe(m.vss_error_retired_format());
    expect(failureMessage(new ApiRefusalError(400, 'retired-format', 'refused'))).toBe(
      m.vss_error_retired_format()
    );
    expect(failureMessage(new VssError('unknown-suite'))).toBe(m.vss_error_update());
    expect(failureMessage(new ApiRefusalError(410, 'retired-scheme', 'gone'))).toBe(
      m.vss_error_retired_format()
    );
    expect(spaceFailure(new VssError('retired-format'))).toBe(m.vss_error_retired_format());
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
      ['locked', m.vss_ref_space_closed()],
    ];
    for (const [code, text] of cases) expect(spaceFailure(new VssError(code))).toBe(text);
    // A failure with no code stays the generic retry: only a transport failure is worth one.
    expect(spaceFailure(new Error('boom'))).toBe(m.vss_error_generic());
  });
});

describe('the rule that voided an act, carried across the boundary', () => {
  it('splits the core code into the stable code and the rule', () => {
    expect(parseRefusal('would-be-void:author')).toEqual({
      code: 'would-be-void',
      reason: 'author',
    });
    expect(parseRefusal('would-be-void')).toEqual({ code: 'would-be-void' });
    // A rule from a newer core is read as the bare code, never a new unknown refusal.
    expect(parseRefusal('would-be-void:from-the-future')).toEqual({ code: 'would-be-void' });
    expect(parseRefusal('locked')).toEqual({ code: 'locked' });
  });

  it('types a core refusal with its rule, still under the code every caller tests', () => {
    let caught: unknown;
    try {
      judged(() => {
        throw 'would-be-void:proposal';
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(VssError);
    expect((caught as VssError).code).toBe('would-be-void');
    expect((caught as VssError).reason).toBe('proposal');
  });

  it('words the referent rules apart in the space only, never for a depositor', () => {
    expect(spaceFailure(new VssError('would-be-void', 'author'))).toBe(m.vss_error_void_author());
    expect(spaceFailure(new VssError('would-be-void', 'authority'))).toBe(
      m.vss_error_void_authority()
    );
    expect(spaceFailure(new VssError('would-be-void', 'proposal'))).toBe(
      m.vss_error_void_proposal()
    );
    for (const reason of ['subject', 'head', 'generation', 'readers', 'device'] as const) {
      expect(spaceFailure(new VssError('would-be-void', reason))).toBe(m.vss_error_would_be_void());
    }
    // The shared wording (the depositor's pages) keeps one message whatever the rule, and it names no referent.
    for (const reason of ['author', 'authority', 'proposal', 'subject'] as const) {
      const told = failureMessage(new VssError('would-be-void', reason));
      expect(told).toBe(m.vss_error_would_be_void());
      expect(told).not.toBe(m.vss_error_void_author());
    }
  });
});
