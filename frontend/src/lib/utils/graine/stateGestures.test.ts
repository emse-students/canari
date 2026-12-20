import { sealRoleLabelsState, sealSalonState, sealCommunityState } from './stateGestures';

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
});
