import { isStateChannelId, stateChannelIdOf, stateScopeOf } from './stateScope';

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const CH = '5d2c8e10-7a3b-4c6d-9e1f-abcdef012345';

describe('stateScopeOf, the one parser of a state record text', () => {
  it('reads each kind and gives the same text back', () => {
    for (const scope of [
      { kind: 'community', workspaceId: WS } as const,
      { kind: 'roles', workspaceId: WS } as const,
      { kind: 'salon', channelId: CH } as const,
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
