import type { EntityManager } from 'typeorm';

/** What a journal row of a Lydia account records (migration 244, `lydia_account_events`). */
export type LydiaAccountEventKind =
  | 'webhook'
  | 'readiness-ready'
  | 'readiness-refused'
  | 'manual-validation'
  | 'check'
  | 'key-changed';

/** Every kind of journal row, in the order the screen lists them. */
export const LYDIA_ACCOUNT_EVENT_KINDS: readonly LydiaAccountEventKind[] = [
  'webhook',
  'readiness-ready',
  'readiness-refused',
  'manual-validation',
  'check',
  'key-changed',
];

/**
 * The kinds that are FOLDED: one row per (account, kind, result) carrying a count, the first and the
 * last time seen (unique index `lydia_account_events_folded`). A repeated message can neither grow
 * the table nor push the other facts out of the screen.
 */
// A folded kind carries no other varying column (no code, sentence, actor or last4): the upsert below
// refreshes only count and at, and the unique index is its whole identity.
const FOLDED_KINDS: readonly LydiaAccountEventKind[] = ['webhook', 'check'];

/** One journal row to append. Never carries a secret value: `last4` is the only trace of a key. */
export interface LydiaAccountEvent {
  vendorToken: string;
  associationId?: string | null;
  kind: LydiaAccountEventKind;
  result?: string | null;
  code?: string | null;
  sentence?: string | null;
  actor?: string | null;
  last4?: string | null;
}

/** Lydia's own error code behind a refusal cause (error 5, 2701 or 102 on a real `request/do`). */
export const LYDIA_REFUSAL_CODES: Readonly<Record<string, string>> = {
  'request-refused': '5',
  'request-blocked': '2701',
  // 1:1: only 102 is mapped (103 was never seen on request/do), so this IS the code Lydia answered.
  'request-key-invalid': '102',
};

/**
 * Appends a fact to the journal of a Lydia account, in the caller's transaction when it has one.
 * A folded kind (webhook, check) UPSERTS: a repeat of the same (account, kind, result) bumps the
 * count and the last-seen time of ONE row; every other kind INSERTs one row per real event.
 */
export async function appendLydiaAccountEvent(
  manager: Pick<EntityManager, 'query'>,
  e: LydiaAccountEvent
): Promise<void> {
  const folded = FOLDED_KINDS.includes(e.kind);
  await manager.query(
    `INSERT INTO lydia_account_events ("vendorToken", "associationId", kind, result, code, sentence, actor, last4)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)${
       folded
         ? `
     ON CONFLICT ("vendorToken", kind, (COALESCE(result, ''))) WHERE kind IN ('webhook', 'check')
     DO UPDATE SET count = lydia_account_events.count + 1, at = now()`
         : ''
     }`,
    [
      e.vendorToken,
      e.associationId ?? null,
      e.kind,
      e.result ?? null,
      e.code ?? null,
      e.sentence ?? null,
      e.actor ?? null,
      e.last4 ?? null,
    ]
  );
}
