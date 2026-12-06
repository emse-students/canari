/**
 * The Graine outbound count's compare-and-swap on the SQLite backend, run for real: `SqliteStorage`
 * over `node:sqlite` behind the plugin's `execute`/`select`, the same harness as
 * `localReadSeedStore.test.ts`. The swap is ONE `UPDATE ... WHERE sent_count = $n`, and its refusal
 * is read from `rowsAffected`, never from an exception - the half a double would get wrong silently
 * (channel-encryption, WP-30: the orderings of `reserveOutboundSlot`).
 */
import { SqliteStorage } from './sqlite';
import {
  StoreWriteRefusedError,
  StoreWriteUnconfirmedError,
  type IStorage,
  type StoredGraineSession,
} from './types';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
const OTHER_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(8)));
let n = 0;

/** A real `node:sqlite` engine behind the plugin's `execute`/`select`. */
/** The engine behind the last `sqlite()` - for a row no write path of the store can make. */
let engineOfLast: { prepare: (sql: string) => { run: (...args: never[]) => unknown } };

async function sqlite(
  /** A statement this driver claims to run but neither runs nor answers - a dropped statement. */
  skipped: (sql: string) => boolean = () => false
): Promise<IStorage> {
  // Reached through `process.getBuiltinModule`, never an `import`: the test environment is a
  // browser one, and Vite refuses to bundle a Node built-in named in an import.
  const engine = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(':memory:');
  /** The plugin binds `$n`; `?n` is the same positional parameter for `node:sqlite`. */
  const positional = (sql: string) => sql.replace(/\$(\d+)/g, '?$1');
  const db = {
    execute: async (sql: string, params: unknown[] = []) => {
      if (skipped(sql)) return {};
      const result = engine.prepare(positional(sql)).run(...(params as never[]));
      return { rowsAffected: Number(result.changes) };
    },
    // A BLOB comes back as the plugin returns it over IPC, a JSON array of numbers - never as bytes.
    select: async (sql: string, params: unknown[] = []) =>
      skipped(sql)
        ? []
        : engine
            .prepare(positional(sql))
            .all(...(params as never[]))
            .map((row: Record<string, unknown>) =>
              Object.fromEntries(
                Object.entries(row).map(([k, v]) => [
                  k,
                  v instanceof Uint8Array ? Array.from(v) : v,
                ])
              )
            ),
    close: async () => undefined,
  };
  engineOfLast = engine;
  vi.doMock('@tauri-apps/plugin-sql', () => ({ default: { load: async () => db } }));
  const storage = new SqliteStorage(`graine-cas-${n++}`);
  await storage.init();
  return storage;
}

function session(over: Partial<StoredGraineSession> = {}): StoredGraineSession {
  return {
    workspaceId: 'w1',
    channelId: 'c1',
    sessionId: 'sess-1',
    senderId: 'u1',
    seedB64: 'c2VlZC1vbmUtdGhpcnR5LXR3by1ieXRlcy0wMDAwMDA=',
    firstIndex: 0,
    createdAt: 1_700_000_000_000,
    ...over,
  };
}

describe('Graine sessions in SQLite - the outbound count is written by compare-and-swap', () => {
  it('lands only while the stored count is the one it was read at; a moved count or a gone row is refused', async () => {
    const storage = await sqlite();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await storage.saveGraineSession(session({ sentCount: 5 }), KEY);

    // Read at 3, the row says 5: another writer reserved since. Refused, typed, nothing written.
    await expect(
      storage.saveGraineSession(session({ sentCount: 4 }), KEY, undefined, 3)
    ).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect((await storage.getGraineSession('sess-1', KEY))?.sentCount).toBe(5);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('moved from 3 to 5'));

    // A row gone since the read (a purge) is not brought back by the swap.
    await expect(
      storage.saveGraineSession(session({ sessionId: 'sess-2', sentCount: 1 }), KEY, undefined, 0)
    ).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect(await storage.getGraineSession('sess-2', KEY)).toBeNull();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('moved from 0 to none'));

    // Read at the count the row still carries: written, the seed still opening.
    error.mockClear();
    await storage.saveGraineSession(session({ sentCount: 6 }), KEY, () => true, 5);
    expect(await storage.getGraineSession('sess-1', KEY)).toEqual(session({ sentCount: 6 }));
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('Graine sessions in SQLite - a received floor is written by compare-and-swap', () => {
  it('lands only on a received row still at the floor it was read at', async () => {
    const storage = await sqlite();
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await storage.saveGraineSession(session({ firstIndex: 10 }), KEY);

    // Read at 50, the row says 10: another writer lowered it since. Refused, nothing written.
    await expect(
      storage.saveGraineSession(session({ firstIndex: 40 }), KEY, undefined, undefined, {
        kind: 'floor',
        floorWas: 50,
      })
    ).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect((await storage.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
    expect(info).not.toHaveBeenCalled();

    // A row this device minted is never overwritten by a copy, whatever its floor.
    await storage.saveGraineSession(session({ sessionId: 'sess-own', sentCount: 3 }), KEY);
    await expect(
      storage.saveGraineSession(session({ sessionId: 'sess-own' }), KEY, undefined, undefined, {
        kind: 'floor',
        floorWas: 0,
      })
    ).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect((await storage.getGraineSession('sess-own', KEY))?.sentCount).toBe(3);

    // A row gone since the read is not brought back.
    await expect(
      storage.saveGraineSession(session({ sessionId: 'sess-2' }), KEY, undefined, undefined, {
        kind: 'floor',
        floorWas: 0,
      })
    ).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect(await storage.getGraineSession('sess-2', KEY)).toBeNull();

    // Read at the floor the row still carries: written, the seed still opening.
    await storage.saveGraineSession(session({ firstIndex: 0 }), KEY, undefined, undefined, {
      kind: 'floor',
      floorWas: 10,
    });
    expect(await storage.getGraineSession('sess-1', KEY)).toEqual(session({ firstIndex: 0 }));
    info.mockRestore();
  });
});

describe('Graine sessions in SQLite - a received session is first saved by insert-if-absent', () => {
  it('lands only while no row holds the session', async () => {
    const storage = await sqlite();
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const absent = { kind: 'absent' } as const;

    await storage.saveGraineSession(session({ firstIndex: 10 }), KEY, undefined, undefined, absent);
    expect(await storage.getGraineSession('sess-1', KEY)).toEqual(session({ firstIndex: 10 }));

    // Another writer admitted it first: refused, typed, nothing written over its floor.
    await expect(
      storage.saveGraineSession(session({ firstIndex: 50 }), KEY, undefined, undefined, absent)
    ).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect((await storage.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
    expect(info).not.toHaveBeenCalled();
    info.mockRestore();
  });
});

describe('Graine sessions in SQLite - what a received write was refused for, and a row it cannot open', () => {
  it('carries the reason of a refusal on its type', async () => {
    const storage = await sqlite();
    await storage.saveGraineSession(session({ firstIndex: 10 }), KEY);
    await expect(
      storage.saveGraineSession(session({ firstIndex: 40 }), KEY, undefined, undefined, {
        kind: 'floor',
        floorWas: 50,
      })
    ).rejects.toMatchObject({ why: expect.stringContaining('moved from 50 to 10') });
    await expect(
      storage.saveGraineSession(session({ firstIndex: 50 }), KEY, undefined, undefined, {
        kind: 'absent',
      })
    ).rejects.toMatchObject({ why: expect.stringContaining('already held (floor 10)') });
  });

  it('tells a row it cannot open from no row, and replaces only that same seal', async () => {
    const storage = await sqlite();
    expect(await storage.readGraineSession('sess-1', KEY)).toEqual({ kind: 'absent' });
    await storage.saveGraineSession(session({ firstIndex: 50 }), OTHER_KEY);
    const read = await storage.readGraineSession('sess-1', KEY);
    if (read.kind !== 'unreadable') throw new Error(`expected an unreadable row, got ${read.kind}`);

    const replace = { kind: 'unreadable', ivWas: read.ivB64 } as const;
    await storage.saveGraineSession(
      session({ firstIndex: 10 }),
      KEY,
      undefined,
      undefined,
      replace
    );
    expect(await storage.readGraineSession('sess-1', KEY)).toEqual({
      kind: 'held',
      session: session({ firstIndex: 10 }),
    });
    // The seal it was read at is gone: a second replacement read at it is refused.
    await expect(
      storage.saveGraineSession(session({ firstIndex: 50 }), KEY, undefined, undefined, replace)
    ).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect((await storage.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
    // A row purged since the read is not brought back.
    await storage.deleteGraineSessions(['sess-1']);
    await expect(
      storage.saveGraineSession(session({ firstIndex: 10 }), KEY, undefined, undefined, replace)
    ).rejects.toMatchObject({ why: expect.stringContaining('gone') });
    expect(await storage.readGraineSession('sess-1', KEY)).toEqual({ kind: 'absent' });
  });

  it('ACCUSES a write that changed nothing while the row still matches, rather than re-running on it', async () => {
    const storage = await sqlite((sql) => sql.trimStart().startsWith('UPDATE graine'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await storage.saveGraineSession(session({ firstIndex: 50 }), KEY);

    const write = storage.saveGraineSession(
      session({ firstIndex: 10 }),
      KEY,
      undefined,
      undefined,
      {
        kind: 'floor',
        floorWas: 50,
      }
    );
    await expect(write).rejects.toBeInstanceOf(StoreWriteUnconfirmedError);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('a driver fault, or a purge and re-admission in between')
    );
    error.mockRestore();
  });
});

describe('Graine sessions in SQLite - a read that may pass, a row with no IV, a dropped statement', () => {
  it('answers a failure that may pass as a failure, never as a row it may replace', async () => {
    const storage = await sqlite();
    await storage.saveGraineSession(session({ firstIndex: 10 }), KEY);
    const decrypt = vi
      .spyOn(crypto.subtle, 'decrypt')
      .mockRejectedValueOnce(new Error('the engine is busy'));
    await expect(storage.readGraineSession('sess-1', KEY)).rejects.toThrow('the engine is busy');
    decrypt.mockRestore();
    expect((await storage.readGraineSession('sess-1', KEY)).kind).toBe('held');
  });

  it('refuses to import a row with no IV, and replaces one only while it still has none', async () => {
    const storage = await sqlite();
    const bare = {
      sessionId: 'sess-1',
      workspaceId: 'w1',
      channelId: 'c1',
      senderId: 'u1',
      firstIndex: 0,
      createdAt: 1,
      iv: new Uint8Array(0),
      cipherText: new Uint8Array(8),
    };
    await expect(storage.importEncryptedGraineRow(bare)).rejects.toMatchObject({
      why: 'it carries no IV',
    });
    // Corruption the store's own writes cannot make, made on the engine itself.
    await storage.saveGraineSession(session({ firstIndex: 70 }), KEY);
    engineOfLast.prepare('UPDATE graine SET iv = NULL').run();
    expect(await storage.readGraineSession('sess-1', KEY)).toEqual({
      kind: 'unreadable',
      ivB64: null,
    });

    const replace = { kind: 'unreadable', ivWas: null } as const;
    await storage.saveGraineSession(
      session({ firstIndex: 10 }),
      KEY,
      undefined,
      undefined,
      replace
    );
    expect(await storage.getGraineSession('sess-1', KEY)).toEqual(session({ firstIndex: 10 }));
    // The first replacement gave it an IV: a second one read at "no IV" is refused.
    await expect(
      storage.saveGraineSession(session({ firstIndex: 50 }), KEY, undefined, undefined, replace)
    ).rejects.toMatchObject({ why: expect.stringContaining('rewritten') });
    expect((await storage.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
  });

  it('reads an IV that is not text as no IV, on the read and on the replacement alike', async () => {
    const storage = await sqlite();
    await storage.saveGraineSession(session({ firstIndex: 70 }), KEY);
    // A column holding no text (a blob; an integer would be stored as text by the column's TEXT
    // affinity): what `sealedIvB64` reads as "no IV", the write must match too.
    engineOfLast.prepare("UPDATE graine SET iv = x'0102'").run();
    expect(await storage.readGraineSession('sess-1', KEY)).toEqual({
      kind: 'unreadable',
      ivB64: null,
    });
    await storage.saveGraineSession(session({ firstIndex: 10 }), KEY, undefined, undefined, {
      kind: 'unreadable',
      ivWas: null,
    });
    expect(await storage.getGraineSession('sess-1', KEY)).toEqual(session({ firstIndex: 10 }));
  });

  it('takes the answer of a first save from the statement: a met row is a proven conflict', async () => {
    const storage = await sqlite();
    await storage.saveGraineSession(session({ firstIndex: 10 }), KEY);
    await expect(
      storage.saveGraineSession(session({ firstIndex: 50 }), KEY, undefined, undefined, {
        kind: 'absent',
      })
    ).rejects.toMatchObject({ why: expect.stringContaining('already held (floor 10)') });
    // The conflict changed nothing: the row is the first writer's, floor and seal.
    expect(await storage.getGraineSession('sess-1', KEY)).toEqual(session({ firstIndex: 10 }));
  });

  it('ACCUSES a first save the driver dropped, rather than calling it a purge to re-run on', async () => {
    const storage = await sqlite((sql) => sql.trimStart().startsWith('INSERT INTO graine'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const write = storage.saveGraineSession(session(), KEY, undefined, undefined, {
      kind: 'absent',
    });
    await expect(write).rejects.toBeInstanceOf(StoreWriteUnconfirmedError);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('dropped the statement'));
    error.mockRestore();
  });
});
