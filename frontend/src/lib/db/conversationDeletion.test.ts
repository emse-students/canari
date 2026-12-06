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
import { gateStorage, holdStorageForKeyChange } from './deviceKeyGate';
import { toBase64 } from '$lib/utils/hex';
import { flushMacrotask, settleUntilStable } from '../../test/flush';

let counter = 0;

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

describe('the store gate routes deleteConversation through it, the wait outside the gate', () => {
  /** A store as every caller holds it: through the gate (`getStorage`), here over IndexedDB. */
  async function gatedStore() {
    const userId = `conversation-deletion-${counter++}`;
    const raw = new IndexedDbStorage(userId);
    await raw.init();
    return { raw, gated: gateStorage(raw, userId) };
  }

  it('waits for a registered writer before it records the deletion', async () => {
    const { gated } = await gatedStore();
    const write = deferred();
    const unregister = registerConversationWriter('c-4', () => write.promise);
    const deletion = gated.deleteConversation('c-4');
    await flushMacrotask();
    expect(await gated.wasConversationDeleted!('c-4')).toBe(false);

    write.resolve();
    await deletion;
    expect(await gated.wasConversationDeleted!('c-4')).toBe(true);
    unregister();
  });

  it('a deletion waiting on a writer, a key change queued, then the writer next store call - all three settle', async () => {
    const { gated } = await gatedStore();
    const OLD = toBase64(crypto.getRandomValues(new Uint8Array(32)));
    const NEW = toBase64(crypto.getRandomValues(new Uint8Array(32)));
    const settled: string[] = [];
    const go = deferred();
    // The writer: its write in flight makes one more store call once let go.
    const writerChain = go.promise.then(async () => {
      await gated.getConversation('c-5');
      settled.push('writer');
    });
    const unregister = registerConversationWriter('c-5', () => writerChain);

    void gated.deleteConversation('c-5').then(() => settled.push('deletion'));
    await flushMacrotask();
    void holdStorageForKeyChange(gated, OLD, NEW, async () => 'moved').then(() =>
      settled.push('key change')
    );
    await flushMacrotask();
    go.resolve();

    await settleUntilStable(() => settled.length);
    expect([...settled].sort()).toEqual(['deletion', 'key change', 'writer']);
    unregister();
  });
});
