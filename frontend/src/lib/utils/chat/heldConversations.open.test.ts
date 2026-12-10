// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const goto = vi.hoisted(() => vi.fn((_: string) => Promise.resolve()));
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));

const { openHeldConversation, openConversationInPlace } = await import('./heldConversations');
const { clearMessageJump, takeMessageJump } = await import('./pendingMessageJump');

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  goto.mockClear();
});
afterEach(() => {
  clearMessageJump();
  vi.restoreAllMocks();
});

/** A universal-search message hit opens its conversation AT the message; every other open does not. */
describe('openHeldConversation and the message jump', () => {
  it('asks the conversation to land on the message of a hit, then navigates', () => {
    openHeldConversation('conv-a', 'msg-7');
    expect(goto).toHaveBeenCalledTimes(1);
    expect(takeMessageJump('conv-a')).toBe('msg-7');
  });

  it('asks nothing for a plain open, and cancels an older unlanded ask', () => {
    openHeldConversation('conv-a', 'msg-7');
    openHeldConversation('conv-a');
    expect(takeMessageJump('conv-a')).toBeNull();
  });

  it('drops the ask when the navigation fails, so a later entry is not jumped to a stale message', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    goto.mockImplementationOnce(() => Promise.reject(new Error('nav failed')));
    openHeldConversation('conv-a', 'msg-7');
    await Promise.resolve();
    await Promise.resolve();
    expect(takeMessageJump('conv-a')).toBeNull();
  });
});

/**
 * THE 1.9.2 "TAP DOES NOTHING" (owner, Mi 9T): a page already on /chat never re-runs the landing of a
 * stored ask, so a conversation the page holds is selected directly and NOTHING is stored (a stored
 * ask is what replayed later as `from=pending-open` after a tab switch).
 */
describe('openConversationInPlace', () => {
  it('selects a held conversation at once, stores no ask and does not navigate', () => {
    sessionStorage.clear();
    const select = vi.fn();
    expect(openConversationInPlace('conv-a', undefined, { has: () => true, select })).toBe(true);
    expect(select).toHaveBeenCalledWith('conv-a');
    expect(goto).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it('asks the jump to the message of a hit, and cancels an older unlanded one for a plain open', () => {
    const page = { has: () => true, select: vi.fn() };
    openConversationInPlace('conv-a', 'msg-7', page);
    expect(takeMessageJump('conv-a')).toBe('msg-7');
    openConversationInPlace('conv-a', 'msg-7', page);
    openConversationInPlace('conv-a', undefined, page);
    expect(takeMessageJump('conv-a')).toBeNull();
  });

  it('declines a conversation the page does not hold and touches nothing', () => {
    const select = vi.fn();
    expect(openConversationInPlace('ghost', 'msg-1', { has: () => false, select })).toBe(false);
    expect(select).not.toHaveBeenCalled();
    expect(takeMessageJump('ghost')).toBeNull();
  });
});
