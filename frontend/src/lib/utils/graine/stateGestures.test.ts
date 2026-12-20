import { sealRoleLabelsState, sealSalonState } from './stateGestures';

const write = vi.fn(async () => 'confirmed');
vi.mock('./stateWriter', () => ({ writeStateRecord: (...a: unknown[]) => write(...(a as [])) }));

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';

describe('the state gestures', () => {
  beforeEach(() => write.mockClear());

  it('seals every custom role label and leaves out a role with none', () => {
    sealRoleLabelsState(WS, { r1: 'Bureau', r2: null, r3: '', r4: undefined });
    expect(write).toHaveBeenCalledWith({
      workspaceId: WS,
      scope: { kind: 'roles', workspaceId: WS },
      content: { kind: 'roles', labels: { r1: 'Bureau' } },
    });
  });

  it('seals a salon name under the salon scope', () => {
    sealSalonState(WS, 'c1', 'general');
    expect(write).toHaveBeenCalledWith({
      workspaceId: WS,
      scope: { kind: 'salon', channelId: 'c1' },
      content: { kind: 'salon', name: 'general' },
    });
  });
});
