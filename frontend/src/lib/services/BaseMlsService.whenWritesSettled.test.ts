/**
 * `whenWritesSettled` is the wait the browser-wide worker takes between draining its calls and
 * `destroy()`. Its proof is a FENCE (no pull may start once it ran) followed by a re-read of the pull
 * and the scheduler until neither moves; no clock decides it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseMlsService } from './BaseMlsService';

abstract class Harness extends BaseMlsService {
  protected override pausePlatformSocket(): void {}
}

const makeService = (): BaseMlsService =>
  new (Harness as unknown as new (platform: 'web' | 'tauri') => BaseMlsService)('web');

interface Inner {
  pendingPullInFlight: Promise<void> | null;
  owedPull: { done: { promise: Promise<void> } } | null;
  messageCallback: unknown;
  owePull(groups: string[]): Promise<void>;
  issueOwedPull(trigger: string): void;
  fetchPendingMessages(): Promise<void>;
  processQueue(): Promise<void>;
  enqueueMessage(msg: unknown, channel: 'live'): void;
}
const inner = (svc: BaseMlsService) => svc as unknown as Inner;

/** One macrotask from a MessageChannel delivery, no clock involved. */
const turn = (): Promise<void> =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });

describe('BaseMlsService.whenWritesSettled', () => {
  let svc: BaseMlsService;
  let pull: ReturnType<typeof vi.fn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
    svc = makeService();
    pull = vi.fn().mockResolvedValue([]);
    Object.assign(svc, {
      userId: 'user-a',
      deviceId: 'dev-a',
      isWsOpen: () => true,
      delivery: {
        ackMessages: vi.fn().mockResolvedValue(undefined),
        pullPendingMessagesJson: pull,
      },
    });
    inner(svc).messageCallback = vi.fn();
  });

  it('waits for the pull in flight, then for the scheduler, in that order', async () => {
    const order: string[] = [];
    let landPull!: () => void;
    inner(svc).pendingPullInFlight = new Promise<void>((resolve) => (landPull = resolve)).then(
      () => {
        inner(svc).pendingPullInFlight = null;
      }
    );
    let finishDrain!: () => void;
    Object.assign(svc, {
      messageScheduler: {
        draining: false,
        isIdle: () => true,
        getPendingCount: () => 0,
        waitUntilIdle: () =>
          new Promise<void>((resolve) => {
            order.push('scheduler asked');
            finishDrain = resolve;
          }),
      },
    });
    const done = svc.whenWritesSettled().then(() => order.push('settled'));
    await turn();
    expect(order).toEqual([]);
    landPull();
    await turn();
    expect(order).toEqual(['scheduler asked']);
    finishDrain();
    await done;
    expect(order).toEqual(['scheduler asked', 'settled']);
  });

  it('reads again when a pull appeared while the scheduler drained, and ends when neither moves', async () => {
    let calls = 0;
    let landSecond!: () => void;
    Object.assign(svc, {
      messageScheduler: {
        draining: false,
        isIdle: () => true,
        getPendingCount: () => 0,
        waitUntilIdle: async () => {
          calls += 1;
          if (calls === 1) {
            inner(svc).pendingPullInFlight = new Promise<void>((resolve) => {
              landSecond = () => {
                inner(svc).pendingPullInFlight = null;
                resolve();
              };
            });
          }
        },
      },
    });
    let settled = false;
    const done = svc.whenWritesSettled().then(() => (settled = true));
    await turn();
    expect(settled).toBe(false);
    landSecond();
    await done;
    expect(calls).toBe(2);
  });

  it('refuses a pull asked after it ran, and settles an owed pull issued by a drain end instead of running it', async () => {
    Object.assign(svc, {
      messageScheduler: {
        draining: false,
        isIdle: () => true,
        getPendingCount: () => 0,
        hasQueuedFrom: () => false,
        waitUntilIdle: async () => undefined,
      },
    });
    // A pull is owed (asked while another was running); the drain's end would issue it.
    const owed = inner(svc).owePull([]);
    await svc.whenWritesSettled();
    inner(svc).issueOwedPull('drain end');
    await owed;
    expect(pull).not.toHaveBeenCalled();
    expect(inner(svc).owedPull).toBeNull();
    await inner(svc).fetchPendingMessages();
    expect(pull).not.toHaveBeenCalled();
  });

  it('reads again when a frame was queued between the idle signal and the check (not draining yet)', async () => {
    let calls = 0;
    Object.assign(svc, {
      messageScheduler: {
        draining: false,
        // First read: idle was signalled but a frame is already queued, nothing draining it yet.
        isIdle: () => calls >= 2,
        getPendingCount: () => 1,
        waitUntilIdle: async () => {
          calls += 1;
        },
      },
    });
    await svc.whenWritesSettled();
    expect(calls).toBe(2);
  });

  it('answers at error and returns when no message handler exists, instead of hanging', async () => {
    inner(svc).messageCallback = undefined;
    Object.assign(svc, {
      messageScheduler: {
        draining: false,
        isIdle: () => true,
        getPendingCount: () => 3,
        waitUntilIdle: () => new Promise<void>(() => undefined),
      },
    });
    await svc.whenWritesSettled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('no messageCallback'));
  });

  it('survives a pull that failed and still waits for the scheduler', async () => {
    // The real service clears the slot when the pull ends, failed or not.
    inner(svc).pendingPullInFlight = Promise.reject(new Error('pull failed')).finally(() => {
      inner(svc).pendingPullInFlight = null;
    });
    inner(svc).pendingPullInFlight?.catch(() => {});
    const waitUntilIdle = vi.fn().mockResolvedValue(undefined);
    Object.assign(svc, {
      messageScheduler: {
        draining: false,
        isIdle: () => true,
        getPendingCount: () => 0,
        waitUntilIdle,
      },
    });
    await svc.whenWritesSettled();
    expect(waitUntilIdle).toHaveBeenCalled();
  });
});

describe('BaseMlsService pull landing on a client let go of', () => {
  const landPage = async (letGo: (svc: BaseMlsService) => void) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const svc = makeService();
    const callback = vi.fn();
    let onPage!: (rows: unknown[]) => void;
    let finish!: () => void;
    Object.assign(svc, {
      userId: 'user-a',
      deviceId: 'dev-a',
      isWsOpen: () => true,
      delivery: {
        ackMessages: vi.fn().mockResolvedValue(undefined),
        pullPendingMessagesJson: (opts: { onPage: (rows: unknown[]) => void }) =>
          new Promise<void>((resolve) => {
            onPage = opts.onPage;
            finish = resolve;
          }),
      },
    });
    inner(svc).messageCallback = callback;
    const pulled = inner(svc).fetchPendingMessages();
    await turn();
    letGo(svc);
    onPage([{ id: 'row-1', proto: 'AQID', groupId: 'g1', senderId: 'u2' }]);
    finish();
    await pulled;
    await turn();
    return { svc, callback, debug, error };
  };

  it('drops the page before the queue after destroy, with a debug line and no error', async () => {
    const { svc, callback, debug, error } = await landPage((s) => s.destroy());
    expect(callback).not.toHaveBeenCalled();
    expect(
      (
        svc as unknown as { messageScheduler: { getPendingCount(): number } }
      ).messageScheduler.getPendingCount()
    ).toBe(0);
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('dropped before the queue'));
    expect(error).not.toHaveBeenCalled();
  });

  it('drops the page before the queue once the writes wait fenced the pulls', async () => {
    const { callback, debug, error } = await landPage((s) => void s.whenWritesSettled());
    expect(callback).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('fenced client'));
    expect(error).not.toHaveBeenCalled();
  });
});

describe('BaseMlsService.processQueue on a destroyed client', () => {
  it('drains nothing and says so at error', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const svc = makeService();
    const callback = vi.fn();
    inner(svc).messageCallback = callback;
    svc.destroy();
    await inner(svc).processQueue();
    expect(callback).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('DESTROYED client'));
  });
});
