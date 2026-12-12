import { describe, expect, it, vi } from 'vitest';
import { announceGroupEvicted, onGroupEvicted } from './groupEvictionEvents';

describe('groupEvictionEvents', () => {
  it('tells every listener the group and the evidence, and stops after unsubscribe', () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = onGroupEvicted(a);
    const offB = onGroupEvicted(b);
    announceGroupEvicted('g1', 'system-event', () => undefined);
    expect(a).toHaveBeenCalledWith('g1', 'system-event');
    expect(b).toHaveBeenCalledWith('g1', 'system-event');
    offA();
    announceGroupEvicted('g2', 'remove-commit', () => undefined);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    offB();
  });

  it('a listener that throws is logged and never reaches the next one', () => {
    const log = vi.fn();
    const bad = onGroupEvicted(() => {
      throw new Error('boom');
    });
    const good = vi.fn();
    const off = onGroupEvicted(good);
    expect(() => announceGroupEvicted('group-xyz', 'inbound-frame', log)).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('boom'));
    bad();
    off();
  });
});
