import type { EntityManager } from 'typeorm';

/** What a journal row of a Lydia account records (migration 244, `lydia_account_events`). */
export type LydiaAccountEventKind =
  | 'webhook'
  | 'readiness-ready'
  | 'readiness-refused'
  | 'manual-validation'
  | 'check'
  | 'key-changed';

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

/** Lydia's own error code behind a refusal cause (error 5 or 2701 on a real `request/do`). */
export const LYDIA_REFUSAL_CODES: Readonly<Record<string, string>> = {
  'request-refused': '5',
  'request-blocked': '2701',
};

/**
 * Appends a fact to the journal of a Lydia account, in the caller's transaction when it has one.
 * Append-only by construction: this is the only writer and it only INSERTs.
 */
export async function appendLydiaAccountEvent(
  manager: Pick<EntityManager, 'query'>,
  e: LydiaAccountEvent
): Promise<void> {
  await manager.query(
    `INSERT INTO lydia_account_events ("vendorToken", "associationId", kind, result, code, sentence, actor, last4)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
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
