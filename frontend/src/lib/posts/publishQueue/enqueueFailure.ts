import { m } from '$lib/paraglide/messages';
import { isQuotaError } from '$lib/db/outboxBlob';

/** Why the queue could not keep a post on the device, as far as the browser says. */
export type EnqueueFailureCause = 'quota' | 'memory' | 'other';

/**
 * Classifies a failed `enqueuePost` from the error NAME (never its message): the browser's "out of
 * storage" refusal, or the family a file too big for this device's memory or store raises - an
 * allocation `RangeError` reading the file whole, `NotReadableError`, a `DataCloneError` or an
 * `UnknownError` from the store's write. Everything else is `other`.
 */
export function enqueueFailureCause(error: unknown): EnqueueFailureCause {
  if (isQuotaError(error)) return 'quota';
  if (error instanceof RangeError) return 'memory';
  const name = (error as { name?: string } | null)?.name;
  if (name === 'NotReadableError' || name === 'DataCloneError' || name === 'UnknownError') {
    return 'memory';
  }
  return 'other';
}

/** The sentence the composer shows for a post that could not be kept on the device, naming why. */
export function enqueueFailureMessage(error: unknown): string {
  switch (enqueueFailureCause(error)) {
    case 'quota':
      return m.publish_queue_enqueue_storage_full();
    case 'memory':
      return m.publish_queue_enqueue_too_big();
    case 'other':
      return m.publish_queue_enqueue_error();
  }
}
