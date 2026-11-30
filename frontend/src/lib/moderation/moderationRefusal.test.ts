import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { refusalCode } from '$lib/utils/apiRefusal';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import {
  BIO_ERASURE_REFUSAL_CODES,
  MODERATION_REFUSAL_CODES,
  describeModerationRefusal,
} from './moderationRefusal';
// STATIC, so the module graph loads at collection and not inside a test's 5 s budget: the dynamic
// import this replaces took ~0.9 s alone and exceeded the budget in a loaded full run.
import { deleteReportedComment, eraseUserBio, reviewReport, muteUser } from './api';

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: apiFetchMock }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '', coreUrl: () => 'https://core.test' }));

const here = dirname(fileURLToPath(import.meta.url));
const BIO_ERASURE_ERRORS = resolve(
  here,
  '../../../../apps/core-service/src/users/bio-erasure.errors.ts'
);
const BDE_MODERATION = resolve(
  here,
  '../../../../apps/social-service/src/spaces/bde-moderation.ts'
);

describe('moderation refusal codes', () => {
  // The two sides compile separately, so a renamed code would type-check in both and silently fall
  // back to the generic line on screen. The producer's declaration is read and compared.
  it('match the codes social-service declares', () => {
    const source = readFileSync(BDE_MODERATION, 'utf8');
    for (const [key, value] of Object.entries(MODERATION_REFUSAL_CODES)) {
      expect(source).toContain(`export const ${key} = '${value}';`);
    }
  });

  it("words the owner's rule: an institution's or a BDE's content is the platform admin's", () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const refusal = new ApiRefusalError(
      403,
      MODERATION_REFUSAL_CODES.MODERATION_RESERVED_TO_PLATFORM_ADMIN,
      'english prose'
    );
    expect(describeModerationRefusal(refusal)).toBe(
      m.moderation_refusal_reserved_to_platform_admin()
    );
    expect(
      describeModerationRefusal(new ApiRefusalError(403, 'MODERATION_OUT_OF_SCOPE', 'x'))
    ).toBe(m.moderation_refusal_out_of_scope());
    expect(describeModerationRefusal(new ApiRefusalError(403, 'MODERATOR_REQUIRED', 'x'))).toBe(
      m.moderation_refusal_moderator_required()
    );
  });

  it("words an institution moderator's refusal as its own, never as a BDE's (owner, 2026-11-15)", () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const refusal = new ApiRefusalError(
      403,
      MODERATION_REFUSAL_CODES.MODERATION_OUTSIDE_OWN_INSTITUTION,
      'x'
    );
    expect(describeModerationRefusal(refusal)).toBe(m.moderation_refusal_outside_own_institution());
    expect(describeModerationRefusal(refusal)).not.toBe(m.moderation_refusal_out_of_scope());
  });

  it('reads the reports queue refusals too: `moderation/api` throws a refusal `refusalCode` reads', async () => {
    // The queue's acts (delete a reported comment, review, mute) go through `moderation/api`, whose
    // `ModerationApiError` stood apart from `ApiRefusalError` and was worded as a bare failure.
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    // A new response per call: a body is read once.
    apiFetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({ code: MODERATION_REFUSAL_CODES.MODERATION_RESERVED_TO_PLATFORM_ADMIN }),
          { status: 403, headers: { 'content-type': 'application/json' } }
        )
    );
    for (const act of [
      () => deleteReportedComment('c1'),
      () => reviewReport('r1', 'reviewed'),
      () => muteUser('u1'),
    ]) {
      const refusal = await act().catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ApiRefusalError);
      expect(refusalCode(refusal)).toBe(
        MODERATION_REFUSAL_CODES.MODERATION_RESERVED_TO_PLATFORM_ADMIN
      );
      expect(describeModerationRefusal(refusal)).toBe(
        m.moderation_refusal_reserved_to_platform_admin()
      );
    }
  });

  it('match the codes core-service declares for a bio erasure, and word the one a person can act on', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const source = readFileSync(BIO_ERASURE_ERRORS, 'utf8');
    for (const value of Object.values(BIO_ERASURE_REFUSAL_CODES)) {
      expect(source).toContain(`'${value}'`);
    }
    expect(
      describeModerationRefusal(
        new ApiRefusalError(503, BIO_ERASURE_REFUSAL_CODES.BIO_ERASURE_SCOPE_UNAVAILABLE, 'x')
      )
    ).toBe(m.moderation_refusal_bio_scope_unavailable());
  });

  it('erases a bio through core-service with a reason and NO text, and reads its typed refusals', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    apiFetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(eraseUserBio('u 1', 'insult')).resolves.toBeUndefined();
    const [url, init] = apiFetchMock.mock.calls.at(-1) as [
      string,
      { method: string; body: string },
    ];
    expect(url).toBe('https://core.test/api/users/u%201/bio/erase');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ reason: 'insult' });
    apiFetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await eraseUserBio('u1');
    expect(
      JSON.parse((apiFetchMock.mock.calls.at(-1) as [string, { body: string }])[1].body)
    ).toEqual({});

    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'MODERATION_OUT_OF_SCOPE' }), { status: 403 })
    );
    const refusal = await eraseUserBio('u1').catch((e: unknown) => e);
    expect(describeModerationRefusal(refusal)).toBe(m.moderation_refusal_out_of_scope());
  });

  it('CONTROL: an untyped refusal, another code or a transport failure has no sentence', () => {
    expect(describeModerationRefusal(new ApiRefusalError(403, null, 'x'))).toBeNull();
    expect(describeModerationRefusal(new ApiRefusalError(403, 'USER_BLOCKED', 'x'))).toBeNull();
    expect(describeModerationRefusal(new TypeError('Failed to fetch'))).toBeNull();
  });
});
