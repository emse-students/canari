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
    /** A store whose row is one mutable cell, with the atomic clear the real stores provide. */
    const store = (initial: ConversationMeta | null) => {
      const cell = { row: initial };
      return {
        cell,
        getConversation: vi.fn(async () => cell.row),
        clearStaleConversationName: vi.fn(async (_id: string, text: string) => {
          const r = cell.row;
          if (!r || r.nameAt != null || r.name.trim() !== text.trim()) return false;
          cell.row = { ...r, name: '' };
          return true;
        }),
      };
    };
    const run = (
      storage: ReturnType<typeof store>,
      conversations = new SvelteMap<string, Conversation>(),
      save?: () => Promise<void>
    ) =>
      eraseStaleStoredName({
        conversations,
        groupId: GROUP,
        name: 'Alice',
        saveConversation: save,
        storage,
      });

    it('clears the stored name atomically when no live row exists, without reading first', async () => {
      const storage = store(stored());

      expect(await run(storage)).toBe(true);

      expect(storage.cell.row?.name).toBe('');
      expect(storage.clearStaleConversationName).toHaveBeenCalledWith(GROUP, 'Alice');
      // A read-then-write here is the lost-write race: the guard lives in the store.
      expect(storage.getConversation).not.toHaveBeenCalled();
    });

    it('a dated rename landing before the clear survives it', async () => {
      const storage = store(stored());
      // The rename lands after the caller decided to erase, before the store runs the clear.
      storage.clearStaleConversationName.mockImplementationOnce(async (_id, text) => {
        storage.cell.row = stored({ name: 'Les ROOTz', nameAt: 1_700_000_000_000, updatedAt: 9 });
        const r = storage.cell.row;
        if (r.nameAt != null || r.name.trim() !== text.trim()) return false;
        return true;
      });

      expect(await run(storage)).toBe(false);

      expect(storage.cell.row?.name).toBe('Les ROOTz');
      expect(storage.cell.row?.updatedAt).toBe(9);
    });

    it('persists the live row when it parted from a store that still holds the stale name', async () => {
      const conversations = new SvelteMap<string, Conversation>([
        [GROUP, row({ name: 'Les ROOTz', nameAt: 1_700_000_000_000 })],
      ]);
      const storage = store(stored());
      const save = vi.fn(async () => {});

      expect(await run(storage, conversations, save)).toBe(true);

      expect(save).toHaveBeenCalledWith(GROUP);
      expect(storage.clearStaleConversationName).not.toHaveBeenCalled();
      expect(conversations.get(GROUP)?.name).toBe('Les ROOTz');
    });

    it('leaves a live row alone when the store holds nothing stale', async () => {
      const conversations = new SvelteMap<string, Conversation>([
        [GROUP, row({ name: 'Les ROOTz', nameAt: 1_700_000_000_000 })],
      ]);
      const save = vi.fn(async () => {});

      expect(await run(store(stored({ name: 'Les ROOTz' })), conversations, save)).toBe(false);
      expect(save).not.toHaveBeenCalled();
    });

    it('never erases a dated or a different stored name, nor a missing row', async () => {
      for (const meta of [stored({ nameAt: 5 }), stored({ name: 'Les ROOTz' }), null]) {
        const storage = store(meta);
        expect(await run(storage)).toBe(false);
        expect(storage.cell.row).toEqual(meta);
      }
    });

    it('warns, and does not throw, when the store refuses the clear', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const storage = store(stored());
      storage.clearStaleConversationName.mockRejectedValueOnce(new Error('disk'));

      expect(await run(storage)).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });

    it('warns, and does not throw, when the read for a live row fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const conversations = new SvelteMap<string, Conversation>([
        [GROUP, row({ name: 'Les ROOTz', nameAt: 1_700_000_000_000 })],
      ]);
      const storage = store(stored());
      storage.getConversation.mockRejectedValueOnce(new Error('locked'));
      const save = vi.fn(async () => {});

      expect(await run(storage, conversations, save)).toBe(false);
      expect(save).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });
  });
});
