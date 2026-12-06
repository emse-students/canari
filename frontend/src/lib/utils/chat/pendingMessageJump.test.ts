import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearMessageJump,
  clearMessageJumpWhenLeavingChat,
  requestMessageJump,
  takeMessageJump,
} from './pendingMessageJump';

afterEach(() => {
  clearMessageJump();
  vi.restoreAllMocks();
});

describe('pendingMessageJump', () => {
  it('hands the message over once, to the conversation it names', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    requestMessageJump('conv-a', 'msg-1');
    expect(takeMessageJump('conv-a')).toBe('msg-1');
    expect(takeMessageJump('conv-a')).toBeNull();
  });

  it('leaves the ask for another conversation untouched', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    requestMessageJump('conv-a', 'msg-1');
    expect(takeMessageJump('conv-b')).toBeNull();
    expect(takeMessageJump('conv-a')).toBe('msg-1');
  });

  it('keeps only the newest ask', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    requestMessageJump('conv-a', 'msg-1');
    requestMessageJump('conv-b', 'msg-2');
    expect(takeMessageJump('conv-a')).toBeNull();
    expect(takeMessageJump('conv-b')).toBe('msg-2');
  });
});

describe('clearMessageJumpWhenLeavingChat', () => {
  it.each(['/posts', '/', '/settings/profile', null, undefined])(
    'drops the ask when the reader goes to %s',
    (to) => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      requestMessageJump('conv-a', 'msg-1');
      clearMessageJumpWhenLeavingChat(to);
      expect(takeMessageJump('conv-a')).toBeNull();
    }
  );

  it.each(['/chat', '/communities', '/communities/abc'])('keeps the ask for %s', (to) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    requestMessageJump('conv-a', 'msg-1');
    clearMessageJumpWhenLeavingChat(to);
    expect(takeMessageJump('conv-a')).toBe('msg-1');
  });
});
