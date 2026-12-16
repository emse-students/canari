// @vitest-environment happy-dom
import { handleWelcomeRequest, logSwallowed } from './actions';
import { createMlsServiceStub } from '$lib/mls-client/test/fixtures/mlsServiceStub';

vi.mock('$lib/utils/hex', () => ({
  saveMlsState: vi.fn().mockResolvedValue(undefined),
}));

describe('logSwallowed', () => {
  it('turns a rejection into one line naming what was lost', async () => {
    const log = vi.fn();
    await Promise.reject(new Error('boom')).catch(logSwallowed(log, '[X] thing'));
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('[X] thing');
    expect(log.mock.calls[0][0]).toContain('boom');
  });
});

describe('handleWelcomeRequest - a failed meta read', () => {
  it('reaches the entrance as a failure and is never logged as "not found"', async () => {
    const log = vi.fn();
    const mlsService = createMlsServiceStub({
      getGroupMeta: vi.fn().mockRejectedValue(new Error('network down')),
    });
    await expect(
      handleWelcomeRequest({
        mlsService,
        userId: 'me',
        deviceKeyB64: 'pin',
        conversations: new Map(),
        log,
        requesterUserId: 'other',
        requesterDeviceId: 'dev-1',
        groupId: 'g-meta-fail',
      })
    ).rejects.toThrow('network down');
    expect(log.mock.calls.some((c) => String(c[0]).includes('not found'))).toBe(false);
    expect(mlsService.addMember).not.toHaveBeenCalled();
  });
});
