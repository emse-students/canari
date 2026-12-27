import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import {
  AccessTokenRefusal,
  accessTokenKeys,
  canSignAccessJwt,
  loadAccessTokenKeys,
  resetGapReportForTests,
  signAccessJwt,
  signingGapReport,
  verifyAccessJwt,
} from './access-token-keys';

const SECRET = 'a-shared-secret-of-the-old-days';
/** A moment well inside every token these specs sign: the clock is injected, never read. */
const NOW = 1_800_000_000;

const pair = () => generateKeyPairSync('ec', { namedCurve: 'P-256' });
const privateB64 = (k: KeyObject) => k.export({ type: 'pkcs8', format: 'der' }).toString('base64');
const publicB64 = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');

const issuer = pair();
const stranger = pair();

/** The estate after step 2 of the rollout: the issuer signs, the window is still open. */
const envInWindow = (until: number) => ({
  JWT_SECRET: SECRET,
  ACCESS_TOKEN_SIGNING_KEY: privateB64(issuer.privateKey),
  ACCESS_TOKEN_PUBLIC_KEY: publicB64(issuer.publicKey),
  ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(until),
});

/** A verifier: the public key only, as media-service, chat-gateway and call-service hold it. */
const verifierEnv = (until?: number) => ({
  JWT_SECRET: SECRET,
  ACCESS_TOKEN_PUBLIC_KEY: publicB64(issuer.publicKey),
  ...(until === undefined ? {} : { ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(until) }),
});

const VERIFIES = { signs: false };
const claims = { sub: 'user-1', type: 'access', iat: NOW - 10 };

describe('access token keys', () => {
  it('signs ES256 under the private key and verifies it with the public key alone', () => {
    const signer = loadAccessTokenKeys(envInWindow(NOW + 3600), NOW);
    const token = signAccessJwt(signer, claims, SECRET, 3600, NOW);
    expect(jwt.decode(token, { complete: true })?.header.alg).toBe('ES256');

    const verifier = loadAccessTokenKeys(verifierEnv(), NOW, VERIFIES);
    expect(verifier.privateKey).toBeNull();
    expect(verifyAccessJwt<{ sub: string }>(verifier, token, NOW).sub).toBe('user-1');
  });

  it('refuses a token signed by a non-issuer', () => {
    const verifier = loadAccessTokenKeys(verifierEnv(), NOW, VERIFIES);
    const forged = jwt.sign(claims, stranger.privateKey, { algorithm: 'ES256', expiresIn: 3600 });
    expect(() => verifyAccessJwt(verifier, forged, NOW)).toThrow(AccessTokenRefusal);
  });

  it('refuses a token whose algorithm is not one it accepts (no alg confusion with the public key)', () => {
    const verifier = loadAccessTokenKeys(verifierEnv(NOW + 3600), NOW, VERIFIES);
    // An HS256 token keyed with the PUBLIC key bytes is the classic confusion: it must not verify.
    const confused = jwt.sign(claims, publicB64(issuer.publicKey), { algorithm: 'HS256' });
    expect(() => verifyAccessJwt(verifier, confused, NOW)).toThrow(AccessTokenRefusal);
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;
    expect(() => verifyAccessJwt(verifier, none, NOW)).toThrow(/not accepted|signature|jwt/i);
  });

  describe('the rolling window of legacy HS256 tokens', () => {
    const until = NOW + 3600;
    const legacy = () => jwt.sign(claims, SECRET, { algorithm: 'HS256', expiresIn: 7200 });

    it('accepts a legacy token before the window closes, by the injected clock', () => {
      const keys = loadAccessTokenKeys(verifierEnv(until), NOW, VERIFIES);
      expect(verifyAccessJwt<{ sub: string }>(keys, legacy(), NOW).sub).toBe('user-1');
      expect(verifyAccessJwt<{ sub: string }>(keys, legacy(), until - 1).sub).toBe('user-1');
    });

    it('refuses it at the instant the window closes and after, while ES256 still verifies', () => {
      const keys = loadAccessTokenKeys(verifierEnv(until), NOW, VERIFIES);
      for (const at of [until, until + 1, until + 86_400]) {
        expect(() => verifyAccessJwt(keys, legacy(), at)).toThrow(
          expect.objectContaining({ reason: 'legacy-window-closed' })
        );
      }
      const signer = loadAccessTokenKeys(envInWindow(until), NOW);
      const fresh = signAccessJwt(signer, claims, SECRET, 7200, NOW);
      expect(verifyAccessJwt<{ sub: string }>(keys, fresh, until + 60).sub).toBe('user-1');
    });

    it('refuses a legacy token where no window was ever opened', () => {
      const keys = loadAccessTokenKeys(verifierEnv(), NOW, VERIFIES);
      expect(() => verifyAccessJwt(keys, legacy(), NOW)).toThrow(
        expect.objectContaining({ reason: 'legacy-window-closed' })
      );
    });
  });

  it('judges expiry by the injected clock, and not at all when told to ignore it', () => {
    const keys = loadAccessTokenKeys(verifierEnv(), NOW, VERIFIES);
    const signer = loadAccessTokenKeys(envInWindow(NOW + 3600), NOW);
    const token = signAccessJwt(signer, { ...claims, iat: NOW }, SECRET, 3600, NOW);
    expect(() => verifyAccessJwt(keys, token, NOW + 3601)).toThrow(
      expect.objectContaining({ reason: 'expired' })
    );
    expect(
      verifyAccessJwt<{ sub: string }>(keys, token, NOW + 3601, { ignoreExpiration: true }).sub
    ).toBe('user-1');
  });

  it('signs HS256 under the open window while the private key is not yet set (step 1)', () => {
    const step1 = loadAccessTokenKeys(
      {
        JWT_SECRET: SECRET,
        ACCESS_TOKEN_PUBLIC_KEY: publicB64(issuer.publicKey),
        ACCESS_TOKEN_LEGACY_HS256_UNTIL: 'open',
      },
      NOW
    );
    // No deadline: a token signs and verifies however late the clock is.
    const later = NOW + 400 * 24 * 3600;
    const token = signAccessJwt(step1, claims, SECRET, 3600, later);
    expect(jwt.decode(token, { complete: true })?.header.alg).toBe('HS256');
    expect(canSignAccessJwt(step1, later)).toBe(true);
    expect(verifyAccessJwt<{ sub: string }>(step1, token, NOW).sub).toBe('user-1');
    // Long after any deadline the HS256 verification is still not "closed" (only the token expired).
    expect(
      verifyAccessJwt<{ sub: string }>(step1, token, later, { ignoreExpiration: true }).sub
    ).toBe('user-1');
  });

  it('refuses to start a signer with no private key unless the window is exactly open', () => {
    const base = { JWT_SECRET: SECRET, ACCESS_TOKEN_PUBLIC_KEY: publicB64(issuer.publicKey) };
    // A numeric deadline with no key is the state that would close the estate: unreachable.
    expect(() =>
      loadAccessTokenKeys({ ...base, ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(NOW + 60) }, NOW)
    ).toThrow(/must be "open"/);
    expect(() =>
      loadAccessTokenKeys({ ...base, ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(NOW - 1) }, NOW)
    ).toThrow(/must be "open"/);
    expect(() => loadAccessTokenKeys(base, NOW)).toThrow(/must be "open"/);
    // The same numeric deadline is fine for a service that only verifies, and beside a signing key.
    expect(() =>
      loadAccessTokenKeys(
        { ...base, ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(NOW + 60) },
        NOW,
        VERIFIES
      )
    ).not.toThrow();
    expect(() => loadAccessTokenKeys(envInWindow(NOW + 60), NOW)).not.toThrow();
  });

  it('refuses to boot with a signing key AND the open window (a hand-edited .env)', () => {
    expect(() =>
      loadAccessTokenKeys(
        { ...envInWindow(NOW + 60), ACCESS_TOKEN_LEGACY_HS256_UNTIL: 'open' },
        NOW
      )
    ).toThrow(/only for step 1/);
    // The local override is the one place both coexist.
    expect(() =>
      loadAccessTokenKeys(
        {
          ...envInWindow(NOW + 60),
          ACCESS_TOKEN_LEGACY_HS256_UNTIL: 'open',
          ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER: '1',
        },
        NOW
      )
    ).not.toThrow();
  });

  it('refuses to boot when a window is set and JWT_SECRET is empty', () => {
    for (const until of ['open', String(NOW + 60)]) {
      expect(() =>
        loadAccessTokenKeys(
          { ...verifierEnv(), JWT_SECRET: '', ACCESS_TOKEN_LEGACY_HS256_UNTIL: until },
          NOW,
          VERIFIES
        )
      ).toThrow(/JWT_SECRET is empty/);
    }
    // No window and no secret is the final state: it starts.
    expect(() =>
      loadAccessTokenKeys({ ...verifierEnv(), JWT_SECRET: '' }, NOW, VERIFIES)
    ).not.toThrow();
  });

  it('the open window is no deadline for a verifier either, and has no 30-day bound', () => {
    const keys = loadAccessTokenKeys(
      { ...verifierEnv(), ACCESS_TOKEN_LEGACY_HS256_UNTIL: 'open' },
      NOW,
      VERIFIES
    );
    const late = NOW + 365 * 24 * 3600;
    const token = jwt.sign({ ...claims, exp: late + 3600 }, SECRET, { algorithm: 'HS256' });
    expect(verifyAccessJwt<{ sub: string }>(keys, token, late).sub).toBe('user-1');
  });

  describe('defence in depth: a verifier-shaped key set asked to sign past its deadline', () => {
    // Unreachable at runtime (the boot check above), so the keys are built as a verifier's.
    const until = NOW + 600;
    const stale = () =>
      loadAccessTokenKeys(
        { ...verifierEnv(), ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(until) },
        NOW,
        VERIFIES
      );
    beforeEach(() => resetGapReportForTests());

    it('refuses to sign past the deadline with no private key, typed, and says so at ERROR', () => {
      const keys = stale();
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        // One second before the deadline it still signs (HS256); AT the deadline it refuses.
        expect(canSignAccessJwt(keys, until - 1)).toBe(true);
        expect(jwt.decode(signAccessJwt(keys, claims, SECRET, 60, until - 1))).toBeTruthy();
        expect(canSignAccessJwt(keys, until)).toBe(false);
        expect(() => signAccessJwt(keys, claims, SECRET, 60, until)).toThrow(
          expect.objectContaining({ reason: 'signing-unavailable' })
        );
        expect(error).toHaveBeenCalledWith(expect.stringContaining('CANNOT SIGN'));
        resetGapReportForTests();
        expect(() => signAccessJwt(keys, claims, SECRET, 60, until + 86_400)).toThrow(
          AccessTokenRefusal
        );
        expect(error).toHaveBeenCalledWith(expect.stringContaining('CLOSED'));
      } finally {
        error.mockRestore();
      }
    });

    it('rate-limits the CANNOT SIGN line to one an hour and counts the refusals it held back', () => {
      const keys = stale();
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        const refuse = (at: number) =>
          expect(() => signAccessJwt(keys, claims, SECRET, 60, at)).toThrow(AccessTokenRefusal);
        refuse(until);
        refuse(until + 1);
        refuse(until + 2);
        expect(error).toHaveBeenCalledTimes(1);
        refuse(until + 3600);
        expect(error).toHaveBeenCalledTimes(2);
        expect(error).toHaveBeenLastCalledWith(expect.stringContaining('(2 further refusals'));
      } finally {
        error.mockRestore();
      }
    });

    it('reports the gap at most once an hour while it signs HS256 inside the last day', () => {
      const keys = stale();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        const gap = () =>
          warn.mock.calls.filter((c) => String(c[0]).includes('signing HS256 without')).length;
        signAccessJwt(keys, claims, SECRET, 60, NOW);
        signAccessJwt(keys, claims, SECRET, 60, NOW + 60);
        expect(gap()).toBe(1);
        // The deadline is 600 s away; a clock past the hour would pass it, so a fresh key set that
        // is still open an hour later proves the cadence.
        const wide = loadAccessTokenKeys(
          { ...verifierEnv(), ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(NOW + 7200) },
          NOW,
          VERIFIES
        );
        signAccessJwt(wide, claims, SECRET, 60, NOW + 3599);
        expect(gap()).toBe(1);
        signAccessJwt(wide, claims, SECRET, 60, NOW + 3600);
        expect(gap()).toBe(2);
      } finally {
        warn.mockRestore();
      }
    });
  });

  it('names the gap before it bites: hours left and no signing key', () => {
    expect(signingGapReport({ secret: SECRET, untilSec: NOW + 5 * 3600 + 10 }, NOW)).toBe(
      'HS256 window closes in 5 h and no signing key is set.'
    );
    expect(signingGapReport(null, NOW)).toMatch(/nothing can be signed/);
    expect(
      signingGapReport({ secret: SECRET, untilSec: Number.MAX_SAFE_INTEGER, local: true }, NOW)
    ).toMatch(/local override/);
    expect(signingGapReport({ secret: SECRET, untilSec: Number.MAX_SAFE_INTEGER }, NOW)).toMatch(
      /no deadline/
    );
  });

  it('bounds the deadline to 30 days ahead, whatever JWT_SECRET holds, and checks the curve', () => {
    const millis = String(NOW * 1000);
    expect(() =>
      loadAccessTokenKeys(
        { ...verifierEnv(), ACCESS_TOKEN_LEGACY_HS256_UNTIL: millis },
        NOW,
        VERIFIES
      )
    ).toThrow(/30 days/);
    expect(() =>
      loadAccessTokenKeys(
        { ...verifierEnv(), JWT_SECRET: '', ACCESS_TOKEN_LEGACY_HS256_UNTIL: millis },
        NOW,
        VERIFIES
      )
    ).toThrow(/30 days/);
    expect(() =>
      loadAccessTokenKeys(
        { ...verifierEnv(), ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(NOW + 30 * 24 * 3600) },
        NOW,
        VERIFIES
      )
    ).not.toThrow();
    const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' });
    expect(() =>
      loadAccessTokenKeys(
        { JWT_SECRET: SECRET, ACCESS_TOKEN_PUBLIC_KEY: publicB64(p384.publicKey) },
        NOW,
        VERIFIES
      )
    ).toThrow(/not a P-256 key/);
  });

  it('refuses to start when it could verify nothing, or when the keys disagree or are malformed', () => {
    expect(() => loadAccessTokenKeys({ JWT_SECRET: SECRET }, NOW)).toThrow(/no way to verify/);
    expect(() =>
      loadAccessTokenKeys(
        { JWT_SECRET: SECRET, ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(NOW - 1) },
        NOW
      )
    ).toThrow(/no way to verify/);
    expect(() =>
      loadAccessTokenKeys(
        { ...envInWindow(NOW + 60), ACCESS_TOKEN_PUBLIC_KEY: publicB64(stranger.publicKey) },
        NOW
      )
    ).toThrow(/not the public half/);
    expect(() =>
      loadAccessTokenKeys({ ...verifierEnv(), ACCESS_TOKEN_LEGACY_HS256_UNTIL: 'soon' }, NOW)
    ).toThrow(/neither "open" nor unix seconds/);
  });

  it('caches per environment: a changed environment reads its own keys', () => {
    const forever = { ...verifierEnv(), ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER: '1' };
    const a = accessTokenKeys({ ...forever });
    expect(accessTokenKeys({ ...forever })).toBe(a);
    expect(accessTokenKeys({ ...forever, JWT_SECRET: 'another' })).not.toBe(a);
  });

  it('agrees with the vectors chat-gateway and call-service verify', () => {
    const vectors = JSON.parse(
      readFileSync(join(__dirname, '../../../../libs/contracts/access-token-es256.json'), 'utf8')
    );
    const keys = loadAccessTokenKeys(
      { JWT_SECRET: SECRET, ACCESS_TOKEN_PUBLIC_KEY: vectors.publicKeySpkiDerBase64 },
      NOW,
      VERIFIES
    );
    expect(verifyAccessJwt<{ sub: string }>(keys, vectors.tokens.valid, NOW).sub).toBe(
      vectors.subject
    );
    expect(() => verifyAccessJwt(keys, vectors.tokens.nonIssuer, NOW)).toThrow(AccessTokenRefusal);
  });
});
