import { describe, expect, it, vi } from 'vitest';

class StubMlsService {
  getEpoch(groupId: string) {
    return groupId.length;
  }
}

vi.mock('./mlsServicePlatform', () => ({
  MLS_PLATFORM: 'canari-mls-platform:web',
  MlsService: StubMlsService,
}));
vi.mock('$lib/mls-client/epochDevTools', () => ({ installMlsEpochDevTools: vi.fn() }));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => false }));
vi.mock('$lib/utils/sessionLog', () => ({ appendLog: vi.fn() }));
vi.spyOn(console, 'error').mockImplementation(() => {});

const toast = vi.hoisted(() => ({ showToast: vi.fn(() => 3) }));
const reach = vi.hoisted(() => ({
  connectivity: { isOffline: true, notifyServerReachable: vi.fn() },
}));
const tree = vi.hoisted(() => ({ noteGroupTreeChanged: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => toast);
vi.mock('$lib/stores/connectivity.svelte', () => reach);
vi.mock('$lib/utils/chat/groupTreeMembers', () => tree);

const { createMlsService } = await import('./mlsService');
const { mlsServiceEnvironment, resetMlsServiceEnvironmentForTests } =
  await import('$lib/mls-client/mlsServiceEnvironment');
const { mlsHostServiceOf } = await import('$lib/mls-client/mlsHost/mlsHostIdentity');

/**
 * The ONE constructor hands out the in-page host, never the client itself: the seam the worker's
 * port-backed host takes over (docs/wiki/frontend/mls-shared-worker.md, slice 3).
 */
describe('createMlsService', () => {
  it('returns the in-page host over the platform client', () => {
    const svc = createMlsService();
    const inner = mlsHostServiceOf(svc);
    expect(inner).not.toBe(svc);
    expect(inner).toBeInstanceOf(StubMlsService);
    expect(svc.getEpoch('abc')).toBe(3);
  });

  it("installs the PAGE's service environment before the service exists: the real stores answer", () => {
    resetMlsServiceEnvironmentForTests();
    createMlsService();
    const env = mlsServiceEnvironment();
    expect(env.showToast('hello', 'error', { pinned: true })).toBe(3);
    expect(toast.showToast).toHaveBeenCalledWith('hello', 'error', { pinned: true });
    expect(env.connectivity.isOffline).toBe(true);
    env.groupTreeChanged('g1', 'why');
    expect(tree.noteGroupTreeChanged).toHaveBeenCalledWith('g1', 'why');
  });

  it('accuses a client lacking a required member, and leaves it absent', () => {
    const svc = createMlsService();
    expect(console.error).toHaveBeenCalledWith(
      "[MLS-HOST] the page's MLS client lacks the required member init"
    );
    expect('init' in svc).toBe(false);
    expect(console.error).not.toHaveBeenCalledWith(
      expect.stringContaining('processIncomingMessagesBatch')
    );
  });
});
