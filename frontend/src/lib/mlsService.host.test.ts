import { describe, expect, it, vi } from 'vitest';

class StubMlsService {
  constructor(readonly environment: unknown) {}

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

const { createMlsService } = await import('./mlsService');
const { pageServiceEnvironment } = await import('$lib/mls-client/pageServiceEnvironment');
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

  it("hands the service the PAGE's environment at construction, never a global", () => {
    const svc = createMlsService();
    expect((mlsHostServiceOf(svc) as StubMlsService).environment).toBe(pageServiceEnvironment);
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
