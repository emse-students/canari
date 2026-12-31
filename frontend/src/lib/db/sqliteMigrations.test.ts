import {
  SCHEMA_VERSION,
  conversationAdmittedAtStatement,
  conversationNeutralPlaceholderStatement,
  conversationGroupImageStatements,
  conversationAwaitingAdmissionStatement,
  conversationNameAtStatement,
  conversationKindStatement,
  conversationNameRankStatements,
  conversationNameSyncStatement,
  conversationServerReadWatermarksStatement,
  conversationStartedAtStatement,
  isFreshDatabase,
  legacyBlobPurgeStatement,
  messageOrderColumnsStatements,
  outboxServerErrorsStatement,
  outboxUnavailableAnswersStatement,
} from './sqliteMigrations';

// Columns of `CREATE TABLE messages` as it stands since the deviceKeyB64 refactor (2c3ec6fe).
const CURRENT_MESSAGE_COLUMNS = ['id', 'conversation_id', 'timestamp', 'iv', 'cipher_text'];
// The same table before that refactor dropped `salt`.
const LEGACY_MESSAGE_COLUMNS = [...CURRENT_MESSAGE_COLUMNS, 'salt'];

describe('isFreshDatabase', () => {
  it('treats a database with no tables and no version as fresh', () => {
    expect(isFreshDatabase([], 0)).toBe(true);
  });

  it('does NOT treat a pre-migration-system database as fresh', () => {
    // The exact case the version alone cannot distinguish: user_version is 0 here too, but the
    // messages table already exists and carries rows that the migrations must still process.
    expect(isFreshDatabase(['conversations', 'messages'], 0)).toBe(false);
  });

  it('does not treat an already-migrated database as fresh', () => {
    expect(isFreshDatabase(['conversations', 'messages', 'outbox'], SCHEMA_VERSION)).toBe(false);
  });

  it('ignores unrelated tables when the messages table is absent', () => {
    // A half-created database (interrupted first launch) still has nothing to migrate.
    expect(isFreshDatabase(['conversations'], 0)).toBe(true);
  });
});

describe('legacyBlobPurgeStatement', () => {
  it('omits salt on the current schema', () => {
    // The regression: naming a dropped column made SQLite throw "no such column: salt" and sent
    // every fresh Tauri install to the IndexedDB fallback.
    const sql = legacyBlobPurgeStatement(CURRENT_MESSAGE_COLUMNS);
    expect(sql).not.toBeNull();
    expect(sql).not.toContain('salt');
    expect(sql).toContain("iv LIKE '[%'");
    expect(sql).toContain("cipher_text LIKE '[%'");
    expect(sql).toContain("typeof(iv) != 'text'");
  });

  it('still inspects salt on a legacy schema that has it', () => {
    expect(legacyBlobPurgeStatement(LEGACY_MESSAGE_COLUMNS)).toContain("salt LIKE '[%'");
  });

  it('returns null when none of the inspected columns exist', () => {
    expect(legacyBlobPurgeStatement(['id', 'conversation_id'])).toBeNull();
  });

  it('drops the typeof guard when iv itself is gone', () => {
    const sql = legacyBlobPurgeStatement(['id', 'cipher_text']);
    expect(sql).toBe("DELETE FROM messages WHERE cipher_text LIKE '[%'");
  });
});

/**
 * v13 -> v14 on a REAL in-memory SQLite (`node:sqlite`, reached through `process.getBuiltinModule`
 * as in `feedPages.test.ts`): rows queued before it read a run of 0, and a rerun does nothing.
 */
describe('outboxServerErrorsStatement (v14)', () => {
  const V13_OUTBOX = `CREATE TABLE outbox (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, sent_at INTEGER,
    kind TEXT, status TEXT, attempts INTEGER DEFAULT 0, last_attempt_at INTEGER, next_attempt_at INTEGER,
    created_at INTEGER, iv TEXT, cipher_text TEXT)`;
  const columnsOf = (engine: any): string[] =>
    engine
      .prepare('PRAGMA table_info(outbox)')
      .all()
      .map((c: { name: string }) => c.name);

  it('adds the column to an existing table, and its queued rows read 0', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const engine = new DatabaseSync(':memory:');
    engine.exec(V13_OUTBOX);
    engine.exec(
      "INSERT INTO outbox (id, conversation_id, kind, attempts) VALUES ('a', 'g', 'text', 7)"
    );

    const sql = outboxServerErrorsStatement(columnsOf(engine));
    expect(sql).not.toBeNull();
    engine.exec(sql!);

    expect(engine.prepare('SELECT server_errors, attempts FROM outbox').get()).toEqual({
      server_errors: 0,
      attempts: 7,
    });
    // Rerun: the column is there, nothing to do.
    expect(outboxServerErrorsStatement(columnsOf(engine))).toBeNull();
  });

  it('is a no-op on a fresh database, whose CREATE TABLE already has the column', () => {
    expect(outboxServerErrorsStatement(['id', 'attempts', 'server_errors'])).toBeNull();
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(14);
  });
});

/**
 * v14 -> v15 on a REAL in-memory SQLite: a stored conversation reads NULL - "not an ask" until the
 * next discovery says otherwise - and a rerun does nothing.
 */
describe('conversationAwaitingAdmissionStatement (v15)', () => {
  const columnsOf = (engine: any): string[] =>
    engine
      .prepare('PRAGMA table_info(conversations)')
      .all()
      .map((c: { name: string }) => c.name);

  it('adds the column to an existing conversations table, NULL on every row', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const engine = new DatabaseSync(':memory:');
    engine.exec(
      'CREATE TABLE conversations (id TEXT PRIMARY KEY, name TEXT NOT NULL, lifecycle TEXT, image_media_id TEXT)'
    );
    engine.exec(
      "INSERT INTO conversations (id, name, lifecycle) VALUES ('g1', 'Group', 'pending')"
    );

    const sql = conversationAwaitingAdmissionStatement(columnsOf(engine));
    expect(sql).not.toBeNull();
    engine.exec(sql!);

    expect(engine.prepare('SELECT awaiting_admission, lifecycle FROM conversations').get()).toEqual(
      {
        awaiting_admission: null,
        lifecycle: 'pending',
      }
    );
    // Rerun: the column is there, nothing to do.
    expect(conversationAwaitingAdmissionStatement(columnsOf(engine))).toBeNull();
  });

  it('is a no-op on a fresh database, whose CREATE TABLE already has the column', () => {
    expect(conversationAwaitingAdmissionStatement(['id', 'name', 'awaiting_admission'])).toBeNull();
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(15);
  });
});

describe('conversationServerReadWatermarksStatement (v16)', () => {
  it('adds the server-clock read marks to an existing conversations table, NULL on every row', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const engine = new DatabaseSync(':memory:');
    engine.exec(
      'CREATE TABLE conversations (id TEXT PRIMARY KEY, name TEXT NOT NULL, read_watermarks TEXT)'
    );
    engine.exec(
      `INSERT INTO conversations (id, name, read_watermarks) VALUES ('g1', 'Group', '{"me":5}')`
    );
    const columnsOf = () =>
      (engine.prepare('PRAGMA table_info(conversations)').all() as { name: string }[]).map(
        (c) => c.name
      );

    const sql = conversationServerReadWatermarksStatement(columnsOf());
    expect(sql).not.toBeNull();
    engine.exec(sql!);

    // The stamped marks are untouched: they keep covering what they covered (readState.ts).
    expect(
      engine.prepare('SELECT read_watermarks, server_read_watermarks FROM conversations').get()
    ).toEqual({ read_watermarks: '{"me":5}', server_read_watermarks: null });
    expect(conversationServerReadWatermarksStatement(columnsOf())).toBeNull();
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(16);
  });

  it('adds the order key and its pending flag to an existing messages table, only the ones it lacks', () => {
    expect(messageOrderColumnsStatements(CURRENT_MESSAGE_COLUMNS)).toEqual([
      'ALTER TABLE messages ADD COLUMN order_at INTEGER',
      'ALTER TABLE messages ADD COLUMN order_pending INTEGER',
    ]);
    expect(messageOrderColumnsStatements([...CURRENT_MESSAGE_COLUMNS, 'order_at'])).toEqual([
      'ALTER TABLE messages ADD COLUMN order_pending INTEGER',
    ]);
    expect(
      messageOrderColumnsStatements([...CURRENT_MESSAGE_COLUMNS, 'order_at', 'order_pending'])
    ).toEqual([]);
  });
});

/**
 * v16 -> v17 on a REAL in-memory SQLite: the group's start was declared persisted and SQLite dropped
 * it on every save. A stored conversation reads NULL - unknown until the next group sweep - and a
 * rerun does nothing.
 */
describe('conversationStartedAtStatement (v17)', () => {
  const columnsOf = (engine: any): string[] =>
    engine
      .prepare('PRAGMA table_info(conversations)')
      .all()
      .map((c: { name: string }) => c.name);

  it('adds the column to an existing conversations table, NULL on every row', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const engine = new DatabaseSync(':memory:');
    engine.exec(
      'CREATE TABLE conversations (id TEXT PRIMARY KEY, name TEXT NOT NULL, lifecycle TEXT, awaiting_admission INTEGER)'
    );
    engine.exec("INSERT INTO conversations (id, name, lifecycle) VALUES ('g1', 'Group', 'active')");

    const sql = conversationStartedAtStatement(columnsOf(engine));
    expect(sql).not.toBeNull();
    engine.exec(sql!);

    expect(engine.prepare('SELECT started_at, lifecycle FROM conversations').get()).toEqual({
      started_at: null,
      lifecycle: 'active',
    });
    expect(conversationStartedAtStatement(columnsOf(engine))).toBeNull();
  });

  it('is a no-op on a fresh database, whose CREATE TABLE already has the column', () => {
    expect(conversationStartedAtStatement(['id', 'name', 'started_at'])).toBeNull();
    expect(SCHEMA_VERSION).toBe(23);
  });
});

/**
 * v18 -> v19 on a REAL in-memory SQLite: a row queued before it reads 0 "not now" answers, and a
 * rerun does nothing.
 */
describe('outboxUnavailableAnswersStatement (v19)', () => {
  const V18_OUTBOX = `CREATE TABLE outbox (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, sent_at INTEGER,
    kind TEXT, status TEXT, attempts INTEGER DEFAULT 0, last_attempt_at INTEGER, next_attempt_at INTEGER,
    server_errors INTEGER DEFAULT 0, created_at INTEGER, iv TEXT, cipher_text TEXT)`;
  const columnsOf = (engine: any): string[] =>
    engine
      .prepare('PRAGMA table_info(outbox)')
      .all()
      .map((c: { name: string }) => c.name);

  it('adds the column to an existing table, and its queued rows read 0', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const engine = new DatabaseSync(':memory:');
    engine.exec(V18_OUTBOX);
    engine.exec(
      "INSERT INTO outbox (id, conversation_id, kind, server_errors) VALUES ('a', 'g', 'text', 2)"
    );

    const sql = outboxUnavailableAnswersStatement(columnsOf(engine));
    expect(sql).not.toBeNull();
    engine.exec(sql!);

    expect(engine.prepare('SELECT unavailable_answers, server_errors FROM outbox').get()).toEqual({
      unavailable_answers: 0,
      server_errors: 2,
    });
    expect(outboxUnavailableAnswersStatement(columnsOf(engine))).toBeNull();
  });

  it('is a no-op on a fresh database, whose CREATE TABLE already has the column', () => {
    expect(outboxUnavailableAnswersStatement(['id', 'unavailable_answers'])).toBeNull();
    expect(SCHEMA_VERSION).toBe(23);
  });
});

/** v20 -> v21 on a REAL in-memory SQLite: an existing row reads "never stated", and a rerun does nothing. */
describe('conversationNameAtStatement (v21)', () => {
  it('adds the column to an existing table, its rows read NULL, and is a no-op twice', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const engine = new DatabaseSync(':memory:');
    engine.exec(
      'CREATE TABLE conversations (id TEXT PRIMARY KEY, name TEXT NOT NULL, lifecycle TEXT)'
    );
    engine.exec("INSERT INTO conversations (id, name, lifecycle) VALUES ('g1', 'Group', 'active')");
    const columnsOf = (): string[] =>
      engine
        .prepare('PRAGMA table_info(conversations)')
        .all()
        .map((c) => String(c.name));

    const sql = conversationNameAtStatement(columnsOf());
    expect(sql).not.toBeNull();
    engine.exec(sql!);

    expect(engine.prepare('SELECT name, name_at FROM conversations').get()).toEqual({
      name: 'Group',
      name_at: null,
    });
    expect(conversationNameAtStatement(columnsOf())).toBeNull();
    const sync = conversationNameSyncStatement(columnsOf());
    expect(sync).not.toBeNull();
    engine.exec(sync!);
    expect(conversationNameSyncStatement(columnsOf())).toBeNull();
    // v22: the dated name's rank, NULL on arrival - a rename's, which every older dated name has.
    const rank = conversationNameRankStatements(columnsOf());
    expect(rank).toHaveLength(3);
    for (const add of rank) engine.exec(add);
    expect(
      engine
        .prepare('SELECT name_from_statement, name_rename_at, name_renamed_by FROM conversations')
        .get()
    ).toEqual({ name_from_statement: null, name_rename_at: null, name_renamed_by: null });
    expect(conversationNameRankStatements(columnsOf())).toEqual([]);
    // Every open: the kind of "Mes notes", NULL on arrival - an ordinary conversation.
    const kind = conversationKindStatement(columnsOf());
    expect(kind).not.toBeNull();
    engine.exec(kind!);
    expect(engine.prepare('SELECT kind FROM conversations').get()).toEqual({ kind: null });
    expect(conversationKindStatement(columnsOf())).toBeNull();
    expect(SCHEMA_VERSION).toBe(23);
  });
});

describe('conversationAdmittedAtStatement (added on every open)', () => {
  const columnsOf = (engine: any): string[] =>
    engine
      .prepare('PRAGMA table_info(conversations)')
      .all()
      .map((c: { name: string }) => c.name);

  it('adds the column to an existing table, NULL on every row, then is a no-op', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const engine = new DatabaseSync(':memory:');
    engine.exec('CREATE TABLE conversations (id TEXT PRIMARY KEY, name TEXT NOT NULL)');
    engine.exec("INSERT INTO conversations (id, name) VALUES ('g1', 'Group')");

    const sql = conversationAdmittedAtStatement(columnsOf(engine));
    expect(sql).not.toBeNull();
    engine.exec(sql!);

    expect(engine.prepare('SELECT admitted_at FROM conversations').get()).toEqual({
      admitted_at: null,
    });
    expect(conversationAdmittedAtStatement(columnsOf(engine))).toBeNull();
  });

  it('is a no-op on a fresh database, whose CREATE TABLE already has the column', () => {
    expect(conversationAdmittedAtStatement(['id', 'name', 'admitted_at'])).toBeNull();
  });
});

describe('conversationGroupImageStatements (added on every open)', () => {
  it('adds both columns to an existing table, NULL on every row (no picture statement read), then is a no-op', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const engine = new DatabaseSync(':memory:');
    engine.exec('CREATE TABLE conversations (id TEXT PRIMARY KEY, name TEXT NOT NULL)');
    engine.exec("INSERT INTO conversations (id, name) VALUES ('g1', 'Group')");
    const columnsOf = (): string[] =>
      engine
        .prepare('PRAGMA table_info(conversations)')
        .all()
        .map((c) => String(c.name));

    const owed = conversationGroupImageStatements(columnsOf());
    expect(owed).toHaveLength(2);
    for (const sql of owed) engine.exec(sql);

    expect(engine.prepare('SELECT image_ref, image_at FROM conversations').get()).toEqual({
      image_ref: null,
      image_at: null,
    });
    expect(conversationGroupImageStatements(columnsOf())).toEqual([]);
    // A store that has one of the two owes the other only.
    expect(conversationGroupImageStatements(['id', 'image_ref'])).toEqual([
      'ALTER TABLE conversations ADD COLUMN image_at INTEGER',
    ]);
  });
});

describe('conversationNeutralPlaceholderStatement (added on every open)', () => {
  it('adds the column to an existing table, NULL on every row (never a promotion candidate), then is a no-op', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const engine = new DatabaseSync(':memory:');
    engine.exec('CREATE TABLE conversations (id TEXT PRIMARY KEY, name TEXT NOT NULL)');
    engine.exec("INSERT INTO conversations (id, name) VALUES ('g1', 'Group')");
    const columnsOf = (): string[] =>
      engine
        .prepare('PRAGMA table_info(conversations)')
        .all()
        .map((c) => String(c.name));

    const sql = conversationNeutralPlaceholderStatement(columnsOf());
    expect(sql).not.toBeNull();
    engine.exec(sql!);

    expect(engine.prepare('SELECT neutral_placeholder FROM conversations').get()).toEqual({
      neutral_placeholder: null,
    });
    expect(conversationNeutralPlaceholderStatement(columnsOf())).toBeNull();
  });
});
