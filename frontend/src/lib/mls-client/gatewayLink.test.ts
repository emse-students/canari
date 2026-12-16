import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

import { onGatewayOpen, publishGatewayOpen } from './gatewayLink';

describe('gatewayLink', () => {
  it('tells every listener, survives a throwing one, and stops after unsubscribe', () => {
    const a = vi.fn(() => {
      throw new Error('boom');
    });
    const b = vi.fn();
    const offA = onGatewayOpen(a);
    const offB = onGatewayOpen(b);
    publishGatewayOpen();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    offA();
    offB();
    publishGatewayOpen();
    expect(b).toHaveBeenCalledTimes(1);
  });
});
