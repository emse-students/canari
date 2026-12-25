import { IsOptional } from 'class-validator';
import { BoundedString, NestedEach, StrictBody } from '../common/loose-body';

/**
 * The body of `POST /internal/account-erasure/replay`: the journal `GET journal` exported before a
 * backup restore. Every field is `@IsOptional()` - `parseErasureJournal` keeps its typed
 * `MALFORMED_ERASURE_JOURNAL` 400 and refuses a half-replay.
 *
 * Docker-network only (no nginx location, so the WAF never sees it) and called by
 * `restore-replay.ts` alone, which sends exactly the two lists. The lists are capped at
 * {@link ERASURE_JOURNAL_ENTRIES_MAX} each, far above the accounts a school platform ever erased: a
 * cap reached would REFUSE the replay (never truncate it), which the operator then sees. The leaf
 * ceiling is recorded as an `over` debt in the baseline for that reason (internal route, no WAF).
 */
export const ERASURE_JOURNAL_ENTRIES_MAX = 50_000;

/** A completed erasure: the subject known only by its `sha256:<hex>` digest, and when it was asked. */
export class ErasureCompletedEntryBodyDto {
  @IsOptional()
  @BoundedString(128)
  digest?: unknown;

  @IsOptional()
  @BoundedString(64)
  requestedAt?: unknown;
}
StrictBody()(ErasureCompletedEntryBodyDto);

/** An erasure still owed: a pending row carries the subject id itself. */
export class ErasurePendingEntryBodyDto {
  @IsOptional()
  @BoundedString(256)
  subjectId?: unknown;

  @IsOptional()
  @BoundedString(64)
  requestedAt?: unknown;
}
StrictBody()(ErasurePendingEntryBodyDto);

/** The replay body: `{ completed, pending }`. */
export class ErasureJournalBodyDto {
  @NestedEach(ErasureCompletedEntryBodyDto, ERASURE_JOURNAL_ENTRIES_MAX)
  completed?: unknown;

  @NestedEach(ErasurePendingEntryBodyDto, ERASURE_JOURNAL_ENTRIES_MAX)
  pending?: unknown;
}
StrictBody()(ErasureJournalBodyDto);
