import { isStateChannelId, stateChannelIdOf, stateScopeOf } from './stateScope';

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const CH = '5d2c8e10-7a3b-4c6d-9e1f-abcdef012345';
const MEMBER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

describe('stateScopeOf, the one parser of a state record text', () => {
  it('reads each kind and gives the same text back', () => {
    for (const scope of [
      { kind: 'community', workspaceId: WS } as const,
      { kind: 'roles', workspaceId: WS } as const,
      { kind: 'salon', channelId: CH } as const,
      { kind: 'nickname', workspaceId: WS, memberId: MEMBER } as const,
    ]) {
      const text = stateChannelIdOf(scope);
      expect(stateScopeOf(text)).toEqual(scope);
      expect(isStateChannelId(text)).toBe(true);
    }
  });

  it('names a community and its roles by DIFFERENT texts, so one cannot pass for the other', () => {
    expect(stateChannelIdOf({ kind: 'community', workspaceId: WS })).not.toBe(
      stateChannelIdOf({ kind: 'roles', workspaceId: WS })
    );
  });

  it('is case-insensitive on the uuid and normalises it', () => {
    expect(stateScopeOf(`state1:salon:${CH.toUpperCase()}`)).toEqual({
      kind: 'salon',
      channelId: CH,
    });
  });

  it('names a nickname by its community AND its member, and no other kind by four segments', () => {
    const text = `state1:nickname:${WS}:${MEMBER.toUpperCase()}`;
    expect(stateScopeOf(text)).toEqual({ kind: 'nickname', workspaceId: WS, memberId: MEMBER });
    expect(stateChannelIdOf({ kind: 'nickname', workspaceId: WS, memberId: MEMBER })).toBe(
      `state1:nickname:${WS}:${MEMBER}`
    );
    // A nickname text of the wrong length, or an id that is no uuid, names nothing.
    for (const bad of [
      `state1:nickname:${WS}`,
      `state1:nickname:${MEMBER}`,
      `state1:nickname:${WS}:${MEMBER}:extra`,
      `state1:nickname:${WS}:not-a-uuid`,
      `state1:nickname:not-a-uuid:${MEMBER}`,
      `state1:salon:${WS}:${MEMBER}`,
      `state1:community:${WS}:${MEMBER}`,
      `state1:roles:${WS}:${MEMBER}`,
    ]) {
      expect(stateScopeOf(bad), bad).toBeNull();
    }
  });

  it('answers null for an ordinary salon id, with or without the conversation prefix', () => {
    expect(stateScopeOf(CH)).toBeNull();
    expect(stateScopeOf(`channel_${CH}`)).toBeNull();
    expect(isStateChannelId('chan-1')).toBe(false);
  });

  it('answers null for a malformed state text, which then falls to the ordinary path', () => {
    for (const bad of [
      'state1:',
      'state1:salon',
      `state1:other:${WS}`,
      `state1:salon:not-a-uuid`,
      `state1:salon:${CH}:extra`,
      `state2:salon:${CH}`,
      `channel_state1:salon:${CH}`,
      '',
    ]) {
      expect(stateScopeOf(bad), bad).toBeNull();
    }
  });
});
