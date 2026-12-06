/**
 * The Graine session store, exercised against the REAL IndexedDB backend.
 *
 * What holds the two backends together is the shared codec every method on both sides goes through
 * (`graineCodec`), covered below on its own; the SQLite half of the outbound count's
 * compare-and-swap is run for real over `node:sqlite` in `graineStoreSqlite.test.ts`.
 */
// happy-dom ships no IndexedDB, so the backend is given a real one rather than a mock: these
// tests then exercise the actual cursors, indexes and version migration, which is the only part
// a hand-written double would get wrong silently.
import 'fake-indexeddb/auto';
import { IndexedDbStorage } from './indexeddb';
import {
  decodeGraineSession,
  encodeGraineSensitive,
  graineClearColumns,
  byNewestSession,
} from './graineCodec';
import { decryptData } from '$lib/encryption';
import { StoreWriteRefusedError, type StoredGraineSession } from './types';

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const OTHER_KEY = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=';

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

let dbCounter = 0;

async function freshStorage(): Promise<IndexedDbStorage> {
  const storage = new IndexedDbStorage(`graine-test-${dbCounter++}`);
  await storage.init();
  return storage;
}

describe('Graine sessions in IndexedDB', () => {
  it('round-trips a session through encryption', async () => {
    const storage = await freshStorage();
    const s = session();
    await storage.saveGraineSession(s, KEY);

    expect(await storage.getGraineSession('sess-1', KEY)).toEqual(s);
  });

  it('a write whose condition stopped holding during its encrypt is refused, typed, and never lands', async () => {
    const storage = await freshStorage();
    await storage.saveGraineSession(session({ sentCount: 5 }), KEY);
    // The condition (this tab leads) holds when the write is asked and is gone by the put - the
    // lead left inside the encrypt's await.
    let leads = true;
    const write = storage.saveGraineSession(session({ sentCount: 2 }), KEY, () => leads);
    leads = false;
    await expect(write).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect((await storage.getGraineSession('sess-1', KEY))?.sentCount).toBe(5);
    // Held at the put: written.
    await storage.saveGraineSession(session({ sentCount: 6 }), KEY, () => true);
    expect((await storage.getGraineSession('sess-1', KEY))?.sentCount).toBe(6);
  });

  it('a compare-and-swap write lands only while the stored count is the one it was read at', async () => {
    const storage = await freshStorage();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await storage.saveGraineSession(session({ sentCount: 5 }), KEY);

    // Read at 3, the row says 5: another writer reserved since. Refused, typed, nothing written.
    const stale = storage.saveGraineSession(session({ sentCount: 4 }), KEY, undefined, 3);
    await expect(stale).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect((await storage.getGraineSession('sess-1', KEY))?.sentCount).toBe(5);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('moved from 3 to 5'));

    // A row gone since the read (a purge) is not brought back by the swap.
    const gone = storage.saveGraineSession(
      session({ sessionId: 'sess-2', sentCount: 1 }),
      KEY,
      undefined,
      0
    );
    await expect(gone).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect(await storage.getGraineSession('sess-2', KEY)).toBeNull();

    // Read at the count the row still carries: written.
    await storage.saveGraineSession(session({ sentCount: 6 }), KEY, () => true, 5);
    expect((await storage.getGraineSession('sess-1', KEY))?.sentCount).toBe(6);
    error.mockRestore();
  });

  it('a floor compare-and-swap lands only on a received row still at the floor it was read at', async () => {
    const storage = await freshStorage();
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await storage.saveGraineSession(session({ firstIndex: 10 }), KEY);

    // Read at 50, the row says 10: another writer lowered it since. Refused, nothing written.
    const late = storage.saveGraineSession(session({ firstIndex: 40 }), KEY, undefined, undefined, {
      kind: 'floor',
      floorWas: 50,
    });
    await expect(late).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect((await storage.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
    expect(info).not.toHaveBeenCalled();

    // A row this device minted is never overwritten by a copy, whatever its floor.
    await storage.saveGraineSession(session({ sessionId: 'sess-own', sentCount: 3 }), KEY);
    const own = storage.saveGraineSession(
      session({ sessionId: 'sess-own' }),
      KEY,
      undefined,
      undefined,
      { kind: 'floor', floorWas: 0 }
    );
    await expect(own).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect((await storage.getGraineSession('sess-own', KEY))?.sentCount).toBe(3);

    // A row gone since the read is not brought back.
    const gone = storage.saveGraineSession(
      session({ sessionId: 'sess-2' }),
      KEY,
      undefined,
      undefined,
      { kind: 'floor', floorWas: 0 }
    );
    await expect(gone).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect(await storage.getGraineSession('sess-2', KEY)).toBeNull();

    // Read at the floor the row still carries: written.
    await storage.saveGraineSession(session({ firstIndex: 0 }), KEY, undefined, undefined, {
      kind: 'floor',
      floorWas: 10,
    });
    expect((await storage.getGraineSession('sess-1', KEY))?.firstIndex).toBe(0);
    info.mockRestore();
  });

  it('a first save lands only while no row holds the session', async () => {
    const storage = await freshStorage();
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const absent = { kind: 'absent' } as const;

    await storage.saveGraineSession(session({ firstIndex: 10 }), KEY, undefined, undefined, absent);
    expect((await storage.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);

    // Another writer admitted it first: refused, typed, nothing written over its floor.
    const second = storage.saveGraineSession(
      session({ firstIndex: 50 }),
      KEY,
      undefined,
      undefined,
      absent
    );
    await expect(second).rejects.toBeInstanceOf(StoreWriteRefusedError);
    expect((await storage.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
    expect(info).not.toHaveBeenCalled();
    info.mockRestore();
  });

  it('carries the reason of a refusal on its type', async () => {
    const storage = await freshStorage();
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
    const storage = await freshStorage();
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

  it('answers a failure that may pass as a failure, never as a row it may replace', async () => {
    const storage = await freshStorage();
    await storage.saveGraineSession(session({ firstIndex: 10 }), KEY);
    // The engine fails for a reason that is not the tag: the row is readable, the read is not done.
    const decrypt = vi
      .spyOn(crypto.subtle, 'decrypt')
      .mockRejectedValueOnce(new Error('the engine is busy'));
    await expect(storage.readGraineSession('sess-1', KEY)).rejects.toThrow('the engine is busy');
    decrypt.mockRestore();
    expect(await storage.readGraineSession('sess-1', KEY)).toEqual({
      kind: 'held',
      session: session({ firstIndex: 10 }),
    });
  });

  it('refuses to import a row with no IV, and replaces one only while it still has none', async () => {
    const name = `graine-test-${dbCounter++}`;
    const storage = new IndexedDbStorage(name);
    await storage.init();
    const bare = {
      ...graineClearColumns(session()),
      iv: new Uint8Array(0),
      cipherText: new Uint8Array(8),
    };
    await expect(storage.importEncryptedGraineRow(bare)).rejects.toMatchObject({
      why: 'it carries no IV',
    });
    // Corruption the store's own writes cannot make, put on the database itself.
    const raw = await new Promise<IDBDatabase>((resolve, reject) => {
      // The database the store opens for a user id (`IndexedDbStorage`'s constructor).
      const open = indexedDB.open(`CanariDB_${name}`);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = raw.transaction('graine', 'readwrite');
      tx.objectStore('graine').put(bare);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    raw.close();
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

  it('round-trips the distribution frame a sender keeps with its session', async () => {
    const storage = await freshStorage();
    const s = session({
      sentCount: 3,
      distributionFrame: { groupId: 'g-1', protoB64: 'ZnJhbWU=' },
    });
    await storage.saveGraineSession(s, KEY);

    expect(await storage.getGraineSession('sess-1', KEY)).toEqual(s);
  });

  it('lists a channel newest first', async () => {
    const storage = await freshStorage();
    await storage.saveGraineSession(session({ sessionId: 'old', createdAt: 1000 }), KEY);
    await storage.saveGraineSession(session({ sessionId: 'new', createdAt: 3000 }), KEY);
    await storage.saveGraineSession(session({ sessionId: 'mid', createdAt: 2000 }), KEY);
    // A session of ANOTHER channel, which the channel read must not return.
    await storage.saveGraineSession(session({ sessionId: 'elsewhere', channelId: 'c2' }), KEY);

    const got = await storage.getGraineSessions('c1', KEY);

    expect(got.map((s) => s.sessionId)).toEqual(['new', 'mid', 'old']);
  });

  it('skips a seed sealed under another key rather than losing the batch', async () => {
    const storage = await freshStorage();
    await storage.saveGraineSession(session({ sessionId: 'readable' }), KEY);
    await storage.saveGraineSession(session({ sessionId: 'foreign' }), OTHER_KEY);

    const got = await storage.getGraineSessions('c1', KEY);

    expect(got.map((s) => s.sessionId)).toEqual(['readable']);
  });

  it('counts the ROWS of a community, the ones its key cannot open included - "nothing opened" is not "nothing held"', async () => {
    const storage = await freshStorage();
    await storage.saveGraineSession(session({ sessionId: 'foreign-1' }), OTHER_KEY);
    await storage.saveGraineSession(session({ sessionId: 'foreign-2' }), OTHER_KEY);
    await storage.saveGraineSession(session({ sessionId: 'elsewhere', workspaceId: 'w2' }), KEY);

    // What a history answer reads before claiming "I hold nothing" (section 24): the decoded list is
    // empty, the store is not.
    expect(await storage.getGraineSessionsForWorkspace('w1', KEY)).toEqual([]);
    expect(await storage.countGraineSessionsForWorkspace('w1')).toBe(2);
    expect(await storage.countGraineSessionsForWorkspace('w3')).toBe(0);
  });

  it('purges a community and reports how many it erased', async () => {
    const storage = await freshStorage();
    await storage.saveGraineSession(session({ sessionId: 'a', workspaceId: 'w1' }), KEY);
    await storage.saveGraineSession(session({ sessionId: 'b', workspaceId: 'w1' }), KEY);
    await storage.saveGraineSession(session({ sessionId: 'c', workspaceId: 'w2' }), KEY);

    expect(await storage.deleteGraineSessionsForWorkspace('w1')).toBe(2);
    expect(await storage.getGraineSession('a', KEY)).toBeNull();
    expect(await storage.getGraineSession('c', KEY)).not.toBeNull();
  });

  it('purges without the device key - which is what makes a purge at logout possible', async () => {
    const storage = await freshStorage();
    await storage.saveGraineSession(session({ sessionId: 'a' }), KEY);

    // No key passed, and none needed: the clear columns carry the community.
    expect(await storage.deleteGraineSessionsForWorkspace('w1')).toBe(1);
  });

  it('drops named sessions across communities, counting only what was really there', async () => {
    const storage = await freshStorage();
    await storage.saveGraineSession(session({ sessionId: 'a', workspaceId: 'w1' }), KEY);
    await storage.saveGraineSession(session({ sessionId: 'b', workspaceId: 'w2' }), KEY);
    await storage.saveGraineSession(session({ sessionId: 'c', workspaceId: 'w1' }), KEY);

    // The retention sweep works one SESSION at a time, in communities the device still belongs to,
    // so the scope crosses workspaces on purpose. 'ghost' names nothing: an allowed request, but
    // counting it would overstate every sweep that ran after a partial failure.
    expect(await storage.deleteGraineSessions(['a', 'b', 'ghost'])).toBe(2);
    expect(await storage.getGraineSession('a', KEY)).toBeNull();
    expect(await storage.getGraineSession('b', KEY)).toBeNull();
    expect(await storage.getGraineSession('c', KEY)).not.toBeNull();
  });

  it('asks nothing of the store for an empty list', async () => {
    const storage = await freshStorage();
    await storage.saveGraineSession(session({ sessionId: 'a' }), KEY);

    expect(await storage.deleteGraineSessions([])).toBe(0);
    expect(await storage.getGraineSession('a', KEY)).not.toBeNull();
  });

  it('exports rows with the seed still sealed, and imports them back', async () => {
    const source = await freshStorage();
    await source.saveGraineSession(session(), KEY);

    const rows = await source.getAllEncryptedGraineRows();
    expect(rows).toHaveLength(1);
    // The export must not be a decryption: the seed leaves as ciphertext.
    const payload = await decryptData(rows[0]!.cipherText, rows[0]!.iv, KEY);
    expect((payload as { seedB64: string }).seedB64).toBe(session().seedB64);

    const target = await freshStorage();
    await target.importEncryptedGraineRow(rows[0]!);
    expect(await target.getGraineSession('sess-1', KEY)).toEqual(session());
  });

  it('import never overwrites a live row', async () => {
    const storage = await freshStorage();
    const live = session({ sentCount: 42 });
    await storage.saveGraineSession(live, KEY);
    const [row] = await storage.getAllEncryptedGraineRows();

    // The same session as the backup saw it, before this device sealed 42 messages with it.
    await storage.importEncryptedGraineRow({ ...row!, sentCount: 0 });

    expect((await storage.getGraineSession('sess-1', KEY))!.sentCount).toBe(42);
  });

  it('clear() erases the seeds too', async () => {
    const storage = await freshStorage();
    await storage.saveGraineSession(session(), KEY);

    await storage.clear();

    expect(await storage.getGraineSession('sess-1', KEY)).toBeNull();
  });
});

describe('graineCodec - the seam both backends share', () => {
  it('coerces what SQLite hands back as strings', () => {
    const decoded = decodeGraineSession(
      {
        sessionId: 'sess-1',
        workspaceId: 'w1',
        channelId: 'c1',
        senderId: 'u1',
        firstIndex: '0' as unknown as number,
        createdAt: '1700000000000' as unknown as number,
        sentCount: '7' as unknown as number,
      },
      { seedB64: 'abc' }
    );

    expect(decoded.firstIndex).toBe(0);
    expect(decoded.createdAt).toBe(1_700_000_000_000);
    expect(decoded.sentCount).toBe(7);
  });

  it('reads an absent sentCount as absent, not as zero', () => {
    const decoded = decodeGraineSession(graineClearColumns(session()), { seedB64: 'abc' });
    expect(decoded.sentCount).toBeUndefined();
  });

  it('survives a payload that lost its seed rather than throwing', () => {
    expect(decodeGraineSession(graineClearColumns(session()), {}).seedB64).toBe('');
    expect(decodeGraineSession(graineClearColumns(session()), null).seedB64).toBe('');
  });

  it('keeps the frame inside the SEALED half, never in a clear column', () => {
    const s = session({ distributionFrame: { groupId: 'g-1', protoB64: 'ZnJhbWU=' } });

    expect(JSON.stringify(graineClearColumns(s))).not.toContain('ZnJhbWU=');
    expect(encodeGraineSensitive(s).distributionFrame).toEqual(s.distributionFrame);
  });

  it('reads a malformed frame as absent, so the session rotates instead of sending a broken one', () => {
    for (const distributionFrame of [{ groupId: 'g-1' }, { protoB64: 7 }, 'frame', null]) {
      expect(
        decodeGraineSession(graineClearColumns(session()), { seedB64: 'abc', distributionFrame })
          .distributionFrame
      ).toBeUndefined();
    }
  });

  // Graine v2 (channel-encryption section 21): the v2 half rides in the SEALED payload - the session
  // secret must never reach a clear column - and a half-written block reads as v1-less, never as a
  // v2 session with nothing to verify against.
  it('keeps the v2 half sealed, round-trips it whole, and reads a partial one as absent', () => {
    const v2 = {
      minterDeviceId: 'dev-a',
      signingPublicKeyB64: 'cGs=',
      endorsementB64: 'ZW5k',
      signingSecretKeyB64: 'c2Vj',
    };
    const s = session({ v2 });

    expect(JSON.stringify(graineClearColumns(s))).not.toContain('c2Vj');
    const payload = encodeGraineSensitive(s);
    expect(decodeGraineSession(graineClearColumns(s), payload).v2).toEqual(v2);
    expect(
      decodeGraineSession(graineClearColumns(session()), { seedB64: 'abc' }).v2
    ).toBeUndefined();
    expect(
      decodeGraineSession(graineClearColumns(s), {
        seedB64: 'abc',
        v2: { minterDeviceId: 'dev-a', signingPublicKeyB64: 'cGs=' },
      }).v2
    ).toBeUndefined();
  });

  // The rotation anchor (graine-removal-tracker): sealed, since its fingerprint is derived from an
  // MLS secret, and all-or-nothing, since reuse across an epoch move rests on every field of it.
  it('keeps the rotation anchor sealed, round-trips it whole, and reads a partial one as absent', () => {
    const rotationAnchor = {
      runId: 'run-A',
      epochFingerprint: 'fp-secretish',
      redistributed: true,
    };
    const s = session({ rotationAnchor });

    expect(JSON.stringify(graineClearColumns(s))).not.toContain('fp-secretish');
    expect(
      decodeGraineSession(graineClearColumns(s), encodeGraineSensitive(s)).rotationAnchor
    ).toEqual(rotationAnchor);
    expect(
      decodeGraineSession(graineClearColumns(s), {
        seedB64: 'abc',
        rotationAnchor: { runId: 'run-A', epochFingerprint: 'fp' },
      }).rotationAnchor
    ).toBeUndefined();
  });

  it('orders ties by session id, so two devices keep the same sessions', () => {
    const a = session({ sessionId: 'aaa', createdAt: 5 });
    const b = session({ sessionId: 'bbb', createdAt: 5 });
    expect([b, a].sort(byNewestSession).map((s) => s.sessionId)).toEqual(['aaa', 'bbb']);
  });
});
