import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import {
  answerCopyMessageId,
  answerCopyText,
  drainAnswerCopies,
  queueAnswerCopy,
  readAnswerCopy,
  SINGLE_ANSWER_NONCE,
  type AnswerCopyDrainDeps,
  type AnswerCopyItem,
} from './answerCopy';
import {
  AnswerCopyAccountGoneError,
  AnswerCopyStore,
  answerCopiesDbName,
  type AnswerCopyRow,
} from './answerCopyStore';

/**
 * An anonymous form's answer copy (owner, 2026-11-21): SEALED at rest, posted into "Mes notes" under
 * a DERIVED id (a replay never posts twice), deleted from the device outbox only once the chat owns
 * the message, and read back by the same id. The leader tab's wiring is `ChatBackgroundService`.
 */
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const OTHER_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));

let n = 0;
const storeOf = () => new AnswerCopyStore(`user-${++n}`, () => true);

const items: AnswerCopyItem[] = [
  { id: 'q1', label: 'Nom', type: 'text' },
  {
    id: 'q2',
    label: 'Repas',
    type: 'radio',
    options: [
      { id: 'o1', label: 'Pates' },
      { id: 'o2', label: 'Riz' },
    ],
  },
  { id: 'q3', label: 'Photo', type: 'file' },
  { id: 'q4', label: 'Vide', type: 'text' },
];

function queueDeps(store: AnswerCopyStore, announce = vi.fn()) {
  return { store, userId: store.userId, deviceKeyB64: KEY, log: vi.fn(), announce };
}

function drainDeps(store: AnswerCopyStore, over: Partial<AnswerCopyDrainDeps> = {}) {
  const deps: AnswerCopyDrainDeps = {
    store,
    deviceKeyB64: KEY,
    ensureSelfConversation: vi.fn(async () => ({ key: 'self' })),
    heldAs: vi.fn(async () => null),
    send: vi.fn(async () => 'sent' as const),
    isCurrent: () => true,
    log: vi.fn(),
    ...over,
  };
  return deps;
}

describe('answerCopyMessageId', () => {
  it('is the same on every replay and device, shaped as a version-8 UUID', async () => {
    const a = await answerCopyMessageId('u1', 'f1', SINGLE_ANSWER_NONCE);
    expect(await answerCopyMessageId('u1', 'f1', SINGLE_ANSWER_NONCE)).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('differs for another account, another form or another nonce', async () => {
    const a = await answerCopyMessageId('u1', 'f1', 'single');
    expect(await answerCopyMessageId('u2', 'f1', 'single')).not.toBe(a);
    expect(await answerCopyMessageId('u1', 'f2', 'single')).not.toBe(a);
    expect(await answerCopyMessageId('u1', 'f1', 'another')).not.toBe(a);
  });
});

describe('answerCopyText', () => {
  it('lists the answered questions with labels, never an id, and skips the empty ones', () => {
    const text = answerCopyText('Soiree', items, {
      q1: 'Alice',
      q2: 'o2',
      q3: 'file-id-123',
      q4: '',
    });
    expect(text).toContain('Soiree');
    expect(text).toContain('Nom: Alice');
    expect(text).toContain('Repas: Riz');
    expect(text).toContain('Photo:');
    expect(text).not.toContain('file-id-123');
    expect(text).not.toContain('o2');
    expect(text).not.toContain('Vide');
  });
});

describe('queueAnswerCopy', () => {
  it('seals the text: the stored row carries no plaintext and opens only under the device key', async () => {
    const store = storeOf();
    const announce = vi.fn();
    const id = await queueAnswerCopy(queueDeps(store, announce), 'f1', 'single', 'SECRET answer');
    expect(id).toBe(await answerCopyMessageId(store.userId, 'f1', 'single'));
    const row = (await store.get(id!))!;
    const raw = new TextDecoder().decode(row.cipherText);
    expect(raw).not.toContain('SECRET');
    expect(announce).toHaveBeenCalledOnce();
    expect(await readAnswerCopy(readDeps(store, KEY), id!)).toBe('SECRET answer');
    expect(await readAnswerCopy(readDeps(store, OTHER_KEY), id!)).toBeNull();
  });

  it('never throws: a store that fails is logged and nothing is announced', async () => {
    const announce = vi.fn();
    const deps = {
      ...queueDeps(storeOf(), announce),
      store: {
        put: async () => {
          throw new Error('disk full');
        },
      },
    };
    expect(await queueAnswerCopy(deps, 'f1', 'single', 'x')).toBeNull();
    expect(announce).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('could not be kept'));
  });
});

function readDeps(store: AnswerCopyStore, deviceKeyB64: string) {
  return {
    store,
    deviceKeyB64,
    outboxText: vi.fn(async () => null),
    storedText: vi.fn(async () => null),
    log: vi.fn(),
  };
}

describe('drainAnswerCopies', () => {
  async function queued(store: AnswerCopyStore, text = 'my answer') {
    return (await queueAnswerCopy(queueDeps(store), 'f1', 'single', text))!;
  }

  it('posts under the derived id and deletes the row once the chat owns the message', async () => {
    const store = storeOf();
    const id = await queued(store);
    const deps = drainDeps(store);
    expect(await drainAnswerCopies(deps)).toBe('drained');
    expect(deps.send).toHaveBeenCalledWith('my answer', 'self', id);
    expect(await store.list()).toEqual([]);
  });

  it('deletes after a pending or failed settlement too: the chat outbox is durable and owns it', async () => {
    for (const settled of ['pending', 'failed'] as const) {
      const store = storeOf();
      await queued(store);
      await drainAnswerCopies(drainDeps(store, { send: vi.fn(async () => settled) }));
      expect(await store.list()).toEqual([]);
    }
  });

  it('a replay that finds the message held posts nothing a second time', async () => {
    const store = storeOf();
    await queued(store);
    const deps = drainDeps(store, { heldAs: vi.fn(async () => 'pending' as const) });
    expect(await drainAnswerCopies(deps)).toBe('drained');
    expect(deps.send).not.toHaveBeenCalled();
    expect(await store.list()).toEqual([]);
  });

  it('keeps the row while nothing took the message (not-queued, gone)', async () => {
    for (const refused of ['not-queued', 'gone'] as const) {
      const store = storeOf();
      await queued(store);
      const deps = drainDeps(store, { send: vi.fn(async () => refused) });
      expect(await drainAnswerCopies(deps)).toBe('kept');
      expect(await store.list()).toHaveLength(1);
    }
  });

  it('waits, posting nothing, while "Mes notes" is not on this device', async () => {
    const store = storeOf();
    await queued(store);
    const deps = drainDeps(store, {
      ensureSelfConversation: vi.fn(async () => ({ waiting: 'self-conversation-arriving' })),
    });
    expect(await drainAnswerCopies(deps)).toBe('waiting-for-notes');
    expect(deps.send).not.toHaveBeenCalled();
    expect(await store.list()).toHaveLength(1);
  });

  it('is empty when nothing waits, and asks nothing of the chat', async () => {
    const deps = drainDeps(storeOf());
    expect(await drainAnswerCopies(deps)).toBe('empty');
    expect(deps.ensureSelfConversation).not.toHaveBeenCalled();
  });

  it('isolates rows: one that throws is kept and logged, the next is still posted', async () => {
    const store = storeOf();
    await queueAnswerCopy(queueDeps(store), 'f1', 'single', 'first');
    await queueAnswerCopy(queueDeps(store), 'f2', 'single', 'second');
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('sent' as const);
    const deps = drainDeps(store, { send });
    expect(await drainAnswerCopies(deps)).toBe('kept');
    expect(send).toHaveBeenCalledTimes(2);
    expect(await store.list()).toHaveLength(1);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('not finished'));
  });

  it('aborts, handing nothing over, when the session changed before the pass reached a row', async () => {
    const store = storeOf();
    await queued(store);
    const deps = drainDeps(store, { isCurrent: () => false });
    expect(await drainAnswerCopies(deps)).toBe('aborted');
    expect(deps.send).not.toHaveBeenCalled();
    expect(await store.list()).toHaveLength(1);
  });

  it('aborts just before a post when the account changed while the row was being opened', async () => {
    const store = storeOf();
    await queued(store);
    let calls = 0;
    // Current at the row's start, gone by the post: the text of the old account is not handed over.
    const deps = drainDeps(store, { isCurrent: () => ++calls < 2 });
    expect(await drainAnswerCopies(deps)).toBe('aborted');
    expect(deps.send).not.toHaveBeenCalled();
    expect(await store.list()).toHaveLength(1);
  });

  it('drops, and logs, a row no device key will ever open', async () => {
    const store = storeOf();
    await queued(store);
    const deps = drainDeps(store, { deviceKeyB64: OTHER_KEY });
    expect(await drainAnswerCopies(deps)).toBe('drained');
    expect(deps.send).not.toHaveBeenCalled();
    expect(await store.list()).toEqual([]);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('can never be opened'));
  });
});

describe('readAnswerCopy', () => {
  it('reads the waiting row, else the chat outbox, else the posted message, else nothing', async () => {
    const store = storeOf();
    const id = (await queueAnswerCopy(queueDeps(store), 'f1', 'single', 'waiting text'))!;
    expect(await readAnswerCopy(readDeps(store, KEY), id)).toBe('waiting text');
    await store.delete(id);

    const viaOutbox = { ...readDeps(store, KEY), outboxText: vi.fn(async () => 'queued text') };
    expect(await readAnswerCopy(viaOutbox, id)).toBe('queued text');

    const viaStored = { ...readDeps(store, KEY), storedText: vi.fn(async () => 'posted text') };
    expect(await readAnswerCopy(viaStored, id)).toBe('posted text');

    expect(await readAnswerCopy(readDeps(store, KEY), id)).toBeNull();
  });

  it('never throws: an unreadable store reads as no copy, logged', async () => {
    const deps = {
      ...readDeps(storeOf(), KEY),
      store: {
        get: async (): Promise<AnswerCopyRow | null> => {
          throw new Error('idb gone');
        },
      },
    };
    expect(await readAnswerCopy(deps, 'x')).toBeNull();
    expect(deps.log).toHaveBeenCalled();
  });
});

describe('AnswerCopyStore', () => {
  it('refuses every operation once its account is no longer the one signed in', async () => {
    let signedIn = true;
    const store = new AnswerCopyStore(`user-${++n}`, () => signedIn);
    await store.put({
      id: 'a',
      createdAt: 1,
      iv: new Uint8Array(1),
      cipherText: new Uint8Array(1),
    });
    signedIn = false;
    await expect(store.list()).rejects.toBeInstanceOf(AnswerCopyAccountGoneError);
  });

  it('names its database per account, for the wipe', () => {
    expect(answerCopiesDbName('u1')).toBe('CanariDBFormAnswerCopies_u1');
  });
});
