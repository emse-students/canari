/**
 * Every conversation column an upsert writes survives a save and a merge on SQLite.
 *
 * `saveConversation` is an `INSERT OR REPLACE`: a column its statement does not name is written NULL
 * on every save, silently. v16 added `server_read_watermarks` and v17 `started_at` in two pull
 * requests that each named only its own, so this reads both back through `SqliteStorage.init` run for
 * real against `node:sqlite` - the production schema and statements, not copies of them.
 */
import { SqliteStorage } from './sqlite';
import type { ConversationMeta } from './types';

let n = 0;

async function initialisedSqlite() {
  // Reached through `process.getBuiltinModule`, never an `import`: the test environment is a
  // browser one, and Vite refuses to bundle a Node built-in named in an import.
  const engine = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(':memory:');
  /** The plugin binds `$n`; `?n` is the same positional parameter for `node:sqlite`. */
  const positional = (sql: string) => sql.replace(/\$(\d+)/g, '?$1');
  const db = {
    execute: async (sql: string, params: unknown[] = []) => {
      engine.prepare(positional(sql)).run(...(params as never[]));
    },
    select: async (sql: string, params: unknown[] = []) =>
      engine.prepare(positional(sql)).all(...(params as never[])),
    close: async () => undefined,
  };
  vi.doMock('@tauri-apps/plugin-sql', () => ({ default: { load: async () => db } }));
  const storage = new SqliteStorage(`sqlite-conversation-columns-${n++}`);
  await storage.init();
  return storage;
}

const STARTED_AT = 1_790_000_000_000;
const SERVER_MARKS = { alice: 1_790_000_100_000 };

const conversation = (id: string): ConversationMeta => ({
  id,
  name: 'Group',
  lifecycle: 'active',
  updatedAt: 1,
  serverReadWatermarks: SERVER_MARKS,
  startedAt: STARTED_AT,
});

describe('SqliteStorage - the conversation columns v16 and v17 added', () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-sql');
  });

  it('saveConversation writes both server_read_watermarks and started_at, and a re-save keeps both', async () => {
    const storage = await initialisedSqlite();
    await storage.saveConversation(conversation('g1'));
    // A second save is the REPLACE that would null whichever column its statement left out.
    await storage.saveConversation({ ...conversation('g1'), name: 'Renamed' });

    const row = await storage.getConversation('g1');
    expect(row?.name).toBe('Renamed');
    expect(row?.serverReadWatermarks).toEqual(SERVER_MARKS);
    expect(row?.startedAt).toBe(STARTED_AT);
  });

  it('mergeConversation writes both columns for a row it inserts', async () => {
    const storage = await initialisedSqlite();
    await storage.mergeConversation(conversation('g2'));

    const row = await storage.getConversation('g2');
    expect(row?.serverReadWatermarks).toEqual(SERVER_MARKS);
    expect(row?.startedAt).toBe(STARTED_AT);
  });
});

describe('SqliteStorage - the dated group name v21 added (`name_at`, groupName.ts)', () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-sql');
  });

  const NAME_AT = 1_790_000_200_000;

  it('a save and a merge keep the date beside the name, and a row with none reads none', async () => {
    const storage = await initialisedSqlite();
    await storage.saveConversation({ ...conversation('g3'), name: 'Les ROOTz', nameAt: NAME_AT });
    await storage.mergeConversation({ ...conversation('g4'), nameAt: NAME_AT });
    await storage.saveConversation(conversation('g5'));

    expect(await storage.getConversation('g3')).toMatchObject({
      name: 'Les ROOTz',
      nameAt: NAME_AT,
    });
    expect((await storage.getConversation('g4'))?.nameAt).toBe(NAME_AT);
    expect((await storage.getConversation('g5'))?.nameAt).toBeUndefined();
    await storage.saveConversation({
      ...conversation('g6'),
      nameAt: NAME_AT,
      nameSync: {
        pending: { name: 'B', messageId: 'm1', sentAt: NAME_AT, over: { name: 'A', at: NAME_AT } },
      },
    });
    expect((await storage.getConversation('g6'))?.nameSync).toEqual({
      pending: { name: 'B', messageId: 'm1', sentAt: NAME_AT, over: { name: 'A', at: NAME_AT } },
    });
    expect((await storage.getConversation('g5'))?.nameSync).toBeUndefined();
  });
});

describe("SqliteStorage - the dated name's rank v22 added, on a store already stamped 22", () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-sql');
    vi.restoreAllMocks();
  });

  const NAME_AT = 1_790_000_300_000;

  it('a store stamped 22 WITHOUT the rank columns (an earlier head of #3888) gets them on open, and saves', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const engine = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(':memory:');
    const positional = (sql: string) => sql.replace(/\$(\d+)/g, '?$1');
    const db = {
      execute: async (sql: string, params: unknown[] = []) => {
        engine.prepare(positional(sql)).run(...(params as never[]));
      },
      select: async (sql: string, params: unknown[] = []) =>
        engine.prepare(positional(sql)).all(...(params as never[])),
      close: async () => undefined,
    };
    vi.doMock('@tauri-apps/plugin-sql', () => ({ default: { load: async () => db } }));
    await new SqliteStorage(`sqlite-rank-in-place-${n++}`).init();
    // What an earlier head left: stamped 22 with only the first rank column.
    engine.exec('ALTER TABLE conversations DROP COLUMN name_rename_at');
    engine.exec('ALTER TABLE conversations DROP COLUMN name_renamed_by');
    expect(engine.prepare('PRAGMA user_version').get()).toEqual({ user_version: 23 });

    const reopened = new SqliteStorage(`sqlite-rank-in-place-${n++}`);
    await reopened.init();
    await reopened.saveConversation({
      ...conversation('g7'),
      nameAt: NAME_AT,
      nameRenamedBy: 'alice',
    });
    await reopened.saveConversation({
      ...conversation('g8'),
      nameAt: NAME_AT,
      nameFromStatement: true,
      nameRenameAt: NAME_AT - 5,
    });
    expect(await reopened.getConversation('g7')).toMatchObject({ nameRenamedBy: 'alice' });
    expect(await reopened.getConversation('g8')).toMatchObject({
      nameFromStatement: true,
      nameRenameAt: NAME_AT - 5,
    });
  });
});

describe('SqliteStorage - the kind of "Mes notes"', () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-sql');
    vi.restoreAllMocks();
  });

  it('a self row keeps its kind through a save, a re-save and a merge; any other row has none', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const storage = await initialisedSqlite();
    await storage.saveConversation({ ...conversation('n1'), name: '', kind: 'self' });
    await storage.saveConversation({ ...conversation('n1'), name: '', kind: 'self', updatedAt: 2 });
    await storage.mergeConversation({ ...conversation('n2'), name: '', kind: 'self' });
    await storage.saveConversation(conversation('g1'));

    expect((await storage.getConversation('n1'))?.kind).toBe('self');
    expect((await storage.getConversation('n2'))?.kind).toBe('self');
    expect(await storage.getConversation('g1')).not.toHaveProperty('kind');
  });
});

describe("SqliteStorage - the server's newest visible frame time", () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-sql');
    vi.restoreAllMocks();
  });

  it('round-trips through a save and a merge; a row that never stated one has none', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const storage = await initialisedSqlite();
    await storage.saveConversation({ ...conversation('g1'), serverLastMessageAt: 900 });
    await storage.mergeConversation({ ...conversation('g2'), serverLastMessageAt: 800 });
    await storage.saveConversation(conversation('g3'));

    expect((await storage.getConversation('g1'))?.serverLastMessageAt).toBe(900);
    expect((await storage.getConversation('g2'))?.serverLastMessageAt).toBe(800);
    expect(await storage.getConversation('g3')).not.toHaveProperty('serverLastMessageAt');
  });
});

describe('SqliteStorage - the "deleted here" mark (`deleted_conversations`)', () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-sql');
  });

  it('a delete sets it, the removed stub keeps it, a return clears it, and an account reset takes it', async () => {
    const storage = await initialisedSqlite();
    await storage.saveConversation(conversation('g1'));
    expect(await storage.wasConversationDeleted('g1')).toBe(false);

    await storage.deleteConversation('g1');
    expect(await storage.wasConversationDeleted('g1')).toBe(true);

    // The stub the mirror recreates for a shade reply is the deletion's own trace, not a return.
    await storage.mergeConversation({ ...conversation('g1'), lifecycle: 'removed' });
    expect(await storage.wasConversationDeleted('g1')).toBe(true);

    // The member in it again (a Welcome writing the row): the mark ends.
    await storage.saveConversation(conversation('g1'));
    expect(await storage.wasConversationDeleted('g1')).toBe(false);

    await storage.deleteConversation('g1');
    await storage.clear().catch(() => undefined);
    expect(await storage.wasConversationDeleted('g1')).toBe(false);
  });
});

describe('SqliteStorage - the admission instant (`admitted_at`)', () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-sql');
  });

  const ADMITTED_AT = 1_790_000_400_000;

  it('a save and a merge keep admittedAt, a re-save keeps it, and a row with none reads none', async () => {
    const storage = await initialisedSqlite();
    await storage.saveConversation({ ...conversation('a1'), admittedAt: ADMITTED_AT });
    await storage.saveConversation({
      ...conversation('a1'),
      name: 'Renamed',
      admittedAt: ADMITTED_AT,
    });
    await storage.mergeConversation({ ...conversation('a2'), admittedAt: ADMITTED_AT });
    await storage.saveConversation(conversation('a3'));

    expect((await storage.getConversation('a1'))?.admittedAt).toBe(ADMITTED_AT);
    expect((await storage.getConversation('a2'))?.admittedAt).toBe(ADMITTED_AT);
    expect((await storage.getConversation('a3'))?.admittedAt).toBeUndefined();
  });
});

describe('SqliteStorage - the neutral placeholder marker (`neutral_placeholder`)', () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-sql');
  });

  it('a save and a merge keep the marker, a re-save without it clears it, and a row with none reads none', async () => {
    const storage = await initialisedSqlite();
    await storage.saveConversation({ ...conversation('n1'), neutralPlaceholder: true });
    await storage.mergeConversation({ ...conversation('n2'), neutralPlaceholder: true });
    await storage.saveConversation(conversation('n3'));

    expect((await storage.getConversation('n1'))?.neutralPlaceholder).toBe(true);
    expect((await storage.getConversation('n2'))?.neutralPlaceholder).toBe(true);
    expect((await storage.getConversation('n3'))?.neutralPlaceholder).toBeUndefined();

    await storage.saveConversation(conversation('n1'));
    expect((await storage.getConversation('n1'))?.neutralPlaceholder).toBeUndefined();
  });
});

describe('SqliteStorage - the encrypted group picture (`image_ref`, `image_at`, groupImage.ts)', () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-sql');
  });

  const REF = { key: 'a'.repeat(64), iv: 'b'.repeat(24), mimeType: 'image/jpeg', size: 512 };
  const IMAGE_AT = 1_790_000_400_000;

  it('a save, a re-save and a merge keep the id, the key material and the date together', async () => {
    const storage = await initialisedSqlite();
    const sealed = { ...conversation('g8'), imageMediaId: 'pic', imageRef: REF, imageAt: IMAGE_AT };
    await storage.saveConversation(sealed);
    await storage.saveConversation({ ...sealed, name: 'Renamed' });
    await storage.mergeConversation({ ...sealed, id: 'g9' });
    await storage.saveConversation(conversation('g10'));

    expect(await storage.getConversation('g8')).toMatchObject({
      name: 'Renamed',
      imageMediaId: 'pic',
      imageRef: REF,
      imageAt: IMAGE_AT,
    });
    expect(await storage.getConversation('g9')).toMatchObject({ imageRef: REF, imageAt: IMAGE_AT });
    const none = await storage.getConversation('g10');
    expect(none?.imageRef).toBeUndefined();
    expect(none?.imageAt).toBeUndefined();
  });

  it('a dated REMOVAL keeps its date and drops a key that names no picture', async () => {
    const storage = await initialisedSqlite();
    await storage.saveConversation({
      ...conversation('g11'),
      imageMediaId: null,
      imageRef: REF,
      imageAt: IMAGE_AT,
    });
    const row = await storage.getConversation('g11');
    expect(row?.imageAt).toBe(IMAGE_AT);
    expect(row?.imageRef).toBeUndefined();
  });
});
