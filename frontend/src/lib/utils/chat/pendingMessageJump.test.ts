import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearMessageJump, requestMessageJump, takeMessageJump } from './pendingMessageJump';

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
