vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

import {
  keyPackageWaitFields,
  publishedKeyPackageAnswer,
} from './BaseMlsService.keyPackageFixture';

/**
 * A device MINTED in this process whose FIRST KeyPackage round is running does not ask the server
 * whether the package exists: it cannot yet, so the GET could only answer 404. The read is made when
 * the round settles. A RETURNING device (`stateWasExpected`) always reads: its package may already be
 * published, whatever its boot round does.
 */
function makeCtx(stateWasExpected = false) {
  const fetchDeviceKeyPackage = vi.fn().mockResolvedValue(publishedKeyPackageAnswer());
  const ctx = {
    ...keyPackageWaitFields(),
    userId: 'u',
    deviceId: 'd',
    stateWasExpected,
    delivery: { fetchDeviceKeyPackage },
  };
  return { ctx, fetchDeviceKeyPackage };
}

const wait = (ctx: ReturnType<typeof makeCtx>['ctx']) =>
  (ctx.awaitOwnKeyPackagePublished as (short: string) => Promise<string>).call(ctx, 'abcd1234');

describe('awaitOwnKeyPackagePublished while the first publication runs', () => {
  it('a device minted in this process does not read the server before that round settles, then reads once', async () => {
    const { ctx, fetchDeviceKeyPackage } = makeCtx();
    ctx.keyPackageRoundsActive = 1;
    const pending = wait(ctx);
    await Promise.resolve();
    expect(fetchDeviceKeyPackage).not.toHaveBeenCalled();

    ctx.keyPackageRoundsActive = 0;
    ctx.keyPackageRoundsSettled = 1;
    ctx.keyPackageRoundWaiters.splice(0).forEach((resolve) => resolve(false));
    await expect(pending).resolves.toBe('published');
    expect(fetchDeviceKeyPackage).toHaveBeenCalledTimes(1);
  });

  it('a RETURNING device reads at once while its boot round runs, and is answered published', async () => {
    const { ctx, fetchDeviceKeyPackage } = makeCtx(true);
    ctx.keyPackageRoundsActive = 1;

    await expect(wait(ctx)).resolves.toBe('published');
    expect(fetchDeviceKeyPackage).toHaveBeenCalledTimes(1);
  });

  it('a device minted in this process never reads before its first round has settled, even when none has started', async () => {
    const { ctx, fetchDeviceKeyPackage } = makeCtx();
    const generateKeyPackage = vi.fn().mockImplementation(async () => {
      ctx.keyPackageRoundsSettled = 1;
    });
    Object.assign(ctx, { generateKeyPackage });
    await expect(wait(ctx)).resolves.toBe('published');
    expect(generateKeyPackage).toHaveBeenCalledTimes(1);
    // The single read is the one after the round it started, never the 404 before it.
    expect(fetchDeviceKeyPackage).toHaveBeenCalledTimes(1);
  });

  it('a device minted in this process whose own first round FAILS is released with that refusal, unread', async () => {
    const { ctx, fetchDeviceKeyPackage } = makeCtx();
    const generateKeyPackage = vi.fn().mockRejectedValue(new Error('register-device 502'));
    Object.assign(ctx, { generateKeyPackage });
    await expect(wait(ctx)).resolves.toBe('round_failed');
    expect(generateKeyPackage).toHaveBeenCalledTimes(1);
    expect(fetchDeviceKeyPackage).not.toHaveBeenCalled();
  });

  it('a RETURNING device still reads at once when no round runs', async () => {
    const { ctx, fetchDeviceKeyPackage } = makeCtx(true);
    await expect(wait(ctx)).resolves.toBe('published');
    expect(fetchDeviceKeyPackage).toHaveBeenCalledTimes(1);
  });

  it('a device whose interrupted ENROLMENT was resumed reads at once: its first round may have published before the reload', async () => {
    // Same id as the interrupted run, so `stateWasExpected` is false yet the package may be on the
    // server already: `!this.enrolmentResumed` is what keeps it out of the never-published skip.
    const { ctx, fetchDeviceKeyPackage } = makeCtx();
    const generateKeyPackage = vi.fn();
    Object.assign(ctx, { enrolmentResumed: true, generateKeyPackage });
    await expect(wait(ctx)).resolves.toBe('published');
    expect(fetchDeviceKeyPackage).toHaveBeenCalledTimes(1);
    expect(generateKeyPackage).not.toHaveBeenCalled();
  });

  // A READ, NEVER A CLAIM: a claim spent one of this device's own one-time packages per join
  // attempt, and a device retrying unjoinable groups drained its pool (production 2026-11-06).
  it('reads its own publication with a peek, which claims no package', async () => {
    const { ctx, fetchDeviceKeyPackage } = makeCtx(true);
    await wait(ctx);
    expect(fetchDeviceKeyPackage).toHaveBeenCalledWith('u', 'd', { peek: true });
  });
});

// ONE READ PER SETTLED ROUND, NOT ONE PER GROUP (measured about 131 peeks per connection): the
// server's statement holds until a round - the only thing that purges and republishes - settles.
describe('awaitOwnKeyPackagePublished remembers a published answer until a round settles', () => {
  it('reads once for a burst of joins, then again only after a round settled', async () => {
    const { ctx, fetchDeviceKeyPackage } = makeCtx(true);
    for (let i = 0; i < 5; i++) await expect(wait(ctx)).resolves.toBe('published');
    expect(fetchDeviceKeyPackage).toHaveBeenCalledTimes(1);

    ctx.keyPackageRoundsSettled = 1;
    await expect(wait(ctx)).resolves.toBe('published');
    await expect(wait(ctx)).resolves.toBe('published');
    expect(fetchDeviceKeyPackage).toHaveBeenCalledTimes(2);
  });

  it('never answers from the memo while a round runs: it may be mid-purge', async () => {
    const { ctx, fetchDeviceKeyPackage } = makeCtx(true);
    await wait(ctx);
    ctx.keyPackageRoundsActive = 1;
    await expect(wait(ctx)).resolves.toBe('published');
    expect(fetchDeviceKeyPackage).toHaveBeenCalledTimes(2);
    // ...and an answer that overlapped a running round is not remembered.
    ctx.keyPackageRoundsActive = 0;
    await wait(ctx);
    expect(fetchDeviceKeyPackage).toHaveBeenCalledTimes(3);
  });

  it('remembers nothing for an answer that is not published', async () => {
    const { ctx, fetchDeviceKeyPackage } = makeCtx(true);
    fetchDeviceKeyPackage.mockResolvedValue({ kind: 'none', reason: 'unregistered' });
    Object.assign(ctx, { generateKeyPackage: vi.fn(async () => {}) });
    await wait(ctx).catch(() => undefined);
    expect(ctx.ownPublishedAtSettle).toBeNull();
  });
});
