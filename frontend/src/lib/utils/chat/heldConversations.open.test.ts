// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const goto = vi.hoisted(() => vi.fn((_: string) => Promise.resolve()));
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));

const { openHeldConversation } = await import('./heldConversations');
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
