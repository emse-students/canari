/**
 * A CONVERSATION'S DELETION OWNS THE WRITERS STILL HOLDING ITS ROWS (third review of #4505): it marks
 * the conversation, waits for every write in flight, and only then commits - in both stores.
 */
import 'fake-indexeddb/auto';
import {
  deleteConversationOwningWriters,
  isConversationBeingDeleted,
  registerConversationWriter,
} from './conversationDeletion';
import { IndexedDbStorage } from './indexeddb';
import { SqliteStorage } from './sqlite';

/** A promise and its resolution. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('deleteConversationOwningWriters', () => {
  it('marks the conversation at once, waits for the write in flight, then commits', async () => {
    const write = deferred();
    const order: string[] = [];
    const unregister = registerConversationWriter('c-1', () =>
      write.promise.then(() => void order.push('write'))
    );
    const deletion = deleteConversationOwningWriters('c-1', async () => {
      order.push('commit');
    });
    expect(isConversationBeingDeleted('c-1')).toBe(true);
    await Promise.resolve();
    expect(order).toEqual([]);

    write.resolve();
    await deletion;
    expect(order).toEqual(['write', 'commit']);
    expect(isConversationBeingDeleted('c-1')).toBe(false);
    unregister();
  });

  it('lifts the mark when the commit fails', async () => {
    await expect(
      deleteConversationOwningWriters('c-2', async () => {
        throw new Error('store closed');
      })
    ).rejects.toThrow('store closed');
    expect(isConversationBeingDeleted('c-2')).toBe(false);
  });
});

describe('both stores route deleteConversation through it', () => {
  it('SQLite waits for a registered writer before its first statement', async () => {
    const storage = new SqliteStorage('u');
    const execute = vi.fn().mockResolvedValue({ rowsAffected: 0 });
    (storage as unknown as { db: unknown }).db = {
      execute,
      select: vi.fn().mockResolvedValue([]),
    };
    const write = deferred();
    const unregister = registerConversationWriter('c-3', () => write.promise);
    const deletion = storage.deleteConversation('c-3');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(execute).not.toHaveBeenCalled();

    write.resolve();
    await deletion;
    expect(execute).toHaveBeenCalled();
    unregister();
  });

  it('IndexedDB waits for a registered writer before it records the deletion', async () => {
    const storage = new IndexedDbStorage('conversation-deletion-owns-writers');
    await storage.init();
    const write = deferred();
    const unregister = registerConversationWriter('c-4', () => write.promise);
    const deletion = storage.deleteConversation('c-4');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await storage.wasConversationDeleted('c-4')).toBe(false);

    write.resolve();
    await deletion;
    expect(await storage.wasConversationDeleted('c-4')).toBe(true);
    unregister();
  });
});
