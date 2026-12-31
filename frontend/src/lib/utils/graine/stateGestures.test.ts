import {
  sealRoleLabelsState,
  sealSalonState,
  sealCommunityState,
  sealNicknameState,
} from './stateGestures';

const write = vi.fn(async () => 'confirmed');
vi.mock('./stateWriter', () => ({ writeStateRecord: (...a: unknown[]) => write(...(a as [])) }));

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';

describe('the state gestures', () => {
  beforeEach(() => write.mockClear());

  it('seals the labels and the revision the label write answered with', () => {
    sealRoleLabelsState(WS, { r1: 'Bureau' }, 7);
    expect(write).toHaveBeenCalledWith({
      workspaceId: WS,
      scope: { kind: 'roles', workspaceId: WS },
      content: { kind: 'roles', labels: { r1: 'Bureau' } },
      basedOnPlainRev: 7,
    });
  });

  it('seals a salon name under the salon scope at the revision given (0 for a creation)', () => {
    sealSalonState(WS, 'c1', 'general', 3);
    expect(write).toHaveBeenCalledWith({
      workspaceId: WS,
      scope: { kind: 'salon', channelId: 'c1' },
      content: { kind: 'salon', name: 'general' },
      basedOnPlainRev: 3,
    });
  });

  it('seals a community creation at revision 0', () => {
    sealCommunityState(WS, 'BDE', 'bde');
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ basedOnPlainRev: 0 }));
  });

  it('seals a nickname at the revision and member the plaintext write answered with', () => {
    const MEMBER = '7c1d2e3f-0a1b-4c5d-8e9f-0123456789ab';
    sealNicknameState(WS, MEMBER.toUpperCase(), 'Cap', 5);
    sealNicknameState(WS, MEMBER, null, 6);
    expect(write).toHaveBeenNthCalledWith(1, {
      workspaceId: WS,
      scope: { kind: 'nickname', workspaceId: WS, memberId: MEMBER },
      content: { kind: 'nickname', nickname: 'Cap' },
      basedOnPlainRev: 5,
    });
    expect(write).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ content: { kind: 'nickname', nickname: null } })
    );
  });

  it('seals nothing from an answer that names no member or no revision (never a guessed 0)', () => {
    sealNicknameState(WS, undefined, 'Cap', 5);
    sealNicknameState(WS, '7c1d2e3f-0a1b-4c5d-8e9f-0123456789ab', 'Cap', undefined);
    expect(write).not.toHaveBeenCalled();
  });
});
