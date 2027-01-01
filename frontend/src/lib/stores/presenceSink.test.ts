import { describe, expect, it, vi } from 'vitest';

describe('presenceSink', () => {
  it('drops a push frame without a registered store, and detaches nothing', async () => {
    vi.resetModules();
    const { presenceSink, detachPresencePush } = await import('./presenceSink');
    expect(presenceSink()).toBeNull();
    expect(() => detachPresencePush('no store')).not.toThrow();
  });

  it('hands frames to the registered store', async () => {
    vi.resetModules();
    const sink = await import('./presenceSink');
    const detach = vi.fn();
    sink.registerPresenceSink({
      attach: vi.fn(),
      detach,
      applySnapshot: vi.fn(),
      applyEdge: vi.fn(),
      applyOwnSnapshot: vi.fn(),
      applyOwnEdge: vi.fn(),
    });
    sink.detachPresencePush('socket went');
    expect(detach).toHaveBeenCalledWith('socket went');
  });
});
