import { isTransportFailure } from '$lib/utils/transportFailure';

/**
 * The cache surface {@link readThroughCopy} needs: the two calls of `createLastAnswerCache`.
 */
interface CopyStore<T> {
  recall(key: string): Promise<T | null>;
  remember(key: string, value: T): Promise<void>;
}

/** What one read produced: the value, and whether it is the device's saved copy. */
export interface CopiedRead<T> {
  value: T;
  fromCopy: boolean;
}

/**
 * THE CONTRACT OF A SAVED COPY, IN ONE PLACE (offline audit, rows 27, 30, 35, 38): the server's answer
 * is remembered; the device's last answer for the SAME key is drawn ONLY when the request could not
 * reach the server at all (a transport failure, typed at the throw). A refusal the server chose (a
 * 401, a 403, a 404, a 500) is an answer and is rethrown, never covered by a copy; so is a transport
 * failure with nothing stored. The caller tells the reader `fromCopy` ({@link SavedCopyNotice}).
 *
 * @param label short name for the log line, e.g. `AGENDA-COPY`.
 */
export async function readThroughCopy<T>(
  cache: CopyStore<T>,
  label: string,
  key: string,
  load: () => Promise<T>
): Promise<CopiedRead<T>> {
  try {
    const value = await load();
    void cache.remember(key, value);
    return { value, fromCopy: false };
  } catch (error) {
    if (!isTransportFailure(error)) {
      console.warn(`[${label}] ${key}: the server answered with a refusal - no copy drawn`);
      throw error;
    }
    const saved = await cache.recall(key);
    if (saved === null) {
      console.warn(`[${label}] ${key}: unreachable and nothing stored: ${String(error)}`);
      throw error;
    }
    console.warn(`[${label}] ${key}: unreachable - drawing the saved copy`);
    return { value: saved, fromCopy: true };
  }
}
