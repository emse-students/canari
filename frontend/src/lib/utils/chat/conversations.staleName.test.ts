/**
 * A stale member name stored on an undated group row is erased ONCE (`eraseStaleStoredName`), so
 * the `[GROUP_LABEL] ... undated stored name` line stops accusing at every cold start.
 */
import { SvelteMap } from 'svelte/reactivity';
import { describe, expect, it, vi } from 'vitest';
import type { Conversation } from '$lib/types';
import { eraseStaleStoredName } from './conversations';

const GROUP = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';

function row(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: GROUP,
    contactName: GROUP,
    name: 'Alice',
    messages: [],
    lifecycle: 'active',
    mlsStateHex: null,
    ...overrides,
  };
}

describe('eraseStaleStoredName', () => {
  it('empties the undated name that matches, and saves the row once', async () => {
    const conversations = new SvelteMap<string, Conversation>([[GROUP, row()]]);
    const save = vi.fn(async () => {});

    expect(
      await eraseStaleStoredName({
        conversations,
        groupId: GROUP,
        name: 'Alice',
        saveConversation: save,
      })
    ).toBe(true);

    expect(conversations.get(GROUP)?.name).toBe('');
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(GROUP);
  });

  it('never touches a dated name, nor a row that holds something else by now', async () => {
    const dated = new SvelteMap<string, Conversation>([
      [GROUP, row({ nameAt: 1_700_000_000_000 })],
    ]);
    const changed = new SvelteMap<string, Conversation>([[GROUP, row({ name: 'Les ROOTz' })]]);
    const save = vi.fn(async () => {});

    expect(
      await eraseStaleStoredName({
        conversations: dated,
        groupId: GROUP,
        name: 'Alice',
        saveConversation: save,
      })
    ).toBe(false);
    expect(
      await eraseStaleStoredName({
        conversations: changed,
        groupId: GROUP,
        name: 'Alice',
        saveConversation: save,
      })
    ).toBe(false);

    expect(dated.get(GROUP)?.name).toBe('Alice');
    expect(changed.get(GROUP)?.name).toBe('Les ROOTz');
    expect(save).not.toHaveBeenCalled();
  });

  it('says so and changes nothing when the row is gone', async () => {
    const conversations = new SvelteMap<string, Conversation>();
    expect(await eraseStaleStoredName({ conversations, groupId: GROUP, name: 'Alice' })).toBe(
      false
    );
  });
});
