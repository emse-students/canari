import type { StoredGraineSession } from '$lib/db/types';
import { mirrorGraineSeed } from './graineMirror';

const invoke = vi.fn().mockResolvedValue(undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => true }));

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';

function session(channelId: string): StoredGraineSession {
  return {
    workspaceId: WS,
    channelId,
    sessionId: 's-1',
    senderId: 'carol',
    seedB64: 'c2VlZA==',
    firstIndex: 0,
    createdAt: 1,
  };
}

describe('mirrorGraineSeed', () => {
  beforeEach(() => invoke.mockClear());

  it('mirrors an ordinary salon seed', async () => {
    await mirrorGraineSeed(session('5d2c8e10-7a3b-4c6d-9e1f-abcdef012345'), 'alice');
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('never mirrors the seed of a sealed state record: no push is composed from one', async () => {
    await mirrorGraineSeed(session(`state1:community:${WS}`), 'alice');
    expect(invoke).not.toHaveBeenCalled();
  });
});
