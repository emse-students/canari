import { describe, expect, it, vi } from 'vitest';
import { announceConversationRetired, onConversationRetired } from './conversationRetiredEvents';

describe('conversationRetiredEvents', () => {
  it('tells every listener the group, and stops after unsubscribe', () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = onConversationRetired(a);
    const offB = onConversationRetired(b);
    announceConversationRetired('g1', () => undefined);
    expect(a).toHaveBeenCalledWith('g1');
    expect(b).toHaveBeenCalledWith('g1');
    offA();
    announceConversationRetired('g2', () => undefined);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    offB();
  });

  it('a listener that throws is logged and never reaches the next one', () => {
    const log = vi.fn();
    const bad = onConversationRetired(() => {
      throw new Error('boom');
    });
    const good = vi.fn();
    const off = onConversationRetired(good);
    expect(() => announceConversationRetired('group-xyz', log)).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('boom'));
    bad();
    off();
  });
});
