import { webCryptoEngine, ed25519PublicKeyOf } from '$lib/crypto/graineV2.testEngine';
import { newGraineSeed, newGraineSessionId } from '$lib/crypto/graine';
import {
  checkStateBody,
  openStateRecord,
  sealStateRecord,
  StateRecordFormatError,
  stateRecordAuthorMatches,
  type StateRecordBody,
} from './stateRecord';
import { stateChannelIdOf, type StateScope } from './stateScope';

const WS_A = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const WS_B = '7e1d3f20-2b4c-4a6d-8e9f-00aa11bb22cc';
const CH_A = '5d2c8e10-7a3b-4c6d-9e1f-abcdef012345';
const CH_B = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

const community = (workspaceId: string): StateScope => ({ kind: 'community', workspaceId });
const roles = (workspaceId: string): StateScope => ({ kind: 'roles', workspaceId });
const salon = (channelId: string): StateScope => ({ kind: 'salon', channelId });
const nickname = (workspaceId: string, memberId: string): StateScope => ({
  kind: 'nickname',
  workspaceId,
  memberId,
});

const COMMUNITY_BODY: StateRecordBody = {
  content: { kind: 'community', name: 'BDE', slug: 'bde' },
  origin: 'authored',
  basedOnPlainRev: 3,
};
const ROLES_BODY: StateRecordBody = {
  content: { kind: 'roles', labels: { r1: 'Bureau' } },
  origin: 'authored',
  basedOnPlainRev: 0,
};

async function write(scope: StateScope, body: StateRecordBody, counter = 1, minter = 'carol') {
  const seed = newGraineSeed();
  const sessionId = newGraineSessionId();
  const { secret, publicKey } = await webCryptoEngine.newSessionKeyPair();
  const sealed = await sealStateRecord({
    scope,
    counter,
    body,
    seed,
    sessionId,
    minterUserId: minter,
    sessionSecret: secret,
    engine: webCryptoEngine,
  });
  return {
    sealed,
    open: (over: Partial<Parameters<typeof openStateRecord>[0]> = {}) =>
      openStateRecord({
        scope,
        counter,
        sessionId,
        minterUserId: minter,
        seed,
        signingPublicKey: publicKey,
        sealed,
        engine: webCryptoEngine,
        ...over,
      }),
    sessionId,
  };
}

describe('a sealed state record', () => {
  it('opens to exactly what was sealed', async () => {
    const w = await write(community(WS_A), COMMUNITY_BODY);
    await expect(w.open()).resolves.toEqual(COMMUNITY_BODY);
    const r = await write(roles(WS_A), ROLES_BODY);
    await expect(r.open()).resolves.toEqual(ROLES_BODY);
  });

  it('the text of the record is bound: roles and community of ONE community do not swap', async () => {
    // Same community id, same seed, same session: only the kind differs. MUTATION: dropping the
    // kind from the header (one text for both) makes this open and fail the test.
    const w = await write(roles(WS_A), ROLES_BODY);
    await expect(w.open({ scope: community(WS_A) })).rejects.toThrow();
  });

  it('the community is bound: community A does not open as community B', async () => {
    const w = await write(community(WS_A), COMMUNITY_BODY);
    await expect(w.open({ scope: community(WS_B) })).rejects.toThrow();
  });

  it('the salon is bound: salon A does not open as salon B, nor as a community', async () => {
    const w = await write(salon(CH_A), {
      content: { kind: 'salon', name: 'general' },
      origin: 'authored',
      basedOnPlainRev: 1,
    });
    await expect(w.open({ scope: salon(CH_B) })).rejects.toThrow();
    await expect(w.open({ scope: community(CH_A) })).rejects.toThrow();
  });

  it('a nickname is bound to its community AND its member, and is a different text from every other kind', async () => {
    const body: StateRecordBody = {
      content: { kind: 'nickname', nickname: 'Capitaine' },
      origin: 'authored',
      basedOnPlainRev: 2,
    };
    const w = await write(nickname(WS_A, CH_A), body);
    await expect(w.open()).resolves.toEqual(body);
    // Another member of the same community, the same member of another community, and the kinds
    // that share the community id: none opens it. MUTATION: leaving the member out of the header
    // text makes the first one open.
    await expect(w.open({ scope: nickname(WS_A, CH_B) })).rejects.toThrow();
    await expect(w.open({ scope: nickname(WS_B, CH_A) })).rejects.toThrow();
    await expect(w.open({ scope: community(WS_A) })).rejects.toThrow();
    await expect(w.open({ scope: salon(CH_A) })).rejects.toThrow();
    expect(stateChannelIdOf(nickname(WS_A, CH_A))).toBe(`state1:nickname:${WS_A}:${CH_A}`);
  });

  it('a nickname record holds a reset (null) or a normalized non-empty nickname, nothing else', async () => {
    const scope = nickname(WS_A, CH_A);
    const body = (nick: unknown): unknown => ({
      content: { kind: 'nickname', nickname: nick },
      origin: 'authored',
      basedOnPlainRev: 0,
    });
    expect(() => checkStateBody(scope, body(null))).not.toThrow();
    expect(() => checkStateBody(scope, body('Capitaine'))).not.toThrow();
    for (const bad of [
      '', // an empty nickname is a reset, never a value
      '  padded ', // not the normalized form
      'zero\u200Bwidth', // a format character dropped by the rule
      'x'.repeat(101), // past 100 code points
      3,
      undefined,
    ]) {
      expect(() => checkStateBody(scope, body(bad)), String(bad)).toThrow(StateRecordFormatError);
    }
    // A nickname body does not fit a salon scope and the reverse.
    expect(() => checkStateBody(salon(CH_A), body('x'))).toThrow(StateRecordFormatError);
    await expect(
      write(scope, {
        content: { kind: 'salon', name: 'x' },
        origin: 'authored',
        basedOnPlainRev: 0,
      })
    ).rejects.toThrow(StateRecordFormatError);
  });

  it('the counter, the session and the minter are bound', async () => {
    const w = await write(community(WS_A), COMMUNITY_BODY, 4);
    await expect(w.open({ counter: 5 })).rejects.toThrow();
    await expect(w.open({ sessionId: newGraineSessionId() })).rejects.toThrow();
    await expect(w.open({ minterUserId: 'mallory' })).rejects.toThrow();
  });

  it('a blob signed by another session key is refused', async () => {
    const w = await write(community(WS_A), COMMUNITY_BODY);
    const other = await ed25519PublicKeyOf(new Uint8Array(32).fill(1));
    await expect(w.open({ signingPublicKey: other })).rejects.toThrow();
  });

  it('refuses to seal a body whose content is another kind, or malformed', async () => {
    await expect(write(community(WS_A), ROLES_BODY)).rejects.toThrow(StateRecordFormatError);
    expect(() =>
      checkStateBody(roles(WS_A), { ...ROLES_BODY, content: { kind: 'roles', labels: { r1: 3 } } })
    ).toThrow(StateRecordFormatError);
    expect(() => checkStateBody(community(WS_A), { ...COMMUNITY_BODY, origin: 'forged' })).toThrow(
      StateRecordFormatError
    );
    expect(() =>
      checkStateBody(community(WS_A), { ...COMMUNITY_BODY, basedOnPlainRev: -1 })
    ).toThrow(StateRecordFormatError);
  });

  it('counters outside 1..2^32-1 are refused', async () => {
    await expect(write(community(WS_A), COMMUNITY_BODY, 0)).rejects.toThrow(StateRecordFormatError);
    await expect(write(community(WS_A), COMMUNITY_BODY, 2 ** 32)).rejects.toThrow(
      StateRecordFormatError
    );
  });

  it('uses the reserved text as the header channel id', () => {
    expect(stateChannelIdOf(roles(WS_A))).toBe(`state1:roles:${WS_A}`);
  });
});

describe('stateRecordAuthorMatches, the author check', () => {
  it('compares the row minter with the endorsed sender and takes no role', () => {
    expect(stateRecordAuthorMatches('carol', 'carol')).toBe(true);
    expect(stateRecordAuthorMatches('Carol', 'carol')).toBe(true);
    expect(stateRecordAuthorMatches('mallory', 'carol')).toBe(false);
    expect(stateRecordAuthorMatches('', '')).toBe(false);
  });
});
