/**
 * A stale member name stored on an undated group row is erased ONCE (`eraseStaleStoredName`), so
 * the `[GROUP_LABEL] ... undated stored name` line stops accusing at every cold start.
 */
import { SvelteMap } from 'svelte/reactivity';
import { describe, expect, it, vi } from 'vitest';
import type { Conversation } from '$lib/types';
import type { ConversationMeta } from '$lib/db';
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

  describe('the stored copy (the line came back at every page load)', () => {
    const stored = (overrides: Partial<ConversationMeta> = {}): ConversationMeta =>
      ({
        id: GROUP,
        name: 'Alice',
        lifecycle: 'active',
        updatedAt: 1,
        ...overrides,
      }) as ConversationMeta;
    const store = (meta: ConversationMeta | null) => ({
      getConversation: vi.fn(async () => meta),
      saveConversation: vi.fn(async () => {}),
    });

    it('erases the stored name when no live row exists', async () => {
      const storage = store(stored());

      expect(
        await eraseStaleStoredName({
          conversations: new SvelteMap<string, Conversation>(),
          groupId: GROUP,
          name: 'Alice',
          storage,
        })
      ).toBe(true);

      expect(storage.saveConversation).toHaveBeenCalledTimes(1);
      expect(storage.saveConversation).toHaveBeenCalledWith(expect.objectContaining({ name: '' }));
    });

    it('persists the live row when it parted from a store that still holds the stale name', async () => {
      const conversations = new SvelteMap<string, Conversation>([
        [GROUP, row({ name: 'Les ROOTz', nameAt: 1_700_000_000_000 })],
      ]);
      const storage = store(stored());
      const save = vi.fn(async () => {});

      expect(
        await eraseStaleStoredName({
          conversations,
          groupId: GROUP,
          name: 'Alice',
          saveConversation: save,
          storage,
        })
      ).toBe(true);

      expect(save).toHaveBeenCalledWith(GROUP);
      expect(storage.saveConversation).not.toHaveBeenCalled();
      expect(conversations.get(GROUP)?.name).toBe('Les ROOTz');
    });

    it('never erases a dated or a different stored name', async () => {
      for (const meta of [stored({ nameAt: 5 }), stored({ name: 'Les ROOTz' }), null]) {
        const storage = store(meta);
        expect(
          await eraseStaleStoredName({
            conversations: new SvelteMap<string, Conversation>(),
            groupId: GROUP,
            name: 'Alice',
            storage,
          })
        ).toBe(false);
        expect(storage.saveConversation).not.toHaveBeenCalled();
      }
    });

    it('reports, and does not throw, when the store refuses', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const storage = store(stored());
      storage.saveConversation.mockRejectedValueOnce(new Error('disk'));

      expect(
        await eraseStaleStoredName({
          conversations: new SvelteMap<string, Conversation>(),
          groupId: GROUP,
          name: 'Alice',
          storage,
        })
      ).toBe(false);
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });
  });
});
