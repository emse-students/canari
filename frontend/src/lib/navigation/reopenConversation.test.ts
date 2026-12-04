import { describe, expect, it } from 'vitest';
import type { EntryMemory } from './historyEntry';
import { takeConversationToReopen } from './reopenConversation';

const has = (n: string) => n === 'dm-1' || n === 'chan-1';
const isChannel = (n: string) => n.startsWith('chan');
const carried = (): EntryMemory => ({ conversation: 'dm-1', conversationSection: 'chat' });

describe('takeConversationToReopen', () => {
  it('reopens on a popstate to the entry, on the page of its section', () => {
    expect(takeConversationToReopen(carried(), 'popstate', 'chat', has, isChannel)).toBe('dm-1');
  });

  it('ignores a link or goto and leaves the memory for the Back that will come', () => {
    const memory = carried();
    expect(takeConversationToReopen(memory, 'link', 'chat', has, isChannel)).toBeNull();
    expect(takeConversationToReopen(memory, 'goto', 'chat', has, isChannel)).toBeNull();
    expect(memory.conversation).toBe('dm-1');
  });

  it('is consumed once', () => {
    const memory = carried();
    expect(takeConversationToReopen(memory, 'popstate', 'chat', has, isChannel)).toBe('dm-1');
    expect(takeConversationToReopen(memory, 'popstate', 'chat', has, isChannel)).toBeNull();
  });

  it("never reopens on the other section's page, and still consumes", () => {
    const memory = carried();
    expect(takeConversationToReopen(memory, 'popstate', 'communities', has, isChannel)).toBeNull();
    expect(memory.conversation).toBeUndefined();
  });

  it('skips a community salon and a conversation the map no longer holds', () => {
    const salon = { conversation: 'chan-1', conversationSection: 'communities' };
    expect(takeConversationToReopen(salon, 'popstate', 'communities', has, isChannel)).toBeNull();
    const gone = { conversation: 'gone', conversationSection: 'chat' };
    expect(takeConversationToReopen(gone, 'popstate', 'chat', has, isChannel)).toBeNull();
  });

  it('does nothing without a memory or a carried conversation', () => {
    expect(takeConversationToReopen(undefined, 'popstate', 'chat', has, isChannel)).toBeNull();
    expect(takeConversationToReopen({}, 'popstate', 'chat', has, isChannel)).toBeNull();
  });
});
