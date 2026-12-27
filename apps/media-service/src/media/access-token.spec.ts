/// <reference types="jest" />

import * as crypto from 'crypto';
import { UnauthorizedException } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { datingAccessToken, subjectOfAccessToken } from './access-token';
import { loadAccessKeys } from './access-keys';

const SECRET = 'test-secret';
const NOW = 1_800_000_000;
/** The window the legacy HS256 specs below run inside: an hour ahead of the injected clock. */
const UNTIL = NOW + 3600;
const KEYS = loadAccessKeys(
  { JWT_SECRET: SECRET, ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(UNTIL) },
  NOW
);

function sign(payload: unknown, secret = SECRET): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64(payload);
  const sig = crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

const refusal = (token: string) => {
  try {
    subjectOfAccessToken(token, KEYS, NOW);
  } catch (e) {
    expect(e).toBeInstanceOf(UnauthorizedException);
    return (e as UnauthorizedException).message;
  }
  throw new Error('the token was accepted');
};

describe('subjectOfAccessToken', () => {
  it('names the account of an access token', () => {
    expect(
      subjectOfAccessToken(sign({ sub: 'alice', exp: NOW + 60, type: 'access' }), KEYS, NOW)
    ).toBe('alice');
  });

  it('accepts a token that names no type, as the gateway does', () => {
    expect(subjectOfAccessToken(sign({ sub: 'alice', exp: NOW + 60 }), KEYS, NOW)).toBe('alice');
  });

  it('refuses a refresh token', () => {
    expect(refusal(sign({ sub: 'alice', exp: NOW + 60, type: 'refresh' }))).toBe(
      'Not an access token'
    );
  });

  it('refuses a token with no expiry', () => {
    expect(refusal(sign({ sub: 'alice', type: 'access' }))).toBe('JWT without an expiry');
  });

  it.each([
    ['a string', '9999999999'],
    ['null', null],
    ['zero', 0],
  ])('refuses an expiry that is %s', (_name, exp) => {
    expect(refusal(sign({ sub: 'alice', exp }))).toMatch(/expir/);
  });

  it('refuses an expired token', () => {
    expect(refusal(sign({ sub: 'alice', exp: NOW - 1 }))).toBe('JWT expired');
  });

  it.each([[undefined], [''], [42], [{ id: 'alice' }]])('refuses the subject %p', (sub) => {
    expect(refusal(sign({ sub, exp: NOW + 60 }))).toBe('JWT without a subject');
  });

  it('refuses a token signed with another secret', () => {
    expect(refusal(sign({ sub: 'alice', exp: NOW + 60 }, 'another-secret'))).toBe(
      'Invalid JWT signature'
    );
  });

  it.each([['not-a-jwt'], ['a.b'], ['a.b.c.d']])('refuses the malformed %p', (token) => {
    expect(refusal(token)).toMatch(/Malformed JWT|Invalid JWT signature/);
  });

  it('refuses a signed payload that is not an object, as a 401 and not a crash', () => {
    const head = Buffer.from('{"alg":"HS256"}').toString('base64url');
    const body = Buffer.from('not json').toString('base64url');
    const sig = crypto.createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url');

    expect(refusal(`${head}.${body}.${sig}`)).toBe('Malformed JWT');
    expect(refusal(sign('text'))).toBe('Malformed JWT');
  });
});

describe('ES256 access tokens (core-service signs, this service holds the public key only)', () => {
  const issuer = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const stranger = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicB64 = (k: crypto.KeyObject) =>
    k.export({ type: 'spki', format: 'der' }).toString('base64');
  const signEs = (payload: unknown, key: crypto.KeyObject): string => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = b64({ alg: 'ES256', typ: 'JWT' });
    const body = b64(payload);
    const sig = crypto
      .sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' })
      .toString('base64url');
    return `${head}.${body}.${sig}`;
  };
  const verifierKeys = (until?: number | 'open') =>
    loadAccessKeys(
      {
        JWT_SECRET: SECRET,
        ACCESS_TOKEN_PUBLIC_KEY: publicB64(issuer.publicKey),
        ...(until === undefined ? {} : { ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(until) }),
      },
      NOW
    );
  const claims = { sub: 'alice', exp: NOW + 60, type: 'access', iat: NOW - 5 };

  it('accepts a token of the issuer and dates it', () => {
    const keys = verifierKeys();
    const token = signEs(claims, issuer.privateKey);
    expect(subjectOfAccessToken(token, keys, NOW)).toBe('alice');
    expect(datingAccessToken(token, keys, NOW).issuedAt).toBe((NOW - 5) * 1000);
  });

  it('refuses a token signed by a non-issuer', () => {
    expect(() =>
      subjectOfAccessToken(signEs(claims, stranger.privateKey), verifierKeys(), NOW)
    ).toThrow('Invalid JWT signature');
  });

  it('accepts a legacy token inside the window and refuses it at its end, by the injected clock', () => {
    const keys = verifierKeys(UNTIL);
    const legacy = sign({ sub: 'alice', exp: UNTIL + 600, type: 'access' });
    expect(subjectOfAccessToken(legacy, keys, NOW)).toBe('alice');
    expect(subjectOfAccessToken(legacy, keys, UNTIL - 1)).toBe('alice');
    expect(() => subjectOfAccessToken(legacy, keys, UNTIL)).toThrow(UnauthorizedException);
    expect(() => subjectOfAccessToken(legacy, keys, UNTIL + 100)).toThrow(UnauthorizedException);
    // The issuer's tokens carry on after it.
    const fresh = signEs({ ...claims, exp: UNTIL + 600 }, issuer.privateKey);
    expect(subjectOfAccessToken(fresh, keys, UNTIL + 100)).toBe('alice');
  });

  it('refuses to be built when a window is set and JWT_SECRET is empty', () => {
    const pub = publicB64(issuer.publicKey);
    for (const until of ['open', String(NOW + 60)]) {
      expect(() =>
        loadAccessKeys(
          { JWT_SECRET: '', ACCESS_TOKEN_PUBLIC_KEY: pub, ACCESS_TOKEN_LEGACY_HS256_UNTIL: until },
          NOW
        )
      ).toThrow(/JWT_SECRET is empty/);
    }
  });

  it('the open window has no deadline and no 30-day bound (rollout step 1)', () => {
    const keys = verifierKeys('open');
    const late = NOW + 365 * 24 * 3600;
    const legacy = sign({ sub: 'alice', exp: late + 600, type: 'access' });
    expect(subjectOfAccessToken(legacy, keys, late)).toBe('alice');
  });

  it('refuses a legacy token where no window was opened, and an algorithm it does not know', () => {
    const keys = verifierKeys();
    expect(() => subjectOfAccessToken(sign(claims), keys, NOW)).toThrow(UnauthorizedException);
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;
    expect(() => subjectOfAccessToken(none, keys, NOW)).toThrow('Invalid JWT signature');
  });

  it('does not take the public key as an HMAC secret (no algorithm confusion)', () => {
    const keys = verifierKeys(UNTIL);
    const confused = sign(claims, publicB64(issuer.publicKey));
    expect(() => subjectOfAccessToken(confused, keys, NOW)).toThrow('Invalid JWT signature');
  });

  it('bounds the deadline to 30 days ahead, whatever JWT_SECRET holds, and checks the curve', () => {
    const millis = String(NOW * 1000);
    const pub = publicB64(issuer.publicKey);
    expect(() =>
      loadAccessKeys(
        {
          JWT_SECRET: SECRET,
          ACCESS_TOKEN_PUBLIC_KEY: pub,
          ACCESS_TOKEN_LEGACY_HS256_UNTIL: millis,
        },
        NOW
      )
    ).toThrow(/30 days/);
    expect(() =>
      loadAccessKeys(
        { JWT_SECRET: '', ACCESS_TOKEN_PUBLIC_KEY: pub, ACCESS_TOKEN_LEGACY_HS256_UNTIL: millis },
        NOW
      )
    ).toThrow(/30 days/);
    expect(() =>
      loadAccessKeys(
        {
          JWT_SECRET: SECRET,
          ACCESS_TOKEN_PUBLIC_KEY: pub,
          ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(NOW + 30 * 24 * 3600),
        },
        NOW
      )
    ).not.toThrow();
    const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
    expect(() =>
      loadAccessKeys(
        { JWT_SECRET: SECRET, ACCESS_TOKEN_PUBLIC_KEY: publicB64(p384.publicKey) },
        NOW
      )
    ).toThrow(/not a P-256 key/);
  });

  it('refuses to be built when it could verify nothing', () => {
    expect(() => loadAccessKeys({ JWT_SECRET: SECRET }, NOW)).toThrow(/no way to verify/);
    expect(() =>
      loadAccessKeys({ JWT_SECRET: SECRET, ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(NOW) }, NOW)
    ).toThrow(/no way to verify/);
    expect(() =>
      loadAccessKeys({ JWT_SECRET: SECRET, ACCESS_TOKEN_LEGACY_HS256_UNTIL: 'soon' }, NOW)
    ).toThrow(/neither "open" nor unix seconds/);
  });

  it('agrees with the vectors core-service, chat-gateway and call-service verify', () => {
    const vectors = JSON.parse(
      readFileSync(join(__dirname, '../../../../libs/contracts/access-token-es256.json'), 'utf8')
    );
    const keys = loadAccessKeys(
      { JWT_SECRET: SECRET, ACCESS_TOKEN_PUBLIC_KEY: vectors.publicKeySpkiDerBase64 },
      NOW
    );
    expect(subjectOfAccessToken(vectors.tokens.valid, keys, NOW)).toBe(vectors.subject);
    expect(subjectOfAccessToken(vectors.tokens.noType, keys, NOW)).toBe(vectors.subject);
    expect(() => subjectOfAccessToken(vectors.tokens.nonIssuer, keys, NOW)).toThrow(
      'Invalid JWT signature'
    );
    expect(() => subjectOfAccessToken(vectors.tokens.refreshKind, keys, NOW)).toThrow(
      'Not an access token'
    );
  });
});
