import { describe, expect, it } from 'vitest';
import { decodeInviteLinkGrant } from '$lib/crypto/graineAdmission';
import {
  COMMUNITY_INVITE_NAME_WRITER_ENABLED,
  communityInviteFragment,
  readCommunityInviteFragment,
} from './communityInviteName';

// A base64url string, the shape of a grant (the codec itself is pinned by graineAdmission tests).
const GRANT = 'Zm9vYmFyX2Jhei1RWA';

describe('communityInviteFragment', () => {
  it('ships OFF: no build ignorant of the named form is handed a link it would join without a past', () => {
    expect(COMMUNITY_INVITE_NAME_WRITER_ENABLED).toBe(false);
    expect(communityInviteFragment(GRANT, 'Le BDE')).toBe(GRANT);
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
    expect(() => decodeInviteLinkGrant(`${GRANT}&name=x`)).toThrow();
  });
});
