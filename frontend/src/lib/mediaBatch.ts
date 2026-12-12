/**
 * The marker a media carries when ONE send held several photos or videos (`MediaMsg.batch_id` and
 * `batch_count`, [media batch stack](docs/wiki/frontend/modules/media-batch-stack.md)).
 *
 * Every media of the send is a message of its own; the marker is what lets every reader draw them as
 * one stack by a fact (the shared id) instead of a clock. Display only: no key, blob or delivery
 * depends on it.
 */
export interface MediaBatch {
  /** Random per send, made once by the sender. */
  batchId: string;
  /** How many media the send held; at least 2. */
  batchCount: number;
}

/** A batch needs an id and at least two members: anything less is a media sent alone. */
export function isMediaBatch(value: unknown): value is MediaBatch {
  if (typeof value !== 'object' || value === null) return false;
  const batch = value as Partial<MediaBatch>;
  return (
    typeof batch.batchId === 'string' &&
    batch.batchId.length > 0 &&
    typeof batch.batchCount === 'number' &&
    Number.isInteger(batch.batchCount) &&
    batch.batchCount >= 2
  );
}

/**
 * Which files of ONE send form a batch, decided at the tap: the photos and videos, when there are at
 * least two of them, share one fresh id and a count; every other file (audio, a document) and a lone
 * photo stay as they always were. Returns one slot per file, in order.
 *
 * Pure and given its id source so the rule is testable without a clock or a random generator: the
 * grouping every reader draws later is only as deterministic as this assignment.
 *
 * @param types what each staged file is (`image`, `video`, `audio`, `file`)
 * @param makeId a fresh unique id, called once and only for a real batch
 */
export function assignMediaBatch(
  types: ReadonlyArray<'image' | 'video' | 'audio' | 'file'>,
  makeId: () => string
): Array<MediaBatch | null> {
  const visual = types.filter((type) => type === 'image' || type === 'video').length;
  if (visual < 2) return types.map(() => null);
  const batch: MediaBatch = { batchId: makeId(), batchCount: visual };
  return types.map((type) => (type === 'image' || type === 'video' ? batch : null));
}
