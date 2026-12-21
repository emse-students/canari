// @vitest-environment happy-dom
/**
 * A reading held for a server time belongs to the account that took it: a switch or a sign-out
 * releases it under THAT account, never the current session's, and takes its wake-up with it.
 */
import { createHeldReadController } from './heldReadController';
import { noteServerTime, readHeldForServerTime, resetServerClockForTests } from './serverClock';

beforeEach(() => {
  localStorage.clear();
  resetServerClockForTests();
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('heldReadController', () => {
  it('a hold taken as A and left after a switch to B is released under A', () => {
    const wake = vi.fn();
    const c = createHeldReadController(wake);
    c.hold('alice', 'g-1');
    expect(readHeldForServerTime('alice', 'g-1')).toBe(true);

    c.follow('bob', 'g-1'); // the account switched, the selection did not
    expect(readHeldForServerTime('alice', 'g-1')).toBe(false);
    expect(c.isHolding()).toBe(false);

    // A signs back in: the restore must not find a stale hold, and A's old wake-up is gone.
    noteServerTime('alice', 1_000);
    expect(wake).not.toHaveBeenCalled();
  });

  it('a sign-out (no account, nothing selected) releases the hold', () => {
    const c = createHeldReadController(vi.fn());
    c.hold('alice', 'g-1');
    c.follow('', null);
    expect(readHeldForServerTime('alice', 'g-1')).toBe(false);
  });

  it('leaving the conversation releases it and cancels the wake-up', () => {
    const wake = vi.fn();
    const c = createHeldReadController(wake);
    c.hold('alice', 'g-1');
    c.follow('alice', 'g-2');
    expect(readHeldForServerTime('alice', 'g-1')).toBe(false);
    noteServerTime('alice', 1_000);
    expect(wake).not.toHaveBeenCalled();
  });

  it('staying on the same account and conversation keeps the hold, and the first time wakes once', () => {
    const wake = vi.fn();
    const c = createHeldReadController(wake);
    c.hold('alice', 'g-1');
    c.hold('alice', 'g-1');
    c.follow('alice', 'g-1');
    expect(readHeldForServerTime('alice', 'g-1')).toBe(true);
    noteServerTime('alice', 1_000);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('a read no longer blocked releases the hold AND cancels the pending wake-up', () => {
    const wake = vi.fn();
    const c = createHeldReadController(wake);
    c.hold('alice', 'g-1');
    c.unblocked('alice', 'g-1');
    expect(readHeldForServerTime('alice', 'g-1')).toBe(false);
    noteServerTime('alice', 1_000);
    expect(wake).not.toHaveBeenCalled();
  });

  it('unblocked for another conversation touches nothing', () => {
    const c = createHeldReadController(vi.fn());
    c.hold('alice', 'g-1');
    c.unblocked('alice', 'g-2');
    expect(readHeldForServerTime('alice', 'g-1')).toBe(true);
  });
});
