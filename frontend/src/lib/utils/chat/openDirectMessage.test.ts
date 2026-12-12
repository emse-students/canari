// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';

const goto = vi.hoisted(() => vi.fn());
const getSavedUserId = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn());
const gesture = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$lib/stores/user', () => ({ getSavedUserId }));
vi.mock('./pendingChatOpening', () => ({ requestDirectConversationWith: request }));
vi.mock('./readerGesture', () => ({ noteReaderGesture: gesture }));

import { openDirectMessage } from './openDirectMessage';

describe('openDirectMessage', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    goto.mockReset();
    request.mockReset();
    gesture.mockReset();
    getSavedUserId.mockReset();
  });

  it('asks the chat page for the DM with the person, as the signed-in account, then goes to chat', () => {
    getSavedUserId.mockReturnValue('me');
    expect(openDirectMessage('peer')).toBe(true);
    expect(gesture).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('me', 'peer', sessionStorage);
    expect(goto).toHaveBeenCalledWith('/chat');
  });

  it('asks nothing with no signed-in account', () => {
    getSavedUserId.mockReturnValue(null);
    expect(openDirectMessage('peer')).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(goto).not.toHaveBeenCalled();
  });

  it('asks nothing for an empty person', () => {
    getSavedUserId.mockReturnValue('me');
    expect(openDirectMessage('')).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});
