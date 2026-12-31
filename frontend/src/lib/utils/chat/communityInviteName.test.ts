import { describe, expect, it } from 'vitest';
import { decodeInviteLinkGrant, encodeInviteLinkGrant } from '$lib/crypto/graineAdmission';
import {
  COMMUNITY_INVITE_NAME_WRITER_ENABLED,
  communityInviteFragment,
  readCommunityInviteFragment,
} from './communityInviteName';

// A REAL grant, as a link carries it (the codec is the one every build reads the fragment with).
const GRANT = encodeInviteLinkGrant({
  workspaceId: 'ws-1',
  signer: { userId: 'user-1', deviceId: 'device-1' },
  place: { keyGroupId: 'kg-1', epoch: 3 },
  issuedAt: 1_000,
  expiresAt: 2_000,
  linkPublicKey: new Uint8Array(32).fill(1),
  linkSignature: new Uint8Array(64).fill(2),
  linkSecret: new Uint8Array(32).fill(3),
});

describe('communityInviteFragment', () => {
  it('is ON by default since the 1.12.4 floor: every supported build reads the named form', () => {
    expect(COMMUNITY_INVITE_NAME_WRITER_ENABLED).toBe(true);
    expect(communityInviteFragment(GRANT, 'Le BDE')).toBe(`g=${GRANT}&name=Le+BDE`);
  });

  it('still writes the bare grant when the writer is passed off', () => {
    expect(communityInviteFragment(GRANT, 'Le BDE', false)).toBe(GRANT);
  });

  it('writes the named form when the writer is on and a name is held', () => {
    const fragment = communityInviteFragment(GRANT, 'Le BDE & co', true);
    expect(fragment).toBe(`g=${GRANT}&name=Le+BDE+%26+co`);
    expect(readCommunityInviteFragment(fragment)).toEqual({ grant: GRANT, name: 'Le BDE & co' });
  });

  it('writes the bare grant for a blank name even with the writer on', () => {
    expect(communityInviteFragment(GRANT, '   ', true)).toBe(GRANT);
    expect(communityInviteFragment(GRANT, null, true)).toBe(GRANT);
  });

  it('a bare grant can never be mistaken for the named form: base64url has no "="', () => {
    expect(GRANT.includes('=')).toBe(false);
    expect(readCommunityInviteFragment(`#${GRANT}`)).toEqual({ grant: GRANT, name: null });
  });
});

describe('readCommunityInviteFragment', () => {
  it('hands back the whole legacy fragment as the grant, with no name', () => {
    expect(readCommunityInviteFragment(GRANT)).toEqual({ grant: GRANT, name: null });
    expect(readCommunityInviteFragment('')).toEqual({ grant: '', name: null });
  });

  it('strips what a forged name must not hold and caps it', () => {
    const forged = `g=${GRANT}&name=${encodeURIComponent('Ev\u202Eil\u200B')}`;
    expect(readCommunityInviteFragment(forged).name).toBe('Evil');
    const long = `g=${GRANT}&name=${'a'.repeat(300)}`;
    expect(readCommunityInviteFragment(long).name).toHaveLength(100);
  });

  it('a named form with no name or no grant degrades without throwing', () => {
    expect(readCommunityInviteFragment(`g=${GRANT}&name=`)).toEqual({ grant: GRANT, name: null });
    expect(readCommunityInviteFragment('name=Only')).toEqual({ grant: '', name: 'Only' });
  });

  it('documents why the named form is a query: a legacy reader rejects an appended name', () => {
    // Every build up to 1.12.1 reads the whole fragment as the grant: appending would lose the past.
    expect(decodeInviteLinkGrant(GRANT).workspaceId).toBe('ws-1');
    expect(() => decodeInviteLinkGrant(`${GRANT}&name=x`)).toThrow();
    // The named form's grant, once split out, is the same grant a legacy build would have read.
    const named = readCommunityInviteFragment(communityInviteFragment(GRANT, 'X', true));
    expect(decodeInviteLinkGrant(named.grant)).toEqual(decodeInviteLinkGrant(GRANT));
  });
});
