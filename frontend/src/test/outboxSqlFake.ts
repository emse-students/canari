/**
 * The slice of Tauri's SQL plugin the OUTBOX statements of `SqliteStorage` use, over a Map - so a
 * test drives the REAL storage class (its codec, its blob store, its write order) and can inject a
 * failure or a kill at any one statement. Shared by the blob-store suite and the RC-5 outbox suite.
 */
import type { SqliteStorage } from '$lib/db/sqlite';
import { OUTBOX_COLUMNS } from '$lib/db/sqliteBatch';

/** A row as the `outbox` table holds it. */
export type FakeOutboxRow = Record<string, any>;

/** One row from its thirteen parameters, in `outboxInsertSql`'s column order. */
function rowOf(params: unknown[]): FakeOutboxRow {
  const [
    id,
    conv,
    sent,
    kind,
    status,
    attempts,
    last,
    next,
    serverErrors,
    unavailableAnswers,
    created,
    iv,
    cipher,
  ] = params;
  return {
    id,
    conversation_id: conv,
    sent_at: sent,
    kind,
    status,
    attempts,
    last_attempt_at: last,
    next_attempt_at: next,
    server_errors: serverErrors,
    unavailable_answers: unavailableAnswers,
    created_at: created,
    iv,
    cipher_text: cipher,
  };
}

/** Rows in the queue's order: `sent_at`, then id. */
function sorted(list: FakeOutboxRow[]): FakeOutboxRow[] {
  return list.sort((a, b) => a.sent_at - b.sent_at || String(a.id).localeCompare(String(b.id)));
}

/** The fake database, its rows, and every statement it was handed (for byte budgets). */
export function fakeOutboxSql() {
  const rows = new Map<string, FakeOutboxRow>();
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    async execute(sql: string, params: any[] = []) {
      executed.push({ sql, params });
      if (
        sql.includes(
          'UPDATE outbox SET conversation_id = $2, next_attempt_at = 0 WHERE conversation_id'
        )
      ) {
        // `moveOutboxEntries`: every row of the group re-addressed, its held clock cleared, in ONE statement.
        let moved = 0;
        for (const row of rows.values()) {
          if (row.conversation_id !== params[0]) continue;
          row.conversation_id = params[1];
          row.next_attempt_at = 0;
          moved++;
        }
        return { rowsAffected: moved };
      }
      if (sql.includes('UPDATE outbox SET conversation_id')) {
        // The merge's whole-row rewrite (`OUTBOX_UPDATE_ROW_SQL`): only a row still there.
        const row = rows.get(params[0]);
        if (!row) return { rowsAffected: 0 };
        rows.set(params[0], { ...rowOf(params), id: params[0] });
        return { rowsAffected: 1 };
      }
      if (sql.includes('INSERT OR REPLACE INTO outbox')) {
        // ONE STATEMENT, ONE OR SEVERAL ROWS (a chat-reel take and its sends, `outboxInsertSql`):
        // the parameters come in groups of the thirteen columns, all applied or none.
        for (let at = 0; at < params.length; at += OUTBOX_COLUMNS) {
          const row = rowOf(params.slice(at, at + OUTBOX_COLUMNS));
          rows.set(row.id, row);
        }
      } else if (sql.includes('DELETE FROM outbox WHERE id')) {
        rows.delete(params[0]);
      } else if (sql.includes('UPDATE outbox SET')) {
        // COALESCE($n, column): a null parameter keeps the column.
        const row = rows.get(params[0]);
        if (row) {
          row.status = params[1] ?? row.status;
          row.attempts = params[2] ?? row.attempts;
          row.last_attempt_at = params[3] ?? row.last_attempt_at;
          row.next_attempt_at = params[4] ?? row.next_attempt_at;
          row.server_errors = params[5] ?? row.server_errors;
          row.unavailable_answers = params[6] ?? row.unavailable_answers;
        }
      }
      return { rowsAffected: 1 };
    },
    async select(sql: string, params: any[] = []) {
      if (sql.includes('SELECT conversation_id FROM outbox WHERE id')) {
        const r = rows.get(params[0]);
        return r ? [{ conversation_id: r.conversation_id }] : [];
      }
      if (sql.includes('SELECT id FROM outbox WHERE conversation_id = $1 ORDER BY sent_at')) {
        return sorted([...rows.values()].filter((r) => r.conversation_id === params[0])).map(
          (r) => ({
            id: r.id,
          })
        );
      }
      if (sql.includes('SELECT id FROM outbox WHERE id')) {
        return rows.has(params[0]) ? [{ id: params[0] }] : [];
      }
      if (sql.includes('SELECT id FROM outbox')) return [...rows.keys()].map((id) => ({ id }));
      if (sql.includes('SELECT kind FROM outbox')) {
        const r = rows.get(params[0]);
        return r ? [{ kind: r.kind }] : [];
      }
      if (sql.includes('SELECT * FROM outbox WHERE id')) {
        const r = rows.get(params[0]);
        return r ? [r] : [];
      }
      if (sql.includes('FROM outbox WHERE conversation_id <> $1 ORDER BY sent_at')) {
        // The light queue read: a media row's ciphertext is not selected, a record not at all.
        return sorted([...rows.values()].filter((r) => r.conversation_id !== params[0])).map((r) =>
          r.kind === 'media' ? { ...r, iv: null, cipher_text: null } : { ...r }
        );
      }
      if (sql.includes('SELECT * FROM outbox WHERE conversation_id = $1')) {
        return sorted([...rows.values()].filter((r) => r.conversation_id === params[0])).map(
          (r) => ({ ...r })
        );
      }
      throw new Error(`unexpected select: ${sql}`);
    },
  };
  return { db, rows, executed };
}

/**
 * Puts {@link fakeOutboxSql} under a real `SqliteStorage` the TEST constructed (its blobs stay in
 * fake-IndexedDB). The caller constructs it: `backendChoice.test.ts` allows naming a backend in a
 * test file and nowhere else.
 */
export function attachFakeOutboxSql(storage: SqliteStorage) {
  const sql = fakeOutboxSql();
  (storage as unknown as { db: unknown }).db = sql.db;
  return sql;
}
