import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import {
  AccessTokenRefusal,
  accessTokenKeys,
  loadAccessTokenKeys,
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

  it('signs HS256 only while the window is open and the private key is not yet set (step 1)', () => {
    const step1 = loadAccessTokenKeys(
      {
        JWT_SECRET: SECRET,
        ACCESS_TOKEN_PUBLIC_KEY: publicB64(issuer.publicKey),
        ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(NOW + 60),
      },
      NOW
    );
    const token = signAccessJwt(step1, claims, SECRET, 3600, NOW);
    expect(jwt.decode(token, { complete: true })?.header.alg).toBe('HS256');
    // The window closed and still no private key: this service could sign nothing, so it refuses.
    expect(() =>
      loadAccessTokenKeys(
        { JWT_SECRET: SECRET, ACCESS_TOKEN_PUBLIC_KEY: publicB64(issuer.publicKey) },
        NOW
      )
    ).toThrow(/could sign no access token/);
  });

  it('refuses to sign past the deadline with no private key, and says so at ERROR', () => {
    const until = NOW + 600;
    const step1 = loadAccessTokenKeys(
      {
        JWT_SECRET: SECRET,
        ACCESS_TOKEN_PUBLIC_KEY: publicB64(issuer.publicKey),
        ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(until),
      },
      NOW
    );
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      // One second before the deadline it still signs (HS256); AT the deadline it refuses, typed.
      expect(jwt.decode(signAccessJwt(step1, claims, SECRET, 60, until - 1))).toBeTruthy();
      expect(() => signAccessJwt(step1, claims, SECRET, 60, until)).toThrow(
        expect.objectContaining({ reason: 'signing-unavailable' })
      );
      expect(() => signAccessJwt(step1, claims, SECRET, 60, until + 86_400)).toThrow(
        AccessTokenRefusal
      );
      expect(error).toHaveBeenCalledWith(expect.stringContaining('CANNOT SIGN'));
      expect(error).toHaveBeenCalledWith(expect.stringContaining('CLOSED'));
    } finally {
      error.mockRestore();
    }
  });

  it('names the gap before it bites: hours left and no signing key', () => {
    expect(signingGapReport({ secret: SECRET, untilSec: NOW + 5 * 3600 + 10 }, NOW)).toBe(
      'HS256 window closes in 5 h and no signing key is set.'
    );
    expect(signingGapReport(null, NOW)).toMatch(/nothing can be signed/);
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
    ).toThrow(/not unix seconds/);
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
